import type { Quad } from '../types/scanner';
import { getOpenCVSync, type OpenCVInstance } from './opencvLoader';
import { warpCardAndExtractPhoto } from './perspectiveWarp';

export interface AngleCapture {
  canvas: HTMLCanvasElement;
  quad: Quad;
}

export interface FusionResult {
  fullCardCanvas: HTMLCanvasElement;
  photoCanvas: HTMLCanvasElement;
  alignedCount: number;
}

/**
 * Aligns `movingCanvas` onto `refCanvas` at sub-pixel accuracy using OpenCV ORB features + RANSAC homography.
 * Returns null if alignment is unreliable (prevents ghosting).
 */
function alignCanvasToReference(
  cv: OpenCVInstance,
  refCanvas: HTMLCanvasElement,
  movingCanvas: HTMLCanvasElement,
): HTMLCanvasElement | null {
  const w = refCanvas.width;
  const h = refCanvas.height;

  const refRgba = cv.imread(refCanvas);
  const movRgba = cv.imread(movingCanvas);
  const refGray = new cv.Mat();
  const movGray = new cv.Mat();
  const orb = new cv.ORB(700);
  const kp1 = new cv.KeyPointVector();
  const kp2 = new cv.KeyPointVector();
  const desc1 = new cv.Mat();
  const desc2 = new cv.Mat();
  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, true);
  const matches = new cv.DMatchVector();

  try {
    cv.cvtColor(refRgba, refGray, cv.COLOR_RGBA2GRAY);
    cv.cvtColor(movRgba, movGray, cv.COLOR_RGBA2GRAY);

    orb.detectAndCompute(refGray, new cv.Mat(), kp1, desc1);
    orb.detectAndCompute(movGray, new cv.Mat(), kp2, desc2);

    if (desc1.rows < 12 || desc2.rows < 12) {
      return null;
    }

    matcher.match(desc2, desc1, matches);

    const good: Array<{ queryIdx: number; trainIdx: number; distance: number }> = [];
    for (let i = 0; i < matches.size(); i++) {
      const m = matches.get(i);
      if (m.distance < 52) {
        good.push({ queryIdx: m.queryIdx, trainIdx: m.trainIdx, distance: m.distance });
      }
    }

    if (good.length < 10) {
      return null;
    }

    good.sort((a, b) => a.distance - b.distance);
    const topMatches = good.slice(0, Math.min(80, good.length));

    const srcPts: number[] = [];
    const dstPts: number[] = [];
    for (const m of topMatches) {
      const pMov = kp2.get(m.queryIdx).pt;
      const pRef = kp1.get(m.trainIdx).pt;
      srcPts.push(pMov.x, pMov.y);
      dstPts.push(pRef.x, pRef.y);
    }

    const srcMat = cv.matFromArray(topMatches.length, 1, cv.CV_32FC2, srcPts);
    const dstMat = cv.matFromArray(topMatches.length, 1, cv.CV_32FC2, dstPts);
    const mask = new cv.Mat();
    const H = cv.findHomography(srcMat, dstMat, cv.RANSAC, 4.0, mask);

    try {
      if (H.empty() || H.rows !== 3 || H.cols !== 3) {
        return null;
      }

      // Count RANSAC inliers
      let inliers = 0;
      for (let i = 0; i < mask.rows; i++) {
        if (mask.data[i]) inliers++;
      }
      if (inliers < 8) {
        return null;
      }

      // Sanity check: residual shift on the 4 corners shouldn't exceed 12% of image size
      const hData = H.data64F;
      const testCorners = [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ];
      const maxAllowedShift = Math.hypot(w, h) * 0.12;
      for (const [cx, cy] of testCorners) {
        const denom = hData[6] * cx + hData[7] * cy + hData[8];
        if (Math.abs(denom) < 1e-6) return null;
        const tx = (hData[0] * cx + hData[1] * cy + hData[2]) / denom;
        const ty = (hData[3] * cx + hData[4] * cy + hData[5]) / denom;
        if (Math.hypot(tx - cx, ty - cy) > maxAllowedShift) {
          return null;
        }
      }

      const warped = new cv.Mat();
      try {
        cv.warpPerspective(
          movRgba,
          warped,
          H,
          new cv.Size(w, h),
          cv.INTER_CUBIC,
          cv.BORDER_REPLICATE,
        );
        const outCanvas = document.createElement('canvas');
        outCanvas.width = w;
        outCanvas.height = h;
        cv.imshow(outCanvas, warped);
        return outCanvas;
      } finally {
        warped.delete();
      }
    } finally {
      srcMat.delete();
      dstMat.delete();
      mask.delete();
      H.delete();
    }
  } catch {
    return null;
  } finally {
    refRgba.delete();
    movRgba.delete();
    refGray.delete();
    movGray.delete();
    orb.delete();
    kp1.delete();
    kp2.delete();
    desc1.delete();
    desc2.delete();
    matcher.delete();
    matches.delete();
  }
}

/**
 * Glare-aware multi-frame pixel fusion:
 * Specular reflection on glossy Polaroid film strictly adds positive luminance (I_obs = I_true + I_glare).
 * By sorting aligned pixels by luminance and smoothly suppressing bright outliers,
 * phone reflections and overhead lamp glare vanish while preserving true analog tones.
 */
