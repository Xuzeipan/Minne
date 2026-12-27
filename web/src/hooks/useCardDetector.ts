import { useCallback, useEffect, useRef, useState } from 'react';
import type { DetectionState, DistanceHint, Quad, ScanPhase } from '../types/scanner';
import {
  computeSharpnessScore,
  detectPolaroidWithOpenCV,
  getQuadAreaRatio,
  lerpQuad,
  maxQuadDelta,
} from '../utils/cardDetector';
import { loadOpenCV, type OpenCVInstance } from '../utils/opencvLoader';
import { playScanCompleteSound, playScanStartSound } from '../utils/scanSound';

interface UseCardDetectorOptions {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  enabled: boolean;
  mirrored: boolean;
  autoScan: boolean;
  /** When true (e.g. shots 2 & 3 of multi-angle mode), waits for user to move/tilt phone before auto-locking again */
  requireAngleShift?: boolean;
  onScanComplete: (bestCanvas: HTMLCanvasElement, bestQuad: Quad) => void;
}

const DETECT_INTERVAL_MS = 75;
const LOCK_HOLD_MS = 650;
const SCAN_SWEEP_MS = 1040;
const STABLE_DELTA = 0.028;
const POST_CAPTURE_COOLDOWN_MS = 2300;
const MIN_ANGLE_SHIFT_DELTA = 0.035;

function getDistanceHint(quad: Quad): DistanceHint {
  const area = getQuadAreaRatio(quad);
  if (area > 0.46) return 'too-close';
  if (area < 0.09) return 'too-far';
  return 'good';
}

function snapshotVideo(video: HTMLVideoElement, mirrored: boolean): HTMLCanvasElement | null {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return null;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  if (mirrored) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, w, h);
  return canvas;
}

