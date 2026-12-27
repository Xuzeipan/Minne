import type { Point, Quad } from '../types/scanner';
import { getOpenCVSync } from './opencvLoader';

/** Official Fujifilm Instax Mini physical specs (mm) */
export const INSTAX_MINI = {
  cardWidthMm: 54,
  cardHeightMm: 86,
  photoWidthMm: 46,
  photoHeightMm: 62,
  marginLeftMm: 4,
  marginRightMm: 4,
  marginTopMm: 6,
  marginBottomMm: 18,
  cardAspect: 54 / 86,
  photoAspect: 46 / 62,
} as const;

/**
 * Computes a centered 54:86 Instax Mini guide quad in normalized [0..1] coordinates
 * for a given source frame aspect ratio.
 */
export function getDefaultGuideQuad(frameWidth: number, frameHeight: number): Quad {
  const safeW = Math.max(1, frameWidth);
  const safeH = Math.max(1, frameHeight);
  const frameAspect = safeW / safeH;

  // Occupy ~84% of height (matches natural handheld distance to a laptop webcam)
  let hNorm = 0.84;
  let wNorm = (hNorm * INSTAX_MINI.cardAspect) / frameAspect;

  if (wNorm > 0.78) {
    wNorm = 0.78;
    hNorm = (wNorm * frameAspect) / INSTAX_MINI.cardAspect;
  }

  const left = (1 - wNorm) / 2;
  const top = (1 - hNorm) / 2;
  const right = left + wNorm;
  const bottom = top + hNorm;

  return [
    { x: left, y: top },
    { x: right, y: top },
    { x: right, y: bottom },
    { x: left, y: bottom },
  ];
}

/**
 * Orders 4 arbitrary points into [topLeft, topRight, bottomRight, bottomLeft].
 */
export function orderQuadCorners(points: Point[]): Quad {
  if (points.length !== 4) {
    throw new Error('orderQuadCorners requires exactly 4 points');
  }

  const sortedBySum = [...points].sort((a, b) => a.x + a.y - (b.x + b.y));
  const topLeft = sortedBySum[0];
  const bottomRight = sortedBySum[3];

  const remaining = [sortedBySum[1], sortedBySum[2]];
  remaining.sort((a, b) => a.y - a.x - (b.y - b.x));
  const topRight = remaining[0];
  const bottomLeft = remaining[1];

  return [topLeft, topRight, bottomRight, bottomLeft];
}

/**
 * Solves an 8×8 linear system Ax = b via Gaussian elimination with partial pivoting.
 */
function solveLinearSystem8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const absVal = Math.abs(M[row][col]);
      if (absVal > maxAbs) {
        maxAbs = absVal;
        pivotRow = row;
      }
    }

    if (maxAbs < 1e-10) return null;

    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes homography matrix H (3×3 flattened, h[8] = 1) that maps
 * destination rectangle [0..dstW, 0..dstH] -> source quadrilateral pixels.
 */