function fuseAlignedCanvases(canvases: HTMLCanvasElement[]): HTMLCanvasElement {
  if (canvases.length === 1) return canvases[0];

  const w = canvases[0].width;
  const h = canvases[0].height;
  const datasets = canvases.map((c) => {
    const ctx = c.getContext('2d', { willReadFrequently: true });
    return ctx!.getImageData(0, 0, w, h).data;
  });

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const outCtx = out.getContext('2d')!;
  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;
  const count = datasets.length;

  const smoothstep = (edge0: number, edge1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };

  for (let p = 0; p < dst.length; p += 4) {
    if (count === 2) {
      const d0 = datasets[0];
      const d1 = datasets[1];
      const l0 = d0[p] * 0.299 + d0[p + 1] * 0.587 + d0[p + 2] * 0.114;
      const l1 = d1[p] * 0.299 + d1[p + 1] * 0.587 + d1[p + 2] * 0.114;

      const diff = Math.abs(l0 - l1);
      // Smoothly transition from 50/50 average (no glare) to 92% darker pixel (glare detected)
      const glareWeight = smoothstep(10, 34, diff);
      const darkIs0 = l0 <= l1;
      const wDark = 0.5 + 0.44 * glareWeight;
      const wBright = 1 - wDark;

      const w0 = darkIs0 ? wDark : wBright;
      const w1 = darkIs0 ? wBright : wDark;

      dst[p] = d0[p] * w0 + d1[p] * w1;
      dst[p + 1] = d0[p + 1] * w0 + d1[p + 1] * w1;
      dst[p + 2] = d0[p + 2] * w0 + d1[p + 2] * w1;
      dst[p + 3] = 255;
    } else {
      // 3+ frames: sort by luminance
      let i0 = 0;
      let i1 = 1;
      let i2 = 2;
      let l0 =
        datasets[0][p] * 0.299 + datasets[0][p + 1] * 0.587 + datasets[0][p + 2] * 0.114;
      let l1 =
        datasets[1][p] * 0.299 + datasets[1][p + 1] * 0.587 + datasets[1][p + 2] * 0.114;
      let l2 =
        datasets[2][p] * 0.299 + datasets[2][p + 1] * 0.587 + datasets[2][p + 2] * 0.114;

      if (l0 > l1) {
        [l0, l1] = [l1, l0];
        [i0, i1] = [i1, i0];
      }
      if (l1 > l2) {
        [l1, l2] = [l2, l1];
        [i1, i2] = [i2, i1];
      }
      if (l0 > l1) {
        [l0, l1] = [l1, l0];
        [i0, i1] = [i1, i0];
      }

      // Suppress brightest outlier if it's elevated by glare; suppress middle too if both mid & high have glare
      const highGlare = smoothstep(10, 32, l2 - l1);
      const midGlare = smoothstep(12, 34, l1 - l0);

      let wLow = 0.34 + 0.22 * highGlare + 0.38 * midGlare;
      let wMid = 0.34 + 0.12 * highGlare - 0.30 * midGlare;
      let wHigh = Math.max(0.02, 1 - wLow - wMid);

      const sum = wLow + wMid + wHigh;
      wLow /= sum;
      wMid /= sum;
      wHigh /= sum;

      const dLow = datasets[i0];
      const dMid = datasets[i1];
      const dHigh = datasets[i2];

      dst[p] = dLow[p] * wLow + dMid[p] * wMid + dHigh[p] * wHigh;
      dst[p + 1] = dLow[p + 1] * wLow + dMid[p + 1] * wMid + dHigh[p + 1] * wHigh;
      dst[p + 2] = dLow[p + 2] * wLow + dMid[p + 2] * wMid + dHigh[p + 2] * wHigh;
      dst[p + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return out;
}

/**
 * Warps 2-3 multi-angle Polaroid captures, aligns them to sub-pixel precision via OpenCV ORB+RANSAC,
 * and fuses them to eliminate phone reflections and lamp glare.
 */
export function fuseMultiAngleScans(captures: AngleCapture[]): FusionResult {
  if (captures.length === 0) {
    throw new Error('fuseMultiAngleScans requires at least 1 capture');
  }

  const warpedList = captures.map((cap) => warpCardAndExtractPhoto(cap.canvas, cap.quad));

  if (warpedList.length === 1) {
    return {
      fullCardCanvas: warpedList[0].fullCardCanvas,
      photoCanvas: warpedList[0].photoCanvas,
      alignedCount: 1,
    };
  }

  const cv = getOpenCVSync();
  const refPhoto = warpedList[0].photoCanvas;
  const refCard = warpedList[0].fullCardCanvas;

  const alignedPhotos: HTMLCanvasElement[] = [refPhoto];
  const alignedCards: HTMLCanvasElement[] = [refCard];

  for (let i = 1; i < warpedList.length; i++) {
    if (cv) {
      const alignedPhoto = alignCanvasToReference(cv, refPhoto, warpedList[i].photoCanvas);
      const alignedCard = alignCanvasToReference(cv, refCard, warpedList[i].fullCardCanvas);
      if (alignedPhoto) {
        alignedPhotos.push(alignedPhoto);
      }
      if (alignedCard) {
        alignedCards.push(alignedCard);
      }
    } else {
      alignedPhotos.push(warpedList[i].photoCanvas);
      alignedCards.push(warpedList[i].fullCardCanvas);
    }
  }

  return {
    fullCardCanvas: fuseAlignedCanvases(alignedCards),
    photoCanvas: fuseAlignedCanvases(alignedPhotos),
    alignedCount: alignedPhotos.length,
  };
}
