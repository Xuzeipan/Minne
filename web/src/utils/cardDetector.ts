import type { Point, Quad } from '../types/scanner';
import type { OpenCVInstance } from './opencvLoader';
import { INSTAX_MINI, orderQuadCorners } from './perspectiveWarp';

export interface CardDetectionOutput {
  /** Normalized [0..1] 4 corners of the FULL 54×86mm Instax Mini card */
  quad: Quad;
  confidence: number;
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function polygonArea(pts: Point[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
}

function angleCos(a: Point, b: Point, c: Point): number {
  const dx1 = a.x - b.x;
  const dy1 = a.y - b.y;
  const dx2 = c.x - b.x;
  const dy2 = c.y - b.y;
  const denom = Math.hypot(dx1, dy1) * Math.hypot(dx2, dy2);
  if (denom < 1e-6) return 1;
  return (dx1 * dx2 + dy1 * dy2) / denom;
}

function bilerp(quad: Quad, u: number, v: number): Point {
  const [tl, tr, br, bl] = quad;
  const topX = tl.x + (tr.x - tl.x) * u;
  const topY = tl.y + (tr.y - tl.y) * u;
  const botX = bl.x + (br.x - bl.x) * u;
  const botY = bl.y + (br.y - bl.y) * u;
  return {
    x: topX + (botX - topX) * v,
    y: topY + (botY - topY) * v,
  };
}

function clamp01(v: number): number {
  return v < 0.005 ? 0.005 : v > 0.995 ? 0.995 : v;
}

/**
 * Samples average grayscale brightness at a list of normalized points.
 */
function sampleGrayMean(
  grayData: Uint8Array,
  w: number,
  h: number,
  points: Point[],
): number {
  let sum = 0;
  let count = 0;
  for (const p of points) {
    const px = Math.round(p.x * (w - 1));
    const py = Math.round(p.y * (h - 1));
    if (px >= 0 && px < w && py >= 0 && py < h) {
      sum += grayData[py * w + px];
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Expands a detected 46×62mm inner photo window outward to the full 54×86mm Instax Mini card.
 * Returns null if the surrounding border ring doesn't look like a bright Polaroid frame.
 */
function expandInnerPhotoToCard(
  innerQuadNorm: Quad,
  grayData: Uint8Array,
  w: number,
  h: number,
): Quad | null {
  // Sample points just outside the 4 edges of the inner photo window (where the white Instax border sits)
  const borderSamples: Point[] = [
    bilerp(innerQuadNorm, 0.25, -0.05),
    bilerp(innerQuadNorm, 0.5, -0.05),
    bilerp(innerQuadNorm, 0.75, -0.05),
    bilerp(innerQuadNorm, -0.045, 0.25),
    bilerp(innerQuadNorm, -0.045, 0.5),
    bilerp(innerQuadNorm, -0.045, 0.75),
    bilerp(innerQuadNorm, 1.045, 0.25),
    bilerp(innerQuadNorm, 1.045, 0.5),
    bilerp(innerQuadNorm, 1.045, 0.75),
    bilerp(innerQuadNorm, 0.25, 1.09),
    bilerp(innerQuadNorm, 0.5, 1.09),
    bilerp(innerQuadNorm, 0.75, 1.09),
  ];

  // Sample points inside the photo window
  const innerSamples: Point[] = [
    bilerp(innerQuadNorm, 0.2, 0.2),
    bilerp(innerQuadNorm, 0.5, 0.2),
    bilerp(innerQuadNorm, 0.8, 0.2),
    bilerp(innerQuadNorm, 0.2, 0.5),
    bilerp(innerQuadNorm, 0.5, 0.5),
    bilerp(innerQuadNorm, 0.8, 0.5),
    bilerp(innerQuadNorm, 0.2, 0.8),
    bilerp(innerQuadNorm, 0.5, 0.8),
    bilerp(innerQuadNorm, 0.8, 0.8),
  ];

  const borderBrightness = sampleGrayMean(grayData, w, h, borderSamples);
  const innerBrightness = sampleGrayMean(grayData, w, h, innerSamples);

  // Instax white frame must be noticeably bright and brighter than the photo interior
  if (borderBrightness < 135 || borderBrightness - innerBrightness < 16) {
    return null;
  }

  // Exact Instax Mini ratios:
  // inner photo is 46×62mm; outer card extends left/right by 4mm, top by 6mm, bottom by 18mm
  const uMin = -INSTAX_MINI.marginLeftMm / INSTAX_MINI.photoWidthMm; // -4/46
  const uMax = 1 + INSTAX_MINI.marginRightMm / INSTAX_MINI.photoWidthMm; // 50/46
  const vMin = -INSTAX_MINI.marginTopMm / INSTAX_MINI.photoHeightMm; // -6/62
  const vMax = 1 + INSTAX_MINI.marginBottomMm / INSTAX_MINI.photoHeightMm; // 80/62

  const rawCard: Quad = [
    bilerp(innerQuadNorm, uMin, vMin),
    bilerp(innerQuadNorm, uMax, vMin),
    bilerp(innerQuadNorm, uMax, vMax),
    bilerp(innerQuadNorm, uMin, vMax),
  ];

  // Reject if expanded card flies wildly outside the frame
  for (const p of rawCard) {
    if (p.x < -0.08 || p.x > 1.08 || p.y < -0.08 || p.y > 1.08) {
      return null;
    }
  }

  return [
    { x: clamp01(rawCard[0].x), y: clamp01(rawCard[0].y) },
    { x: clamp01(rawCard[1].x), y: clamp01(rawCard[1].y) },
    { x: clamp01(rawCard[2].x), y: clamp01(rawCard[2].y) },
    { x: clamp01(rawCard[3].x), y: clamp01(rawCard[3].y) },
  ];
}

/**
 * Evaluates a candidate 4-corner polygon as either:
 * 1) Full 54×86mm Instax Mini outer card, OR
 * 2) Inner 46×62mm photo aperture (automatically expanded to the full 54×86mm card).
 */
function scoreCandidateQuad(
  rawPtsPx: Point[],
  w: number,
  h: number,
  contourAreaPx: number,
  grayData: Uint8Array,
): CardDetectionOutput | null {
  if (rawPtsPx.length !== 4) return null;

  const orderedPx = orderQuadCorners(rawPtsPx);
  const quadAreaPx = polygonArea(orderedPx);
  const frameArea = w * h;
  const areaRatio = quadAreaPx / frameArea;

  if (areaRatio < 0.04 || areaRatio > 0.88) return null;

  // Reject quads glued to 3+ outer edges of the camera frame
  let borderTouches = 0;
  for (const p of orderedPx) {
    if (p.x <= 2 || p.x >= w - 3 || p.y <= 2 || p.y >= h - 3) {
      borderTouches++;
    }
  }
  if (borderTouches >= 3) return null;

  // Interior angles must look like a perspective rectangle (roughly 52°..128°)
  let maxAbsCos = 0;
  for (let i = 0; i < 4; i++) {
    const prev = orderedPx[(i + 3) % 4];
    const curr = orderedPx[i];
    const next = orderedPx[(i + 1) % 4];
    const c = Math.abs(angleCos(prev, curr, next));
    if (c > maxAbsCos) maxAbsCos = c;
  }
  if (maxAbsCos > 0.58) return null;

  const topLen = dist(orderedPx[0], orderedPx[1]);
  const rightLen = dist(orderedPx[1], orderedPx[2]);
  const bottomLen = dist(orderedPx[2], orderedPx[3]);
  const leftLen = dist(orderedPx[3], orderedPx[0]);

  const avgW = (topLen + bottomLen) * 0.5;
  const avgH = (leftLen + rightLen) * 0.5;
  if (avgW < 30 || avgH < 38) return null;

  const wRatio = Math.min(topLen, bottomLen) / Math.max(topLen, bottomLen);
  const hRatio = Math.min(leftLen, rightLen) / Math.max(leftLen, rightLen);
  if (wRatio < 0.65 || hRatio < 0.65) return null;

  const fillRatio = Math.min(1, contourAreaPx / Math.max(1, quadAreaPx));
  if (fillRatio < 0.74) return null;

  const normalizedQuad: Quad = [
    { x: orderedPx[0].x / w, y: orderedPx[0].y / h },
    { x: orderedPx[1].x / w, y: orderedPx[1].y / h },
    { x: orderedPx[2].x / w, y: orderedPx[2].y / h },
    { x: orderedPx[3].x / w, y: orderedPx[3].y / h },
  ];

  const measuredAspect = avgW / avgH;
  const angleScore = Math.max(0, 1 - maxAbsCos / 0.58);

  let best: CardDetectionOutput | null = null;

  // Hypothesis A: Inner 46×62mm photo aperture (ratio ~0.742) surrounded by bright white Instax border!
  // This is extremely reliable when fingers hold the bottom chin or the white edge blends into a light wall.
  const photoAspectErr = Math.abs(measuredAspect - INSTAX_MINI.photoAspect);
  if (photoAspectErr < 0.18 && areaRatio >= 0.04 && areaRatio <= 0.60) {
    const expandedCard = expandInnerPhotoToCard(normalizedQuad, grayData, w, h);
    if (expandedCard) {
      const aspectScore = Math.max(0, 1 - photoAspectErr / 0.18);
      const confidence =
        0.12 + // Bonus for verified bright-border + dark-photo Polaroid signature
        aspectScore * 0.34 +
        angleScore * 0.24 +
        fillRatio * 0.18 +
        Math.min(wRatio, hRatio) * 0.12;
      best = { quad: expandedCard, confidence: Math.min(0.99, confidence) };
    }
  }

  // Hypothesis B: Full 54×86mm outer Instax card (ratio ~0.628)
  const cardAspectErr = Math.abs(measuredAspect - INSTAX_MINI.cardAspect);
  if (cardAspectErr < 0.18 && areaRatio >= 0.06) {
    // Verify the card's border strip (chin & top margin) is bright, characteristic of Instax Mini
    const chinBrightness = sampleGrayMean(grayData, w, h, [
      bilerp(normalizedQuad, 0.25, 0.88),
      bilerp(normalizedQuad, 0.5, 0.88),
      bilerp(normalizedQuad, 0.75, 0.88),
      bilerp(normalizedQuad, 0.5, 0.035),
      bilerp(normalizedQuad, 0.035, 0.4),
      bilerp(normalizedQuad, 0.965, 0.4),
    ]);
    if (chinBrightness >= 125) {
      const aspectScore = Math.max(0, 1 - cardAspectErr / 0.18);
      const areaBonus = Math.min(0.08, areaRatio * 0.15);
      const confidence =
        aspectScore * 0.36 +
        angleScore * 0.24 +
        fillRatio * 0.20 +
        Math.min(wRatio, hRatio) * 0.12 +
        areaBonus;
      if (!best || confidence > best.confidence) {
        best = { quad: normalizedQuad, confidence: Math.min(0.98, confidence) };
      }
    }
  }

  return best;
}

function findBestQuadInBinary(
  cv: OpenCVInstance,
  binary: InstanceType<OpenCVInstance['Mat']>,
  grayData: Uint8Array,
  w: number,
  h: number,
): CardDetectionOutput | null {
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  let best: CardDetectionOutput | null = null;

  try {
    // Use RETR_LIST so we capture BOTH outer card contours AND inner 46×62mm photo windows!
    cv.findContours(binary, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const minArea = w * h * 0.04;
    const count = contours.size();

    for (let i = 0; i < count; i++) {
      const cnt = contours.get(i);
      try {
        const area = cv.contourArea(cnt);
        if (area < minArea) continue;

        const peri = cv.arcLength(cnt, true);
        let candidatePts: Point[] | null = null;

        for (const epsFactor of [0.02, 0.032, 0.045]) {
          const approx = new cv.Mat();
          try {
            cv.approxPolyDP(cnt, approx, epsFactor * peri, true);
            if (approx.rows === 4 && cv.isContourConvex(approx)) {
              candidatePts = [];
              for (let r = 0; r < 4; r++) {
                candidatePts.push({
                  x: approx.data32S[r * 2],
                  y: approx.data32S[r * 2 + 1],
                });
              }
              break;
            }
          } finally {
            approx.delete();
          }
        }

        // Convex hull fallback (recovers 4 corners when a finger slightly covers one edge)
        if (!candidatePts) {
          const hull = new cv.Mat();
          const approxHull = new cv.Mat();
          try {
            cv.convexHull(cnt, hull, false, true);
            const hullPeri = cv.arcLength(hull, true);
            cv.approxPolyDP(hull, approxHull, 0.035 * hullPeri, true);
            if (approxHull.rows === 4 && cv.isContourConvex(approxHull)) {
              candidatePts = [];
              for (let r = 0; r < 4; r++) {
                candidatePts.push({
                  x: approxHull.data32S[r * 2],
                  y: approxHull.data32S[r * 2 + 1],
                });
              }
            }
          } finally {
            hull.delete();
            approxHull.delete();
          }
        }

        if (!candidatePts) continue;
        const scored = scoreCandidateQuad(candidatePts, w, h, area, grayData);
        if (scored && (!best || scored.confidence > best.confidence)) {
          best = scored;
        }
      } finally {
        cnt.delete();
      }
    }
  } finally {
    contours.delete();
    hierarchy.delete();
  }

  return best;
}

/**
 * Multi-strategy OpenCV.js WASM Polaroid detector:
 * - Pass 1: CLAHE local contrast + Canny edges + morphological close (RETR_LIST -> catches both outer card & inner 46×62 window)
 * - Pass 2: Adaptive threshold (inverted, isolating the dark inner 46×62 photo window inside the bright white Instax border)
 * - Pass 3: Adaptive threshold (normal, isolating bright outer card against darker room backgrounds)
 */
export function detectPolaroidWithOpenCV(
  cv: OpenCVInstance,
  workCanvas: HTMLCanvasElement,
  source: HTMLVideoElement | HTMLCanvasElement,
  mirrored = false,
): CardDetectionOutput | null {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  if (srcW < 64 || srcH < 64) return null;

  const targetW = 360;
  const targetH = Math.max(180, Math.round((srcH / srcW) * targetW));
  if (workCanvas.width !== targetW || workCanvas.height !== targetH) {
    workCanvas.width = targetW;
    workCanvas.height = targetH;
  }

  const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.save();
  if (mirrored) {
    ctx.translate(targetW, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, 0, 0, targetW, targetH);
  ctx.restore();

  const rgba = cv.imread(workCanvas);
  const gray = new cv.Mat();
  const enhancedGray = new cv.Mat();
  const blurred = new cv.Mat();
  const edges = new cv.Mat();
  const closed = new cv.Mat();
  const invAdaptive = new cv.Mat();
  const invClosed = new cv.Mat();
  const kernel5 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  const kernel3 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  const clahe = new cv.CLAHE(2.2, new cv.Size(8, 8));

  try {
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    const grayData = new Uint8Array(gray.data);

    // Local contrast enhancement helps separate white Polaroid borders from light-gray walls
    clahe.apply(gray, enhancedGray);
    cv.GaussianBlur(enhancedGray, blurred, new cv.Size(5, 5), 0);

    // Pass 1: Sensitive Canny + dilate + close
    cv.Canny(blurred, edges, 28, 92);
    cv.dilate(edges, edges, kernel3);
    cv.morphologyEx(edges, closed, cv.MORPH_CLOSE, kernel5);

    let best = findBestQuadInBinary(cv, closed, grayData, targetW, targetH);

    // Pass 2: Inverted adaptive threshold (specifically nails the dark 46×62 inner photo window inside the white border!)
    if (!best || best.confidence < 0.78) {
      cv.adaptiveThreshold(
        blurred,
        invAdaptive,
        255,
        cv.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv.THRESH_BINARY_INV,
        25,
        7,
      );
      cv.morphologyEx(invAdaptive, invClosed, cv.MORPH_CLOSE, kernel5);
      const bestInv = findBestQuadInBinary(cv, invClosed, grayData, targetW, targetH);
      if (bestInv && (!best || bestInv.confidence > best.confidence)) {
        best = bestInv;
      }
    }

    if (!best || best.confidence < 0.58) {
      return null;
    }

    return best;
  } finally {
    rgba.delete();
    gray.delete();
    enhancedGray.delete();
    blurred.delete();
    edges.delete();
    closed.delete();
    invAdaptive.delete();
    invClosed.delete();
    kernel5.delete();
    kernel3.delete();
    clahe.delete();
  }
}

/**
 * Computes normalized polygon area (0..1) of a Quad.
 */
export function getQuadAreaRatio(quad: Quad): number {
  return polygonArea(quad);
}

/**
 * Computes optical sharpness score (Laplacian variance) strictly inside the Polaroid quad's ROI.
 * This ensures multi-frame scanning picks the sharpest frame of the photo itself, not the room background.
 */
export function computeSharpnessScore(
  cv: OpenCVInstance | null,
  canvas: HTMLCanvasElement,
  quad?: Quad,
): number {
  if (!cv) return 0;

  let sx = 0;
  let sy = 0;
  let sw = canvas.width;
  let sh = canvas.height;

  if (quad) {
    const xs = quad.map((p) => p.x);
    const ys = quad.map((p) => p.y);
    const minX = Math.max(0, Math.min(...xs));
    const maxX = Math.min(1, Math.max(...xs));
    const minY = Math.max(0, Math.min(...ys));
    const maxY = Math.min(1, Math.max(...ys));
    const rx = Math.round(minX * canvas.width);
    const ry = Math.round(minY * canvas.height);
    const rw = Math.max(32, Math.round((maxX - minX) * canvas.width));
    const rh = Math.max(32, Math.round((maxY - minY) * canvas.height));
    if (rx + rw <= canvas.width && ry + rh <= canvas.height) {
      sx = rx;
      sy = ry;
      sw = rw;
      sh = rh;
    }
  }

  const probe = document.createElement('canvas');
  const pw = 240;
  const ph = Math.max(120, Math.round((sh / sw) * pw));
  probe.width = pw;
  probe.height = ph;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0;
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, pw, ph);

  const rgba = cv.imread(probe);
  const gray = new cv.Mat();
  const lap = new cv.Mat();
  const mean = new cv.Mat();
  const stddev = new cv.Mat();

  try {
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    cv.Laplacian(gray, lap, cv.CV_64F);
    cv.meanStdDev(lap, mean, stddev);
    const sd = stddev.data64F[0] ?? 0;
    return sd * sd;
  } finally {
    rgba.delete();
    gray.delete();
    lap.delete();
    mean.delete();
    stddev.delete();
  }
}

export function lerpQuad(prev: Quad, next: Quad, alpha: number): Quad {
  return [
    { x: prev[0].x + (next[0].x - prev[0].x) * alpha, y: prev[0].y + (next[0].y - prev[0].y) * alpha },
    { x: prev[1].x + (next[1].x - prev[1].x) * alpha, y: prev[1].y + (next[1].y - prev[1].y) * alpha },
    { x: prev[2].x + (next[2].x - prev[2].x) * alpha, y: prev[2].y + (next[2].y - prev[2].y) * alpha },
    { x: prev[3].x + (next[3].x - prev[3].x) * alpha, y: prev[3].y + (next[3].y - prev[3].y) * alpha },
  ];
}

export function maxQuadDelta(a: Quad, b: Quad): number {
  let maxD = 0;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
    if (d > maxD) maxD = d;
  }
  return maxD;
}
