export interface Point {
  /** Normalized X coordinate in [0, 1] */
  x: number;
  /** Normalized Y coordinate in [0, 1] */
  y: number;
}

/** Four corners ordered as [topLeft, topRight, bottomRight, bottomLeft] */
export type Quad = [Point, Point, Point, Point];

export type ScannerStep = 'camera' | 'adjust' | 'result';

export type DeskTheme = 'light' | 'dark';

export type ScanPhase = 'searching' | 'locking' | 'scanning';

export type DistanceHint = 'good' | 'too-close' | 'too-far';

export interface DetectionState {
  quad: Quad | null;
  confidence: number;
  phase: ScanPhase;
  /** 0..1 progress of the active laser scan sweep across the detected Polaroid */
  scanProgress: number;
  /** Whether the OpenCV WASM engine is ready */
  engineReady: boolean;
  /** Distance guidance for fixed-focus laptop webcams */
  distanceHint: DistanceHint;
}

/**
 * Data model for a scanned Polaroid photo.
 * Designed to integrate directly with the future Minne album module.
 */
export interface ScannedPhoto {
  id: string;
  /** Cropped 46×62mm inner image data URL for the 3D Instax Mini card */
  photoUrl: string;
  /** Full 54×86mm flattened physical scan data URL */
  fullCardUrl: string;
  /** Optional handwritten caption on the bottom chin */
  caption: string;
  createdAt: number;
  /** Instax Mini physical aspect ratio (54 / 86) */
  aspectRatio: number;
}
