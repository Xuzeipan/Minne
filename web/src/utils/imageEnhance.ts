import { getOpenCVSync } from './opencvLoader';

/**
 * Webcam-tuned optical enhancement for scanned Polaroid photos:
 * 1. Soft percentile de-haze & black-point restoration (lifts milky monitor glare)
 * 2. OpenCV LAB-luminance local contrast (gentle CLAHE) + Unsharp Mask (USM) sharpening
 *    to recover crisp edges from fixed-focus laptop webcams without harsh halos.
 */
export function enhanceScannedCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const w = source.width;
  const h = source.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;

  const srcCtx = source.getContext('2d', { willReadFrequently: true });
  const outCtx = out.getContext('2d');
  if (!srcCtx || !outCtx) return source;

  // Step 1: Soft percentile de-haze + subtle film richness
  const img = srcCtx.getImageData(0, 0, w, h);
  const data = img.data;
  const n = w * h;

  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);

  for (let i = 0; i < data.length; i += 4) {
    histR[data[i]]++;
    histG[data[i + 1]]++;
    histB[data[i + 2]]++;
  }

  const findPercentile = (hist: Uint32Array, pct: number) => {
    const target = Math.floor(n * pct);
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i;
    }
    return 255;
  };

  // Stronger black-point recovery (0.68) removes milky screen glare on glossy Instax film
  const loR = findPercentile(histR, 0.015) * 0.68;
  const hiR = 255 - (255 - findPercentile(histR, 0.988)) * 0.55;
  const loG = findPercentile(histG, 0.015) * 0.68;
  const hiG = 255 - (255 - findPercentile(histG, 0.988)) * 0.55;
  const loB = findPercentile(histB, 0.015) * 0.68;
  const hiB = 255 - (255 - findPercentile(histB, 0.988)) * 0.55;

  const scaleR = 255 / Math.max(24, hiR - loR);
  const scaleG = 255 / Math.max(24, hiG - loG);
  const scaleB = 255 / Math.max(24, hiB - loB);

  for (let i = 0; i < data.length; i += 4) {
    let r = (data[i] - loR) * scaleR;
    let g = (data[i + 1] - loG) * scaleG;
    let b = (data[i + 2] - loB) * scaleB;

    const avg = (r + g + b) / 3;
    r = avg + (r - avg) * 1.09;
    g = avg + (g - avg) * 1.09;
    b = avg + (b - avg) * 1.09;

    data[i] = r < 0 ? 0 : r > 255 ? 255 : r;
    data[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    data[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }

  outCtx.putImageData(img, 0, 0);

  // Step 2: OpenCV LAB-L gentle local contrast + two-stage Unsharp Mask (USM) sharpening
  const cv = getOpenCVSync();
  if (!cv) return out;

  const rgba = cv.imread(out);
  const rgb = new cv.Mat();
  const lab = new cv.Mat();
  const labChannels = new cv.MatVector();
  const lClahe = new cv.Mat();
  const rgbLocal = new cv.Mat();
  const denoised = new cv.Mat();
  const blurFine = new cv.Mat();
  const blurMid = new cv.Mat();
  const sharpFine = new cv.Mat();
  const sharpFinal = new cv.Mat();
  const outRgba = new cv.Mat();
  const clahe = new cv.CLAHE(1.45, new cv.Size(8, 8));

  try {
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);

    // Gentle local contrast on luminance channel only (preserves natural skin & film colors)
    cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    cv.split(lab, labChannels);
    const lChan = labChannels.get(0);
    clahe.apply(lChan, lClahe);
    // Blend 45% CLAHE + 55% original L to avoid over-HDR look
    cv.addWeighted(lChan, 0.55, lClahe, 0.45, 0, lChan);
    labChannels.set(0, lChan);
    lChan.delete();
    cv.merge(labChannels, lab);
    cv.cvtColor(lab, rgbLocal, cv.COLOR_Lab2RGB);

    // Mild edge-preserving smooth before sharpening so webcam sensor noise isn't amplified
    cv.GaussianBlur(rgbLocal, denoised, new cv.Size(3, 3), 0.6);

    // Stage A: Fine detail USM (sigma ~1.2, amount 0.65)
    cv.GaussianBlur(denoised, blurFine, new cv.Size(0, 0), 1.2);
    cv.addWeighted(denoised, 1.65, blurFine, -0.65, 0, sharpFine);

    // Stage B: Medium micro-contrast USM (sigma ~3.0, amount 0.25) -> counters fixed-focus softness
    cv.GaussianBlur(sharpFine, blurMid, new cv.Size(0, 0), 3.0);
    cv.addWeighted(sharpFine, 1.25, blurMid, -0.25, 0, sharpFinal);

    cv.cvtColor(sharpFinal, outRgba, cv.COLOR_RGB2RGBA);
    cv.imshow(out, outRgba);
  } catch {
    // Keep Step 1 enhanced canvas if any OpenCV op fails
  } finally {
    rgba.delete();
    rgb.delete();
    lab.delete();
    labChannels.delete();
    lClahe.delete();
    rgbLocal.delete();
    denoised.delete();
    blurFine.delete();
    blurMid.delete();
    sharpFine.delete();
    sharpFinal.delete();
    outRgba.delete();
    clahe.delete();
  }

  return out;
}