function computeRectToQuadHomography(
  dstW: number,
  dstH: number,
  srcQuadPx: [Point, Point, Point, Point],
): number[] | null {
  const dstPts: [Point, Point, Point, Point] = [
    { x: 0, y: 0 },
    { x: dstW, y: 0 },
    { x: dstW, y: dstH },
    { x: 0, y: dstH },
  ];

  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const { x, y } = dstPts[i];
    const { x: u, y: v } = srcQuadPx[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinearSystem8(A, b);
  if (!h) return null;
  return [...h, 1];
}

export interface WarpResult {
  /** Full 54×86mm perspective-corrected card canvas */
  fullCardCanvas: HTMLCanvasElement;
  /** Cropped 46×62mm inner photo canvas ready for InstaxMiniCard */
  photoCanvas: HTMLCanvasElement;
}

export interface WarpOptions {
  /** Output width of the full 54×86mm card (default 648px) */
  cardOutputWidth?: number;
  /**
   * Extra inward trim (in mm) when extracting the 46×62mm inner photo,
   * preventing physical white border edges from leaking into the 3D card window.
   */
  innerTrimMm?: number;
}

/**
 * Performs bilinear-interpolated perspective warp from a source canvas & normalized quad
 * into a flat 54×86mm Instax Mini card, then extracts the exact 46×62mm inner photo.
 */
export function warpCardAndExtractPhoto(
  sourceCanvas: HTMLCanvasElement,
  normalizedQuad: Quad,
  options: WarpOptions = {},
): WarpResult {
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;

  const dstW = options.cardOutputWidth ?? 756;
  const dstH = Math.round(dstW / INSTAX_MINI.cardAspect); // 1204px at 756w

  const srcQuadPx: Quad = [
    { x: normalizedQuad[0].x * srcW, y: normalizedQuad[0].y * srcH },
    { x: normalizedQuad[1].x * srcW, y: normalizedQuad[1].y * srcH },
    { x: normalizedQuad[2].x * srcW, y: normalizedQuad[2].y * srcH },
    { x: normalizedQuad[3].x * srcW, y: normalizedQuad[3].y * srcH },
  ];

  const fullCardCanvas = document.createElement('canvas');
  fullCardCanvas.width = dstW;
  fullCardCanvas.height = dstH;

  const cv = getOpenCVSync();
  let warpedWithOpenCV = false;

  if (cv) {
    const srcMat = cv.imread(sourceCanvas);
    const dstMat = new cv.Mat();
    const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      srcQuadPx[0].x,
      srcQuadPx[0].y,
      srcQuadPx[1].x,
      srcQuadPx[1].y,
      srcQuadPx[2].x,
      srcQuadPx[2].y,
      srcQuadPx[3].x,
      srcQuadPx[3].y,
    ]);
    const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0,
      0,
      dstW,
      0,
      dstW,
      dstH,
      0,
      dstH,
    ]);
    const M = cv.getPerspectiveTransform(srcTri, dstTri);

    try {
      cv.warpPerspective(
        srcMat,
        dstMat,
        M,
        new cv.Size(dstW, dstH),
        cv.INTER_CUBIC,
        cv.BORDER_REPLICATE,
      );
      cv.imshow(fullCardCanvas, dstMat);
      warpedWithOpenCV = true;
    } catch {
      warpedWithOpenCV = false;
    } finally {
      srcMat.delete();
      dstMat.delete();
      srcTri.delete();
      dstTri.delete();
      M.delete();
    }
  }

  if (!warpedWithOpenCV) {
    const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
    const dstCtx = fullCardCanvas.getContext('2d');
    if (!srcCtx || !dstCtx) {
      throw new Error('Failed to acquire 2D context for perspective warp');
    }

    const srcImage = srcCtx.getImageData(0, 0, srcW, srcH);
    const srcData = srcImage.data;
    const H = computeRectToQuadHomography(dstW, dstH, srcQuadPx);

    if (!H) {
      dstCtx.drawImage(sourceCanvas, 0, 0, dstW, dstH);
    } else {
      const dstImage = dstCtx.createImageData(dstW, dstH);
      const dstData = dstImage.data;
      const [h0, h1, h2, h3, h4, h5, h6, h7] = H;
      const maxX = srcW - 1;
      const maxY = srcH - 1;

      for (let y = 0; y < dstH; y++) {
        const h1y = h1 * y + h2;
        const h4y = h4 * y + h5;
        const h7y = h7 * y + 1;
        const rowOffset = y * dstW * 4;

        for (let x = 0; x < dstW; x++) {
          const denom = h6 * x + h7y;
          const sx = (h0 * x + h1y) / denom;
          const sy = (h3 * x + h4y) / denom;
          const dstIdx = rowOffset + x * 4;

          if (sx < 0 || sy < 0 || sx >= maxX || sy >= maxY) {
            const cx = Math.max(0, Math.min(maxX, Math.round(sx)));
            const cy = Math.max(0, Math.min(maxY, Math.round(sy)));
            const sIdx = (cy * srcW + cx) * 4;
            dstData[dstIdx] = srcData[sIdx];
            dstData[dstIdx + 1] = srcData[sIdx + 1];
            dstData[dstIdx + 2] = srcData[sIdx + 2];
            dstData[dstIdx + 3] = 255;
            continue;
          }

          const x0 = sx | 0;
          const y0 = sy | 0;
          const fx = sx - x0;
          const fy = sy - y0;
          const ifx = 1 - fx;
          const ify = 1 - fy;

          const w00 = ifx * ify;
          const w10 = fx * ify;
          const w01 = ifx * fy;
          const w11 = fx * fy;

          const idx00 = (y0 * srcW + x0) * 4;
          const idx10 = idx00 + 4;
          const idx01 = idx00 + srcW * 4;
          const idx11 = idx01 + 4;

          dstData[dstIdx] =
            srcData[idx00] * w00 +
            srcData[idx10] * w10 +
            srcData[idx01] * w01 +
            srcData[idx11] * w11;
          dstData[dstIdx + 1] =
            srcData[idx00 + 1] * w00 +
            srcData[idx10 + 1] * w10 +
            srcData[idx01 + 1] * w01 +
            srcData[idx11 + 1] * w11;
          dstData[dstIdx + 2] =
            srcData[idx00 + 2] * w00 +
            srcData[idx10 + 2] * w10 +
            srcData[idx01 + 2] * w01 +
            srcData[idx11 + 2] * w11;
          dstData[dstIdx + 3] = 255;
        }
      }

      dstCtx.putImageData(dstImage, 0, 0);
    }
  }

  // Extract inner 46×62mm photo aperture from the flattened 54×86mm card
  const trimMm = options.innerTrimMm ?? 1.2;
  const cropLeft = ((INSTAX_MINI.marginLeftMm + trimMm) / INSTAX_MINI.cardWidthMm) * dstW;
  const cropTop = ((INSTAX_MINI.marginTopMm + trimMm) / INSTAX_MINI.cardHeightMm) * dstH;
  const cropW =
    ((INSTAX_MINI.photoWidthMm - trimMm * 2) / INSTAX_MINI.cardWidthMm) * dstW;
  const cropH =
    ((INSTAX_MINI.photoHeightMm - trimMm * 2) / INSTAX_MINI.cardHeightMm) * dstH;

  const photoW = 644;
  const photoH = Math.round(photoW / INSTAX_MINI.photoAspect); // 868px

  const photoCanvas = document.createElement('canvas');
  photoCanvas.width = photoW;
  photoCanvas.height = photoH;
  const photoCtx = photoCanvas.getContext('2d');
  if (!photoCtx) {
    throw new Error('Failed to acquire 2D context for photo canvas');
  }
  photoCtx.imageSmoothingEnabled = true;
  photoCtx.imageSmoothingQuality = 'high';
  photoCtx.drawImage(
    fullCardCanvas,
    cropLeft,
    cropTop,
    cropW,
    cropH,
    0,
    0,
    photoW,
    photoH,
  );

  return { fullCardCanvas, photoCanvas };
}