export function useCardDetector({
  videoRef,
  enabled,
  mirrored,
  autoScan,
  requireAngleShift = false,
  onScanComplete,
}: UseCardDetectorOptions) {
  const [detection, setDetection] = useState<DetectionState>({
    quad: null,
    confidence: 0,
    phase: 'searching',
    scanProgress: 0,
    engineReady: false,
    distanceHint: 'good',
  });

  const onScanCompleteRef = useRef(onScanComplete);
  onScanCompleteRef.current = onScanComplete;

  const autoScanRef = useRef(autoScan);
  autoScanRef.current = autoScan;

  const mirroredRef = useRef(mirrored);
  mirroredRef.current = mirrored;

  const requireShiftRef = useRef(requireAngleShift);
  requireShiftRef.current = requireAngleShift;

  const manualScanRequestRef = useRef<Quad | null>(null);

  const triggerManualScan = useCallback((fallbackQuad: Quad) => {
    manualScanRequestRef.current = fallbackQuad;
  }, []);

  useEffect(() => {
    if (!enabled) {
      setDetection((prev) => ({
        ...prev,
        quad: null,
        confidence: 0,
        phase: 'searching',
        scanProgress: 0,
      }));
      return;
    }

    let cancelled = false;
    let cvInstance: OpenCVInstance | null = null;

    void loadOpenCV()
      .then((cv) => {
        if (cancelled) return;
        cvInstance = cv;
        setDetection((prev) => ({ ...prev, engineReady: true }));
      })
      .catch(() => {
        // Keep manual scan available even if WASM fails to load
      });

    const workCanvas = document.createElement('canvas');
    let rafId = 0;
    let lastDetectTime = 0;
    let smoothedQuad: Quad | null = null;
    let missCount = 0;

    let phase: ScanPhase = 'searching';
    let lockStart = 0;
    let scanStart = 0;
    let scanQuad: Quad | null = null;
    let lastSampleTime = 0;
    let bestFrame: { canvas: HTMLCanvasElement; quad: Quad; sharpness: number } | null = null;
    let cooldownUntil = 0;
    let lastCapturedQuad: Quad | null = null;
    let hasMovedSinceLastShot = true;

    const resetScan = () => {
      phase = 'searching';
      lockStart = 0;
      scanStart = 0;
      scanQuad = null;
      bestFrame = null;
    };

    const loop = (now: number) => {
      if (cancelled) return;
      rafId = requestAnimationFrame(loop);

      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;

      // Check if user manually clicked shutter (bypasses cooldown & angle-shift wait)
      if (manualScanRequestRef.current && phase !== 'scanning') {
        const targetQuad = smoothedQuad ?? manualScanRequestRef.current;
        manualScanRequestRef.current = null;
        cooldownUntil = 0;
        hasMovedSinceLastShot = true;
        phase = 'scanning';
        scanStart = now;
        scanQuad = targetQuad;
        bestFrame = null;
        lastSampleTime = 0;
        playScanStartSound();
      }

      // Run OpenCV contour detection periodically
      if (cvInstance && now - lastDetectTime >= DETECT_INTERVAL_MS) {
        lastDetectTime = now;
        const result = detectPolaroidWithOpenCV(
          cvInstance,
          workCanvas,
          video,
          mirroredRef.current,
        );

        if (result) {
          missCount = 0;
          if (!smoothedQuad) {
            smoothedQuad = result.quad;
            if (phase === 'searching') {
              phase = 'locking';
              lockStart = now;
            }
          } else {
            const delta = maxQuadDelta(smoothedQuad, result.quad);
            smoothedQuad = lerpQuad(smoothedQuad, result.quad, 0.36);

            if (lastCapturedQuad && !hasMovedSinceLastShot) {
              if (maxQuadDelta(lastCapturedQuad, smoothedQuad) >= MIN_ANGLE_SHIFT_DELTA) {
                hasMovedSinceLastShot = true;
                lockStart = now;
              }
            }

            if (phase === 'searching') {
              phase = 'locking';
              lockStart = now;
            } else if (phase === 'locking' && delta > STABLE_DELTA) {
              lockStart = now;
            } else if (phase === 'scanning') {
              // Keep scan beam gently tracking minor hand drift
              scanQuad = smoothedQuad;
            }
          }

          const readyAfterShift = !requireShiftRef.current || hasMovedSinceLastShot;

          if (
            phase === 'locking' &&
            autoScanRef.current &&
            readyAfterShift &&
            now >= cooldownUntil &&
            now - lockStart >= LOCK_HOLD_MS
          ) {
            phase = 'scanning';
            scanStart = now;
            scanQuad = smoothedQuad;
            bestFrame = null;
            lastSampleTime = 0;
            playScanStartSound();
          }

          if (phase !== 'scanning') {
            setDetection({
              quad: smoothedQuad,
              confidence: result.confidence,
              phase,
              scanProgress: 0,
              engineReady: true,
              distanceHint: getDistanceHint(smoothedQuad),
            });
          }
        } else {
          missCount++;
          if (missCount >= 5 && phase !== 'scanning') {
            smoothedQuad = null;
            resetScan();
            setDetection({
              quad: null,
              confidence: 0,
              phase: 'searching',
              scanProgress: 0,
              engineReady: Boolean(cvInstance),
              distanceHint: 'good',
            });
          }
        }
      }

      // Drive 60fps laser scan sweep & multi-frame sharpness sampling on Polaroid ROI
      if (phase === 'scanning' && scanQuad) {
        const elapsed = now - scanStart;
        const progress = Math.min(1, elapsed / SCAN_SWEEP_MS);

        // Sample high-res frames every ~130ms during the sweep and keep the sharpest Polaroid ROI
        if (now - lastSampleTime >= 130 || !bestFrame) {
          lastSampleTime = now;
          const snap = snapshotVideo(video, mirroredRef.current);
          if (snap) {
            const sharpness = computeSharpnessScore(cvInstance, snap, scanQuad);
            if (!bestFrame || sharpness >= bestFrame.sharpness) {
              bestFrame = { canvas: snap, quad: scanQuad, sharpness };
            }
          }
        }

        setDetection({
          quad: scanQuad,
          confidence: 0.95,
          phase: 'scanning',
          scanProgress: progress,
          engineReady: Boolean(cvInstance),
          distanceHint: getDistanceHint(scanQuad),
        });

        if (progress >= 1) {
          playScanCompleteSound();
          const finalSnap = bestFrame?.canvas ?? snapshotVideo(video, mirroredRef.current);
          const finalQuad = bestFrame?.quad ?? scanQuad;

          // Give user plenty of time to tilt to the next angle, and wait until they actually move the phone
          cooldownUntil = now + POST_CAPTURE_COOLDOWN_MS;
          lastCapturedQuad = finalQuad;
          hasMovedSinceLastShot = false;
          resetScan();
          setDetection({
            quad: smoothedQuad,
            confidence: 0.85,
            phase: 'searching',
            scanProgress: 0,
            engineReady: Boolean(cvInstance),
            distanceHint: smoothedQuad ? getDistanceHint(smoothedQuad) : 'good',
          });

          if (finalSnap) {
            onScanCompleteRef.current(finalSnap, finalQuad);
          }
        }
      }
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [enabled, videoRef]);

  return { detection, triggerManualScan };
}
