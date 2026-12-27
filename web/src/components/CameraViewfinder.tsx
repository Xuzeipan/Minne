import { useCallback, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  Layers,
  RefreshCw,
  RotateCcw,
  Sparkles,
  SwitchCamera,
} from 'lucide-react';
import type { Quad } from '../types/scanner';
import type { AngleCapture } from '../utils/glareFusion';
import { useCameraStream } from '../hooks/useCameraStream';
import { useCardDetector } from '../hooks/useCardDetector';
import { getDefaultGuideQuad } from '../utils/perspectiveWarp';
import { detectPolaroidWithOpenCV } from '../utils/cardDetector';
import { getOpenCVSync, loadOpenCV } from '../utils/opencvLoader';
import { ScanOverlay } from './ScanOverlay';

interface CameraViewfinderProps {
  /** Called with 1 capture (single mode) or 2-3 captures (multi-angle anti-glare mode) */
  onScanComplete: (captures: AngleCapture[], autoProceed: boolean) => void;
}

const TARGET_ANGLES = 3;
const ANGLE_GUIDES = [
  '1/3 · 手机微微向左斜 15° 对准',
  '2/3 · 请向右移动或右倾 15°（移动后自动扫）',
  '3/3 · 请向上移动或前倾 15°（移动后自动扫）',
] as const;

export function CameraViewfinder({ onScanComplete }: CameraViewfinderProps) {
  const [autoScan, setAutoScan] = useState(true);
  const [antiGlareMode, setAntiGlareMode] = useState(true);
  const [captures, setCaptures] = useState<Array<AngleCapture & { thumbUrl: string }>>([]);
  const [videoDims, setVideoDims] = useState({ width: 1080, height: 1920 });
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const capturesRef = useRef(captures);
  capturesRef.current = captures;

  const antiGlareRef = useRef(antiGlareMode);
  antiGlareRef.current = antiGlareMode;

  const {
    videoRef,
    status,
    errorMessage,
    facingMode,
    torchSupported,
    torchOn,
    toggleFacingMode,
    toggleTorch,
    retry,
  } = useCameraStream(true);

  const mirrored = facingMode === 'user';

  const guideQuad = useMemo(
    () => getDefaultGuideQuad(videoDims.width, videoDims.height),
    [videoDims.width, videoDims.height],
  );

  const handleSingleShot = useCallback(
    (bestCanvas: HTMLCanvasElement, bestQuad: Quad) => {
      if (!antiGlareRef.current) {
        onScanComplete([{ canvas: bestCanvas, quad: bestQuad }], true);
        return;
      }

      // Generate small thumbnail for the angle progress strip
      const thumb = document.createElement('canvas');
      thumb.width = 72;
      thumb.height = 96;
      const tctx = thumb.getContext('2d');
      tctx?.drawImage(bestCanvas, 0, 0, thumb.width, thumb.height);
      const thumbUrl = thumb.toDataURL('image/jpeg', 0.65);

      const nextList = [
        ...capturesRef.current,
        { canvas: bestCanvas, quad: bestQuad, thumbUrl },
      ];

      if (nextList.length >= TARGET_ANGLES) {
        setCaptures([]);
        onScanComplete(
          nextList.map(({ canvas, quad }) => ({ canvas, quad })),
          true,
        );
      } else {
        setCaptures(nextList);
      }
    },
    [onScanComplete],
  );

  const { detection, triggerManualScan } = useCardDetector({
    videoRef,
    enabled: status === 'ready',
    mirrored,
    autoScan,
    requireAngleShift: antiGlareMode && captures.length > 0,
    onScanComplete: handleSingleShot,
  });

  const handleUploadFile = async (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      const maxDim = 1800;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, w, h);
        const cv = getOpenCVSync() ?? (await loadOpenCV().catch(() => null));
        const work = document.createElement('canvas');
        const detected = cv ? detectPolaroidWithOpenCV(cv, work, canvas, false) : null;
        if (detected) {
          onScanComplete([{ canvas, quad: detected.quad }], true);
        } else {
          onScanComplete([{ canvas, quad: getDefaultGuideQuad(w, h) }], false);
        }
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const isScanning = detection.phase === 'scanning';
  const isLocked = Boolean(detection.quad);
  const currentAnglePrompt = antiGlareMode
    ? ANGLE_GUIDES[Math.min(captures.length, TARGET_ANGLES - 1)]
    : undefined;

  return (
    <div className="mobile-camera-shell">
      {/* Top translucent HUD */}
      <div className="mobile-cam-topbar">
        <div className="mobile-brand-pill">
          <span className="mobile-brand-name" lang="en">
            Minne
          </span>
          <span className={`cv-dot ${detection.engineReady ? 'is-ready' : ''}`} />
          <span className="mobile-brand-sub">
            {detection.engineReady ? '扫描就绪' : '加载引擎…'}
          </span>
        </div>

        <div className="mobile-cam-top-actions">
          <button
            type="button"
            className={`cam-mode-pill ${antiGlareMode ? 'is-active' : ''}`}
            onClick={() => {
              setAntiGlareMode((v) => !v);
              setCaptures([]);
            }}
            aria-label="切换多角度去反光模式"
          >
            <Layers size={13} />
            <span>{antiGlareMode ? '去反光 3角度' : '单次快扫'}</span>
          </button>

          {torchSupported && status === 'ready' && (
            <button
              type="button"
              className={`cam-icon-btn ${torchOn ? 'is-active' : ''}`}
              onClick={() => void toggleTorch()}
              aria-label="开关补光灯"
            >
              {torchOn ? <Flashlight size={17} /> : <FlashlightOff size={17} />}
            </button>
          )}
          {status === 'ready' && (
            <button
              type="button"
              className="cam-icon-btn"
              onClick={toggleFacingMode}
              aria-label="切换前后摄像头"
            >
              <SwitchCamera size={17} />
            </button>
          )}
        </div>
      </div>

      {/* Multi-angle progress tray when at least 1 shot is collected */}
      {antiGlareMode && captures.length > 0 && (
        <div className="angle-tray">
          <div className="angle-thumbs">
            {[0, 1, 2].map((idx) => {
              const item = captures[idx];
              return (
                <div
                  key={idx}
                  className={`angle-slot ${item ? 'is-filled' : idx === captures.length ? 'is-next' : ''}`}
                >
                  {item ? (
                    <img src={item.thumbUrl} alt={`角度 ${idx + 1}`} />
                  ) : (
                    <span>{idx + 1}</span>
                  )}
                </div>
              );
            })}
          </div>

          <div className="angle-tray-actions">
            {captures.length >= 2 && (
              <button
                type="button"
                className="angle-action-btn is-primary"
                onClick={() => {
                  const list = captures.map(({ canvas, quad }) => ({ canvas, quad }));
                  setCaptures([]);
                  onScanComplete(list, true);
                }}
              >
                <Check size={13} />
                <span>立即合成 ({captures.length})</span>
              </button>
            )}
            <button
              type="button"
              className="angle-action-btn"
              onClick={() => setCaptures([])}
              aria-label="重来"
            >
              <RotateCcw size={13} />
              <span>重来</span>
            </button>
          </div>
        </div>
      )}

      {/* Live Camera Stage */}
      <div className="mobile-viewfinder-stage">
        <div className="mobile-video-wrap">
          <video
            ref={videoRef}
            className={`mobile-video ${mirrored ? 'is-mirrored' : ''}`}
            playsInline
            muted
            autoPlay
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth && v.videoHeight) {
                setVideoDims({ width: v.videoWidth, height: v.videoHeight });
              }
            }}
          />

          {status === 'ready' && (
            <ScanOverlay
              guideQuad={guideQuad}
              detection={detection}
              autoScan={autoScan}
              anglePrompt={currentAnglePrompt}
            />
          )}
        </div>

        {status === 'requesting' && (
          <div className="viewfinder-state">
            <Camera size={30} strokeWidth={1.6} />
            <p className="viewfinder-state-title">正在打开手机后置摄像头…</p>
            <p className="viewfinder-state-sub">请在弹窗中点击「允许」访问相机</p>
          </div>
        )}

        {status === 'error' && (
          <div className="viewfinder-state">
            <Camera size={30} strokeWidth={1.6} />
            <p className="viewfinder-state-title">无法启动摄像头</p>
            <p className="viewfinder-state-sub">{errorMessage}</p>
            <div className="viewfinder-state-actions">
              <button type="button" className="btn-primary" onClick={retry}>
                <RefreshCw size={15} />
                <span>重试</span>
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => uploadInputRef.current?.click()}
              >
                <ImagePlus size={15} />
                <span>从相册导入</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom native-style camera control bar */}
      <div className="mobile-cam-controls">
        <button
          type="button"
          className="cam-side-btn"
          disabled={isScanning}
          onClick={() => uploadInputRef.current?.click()}
          aria-label="从相册选择照片"
        >
          <ImagePlus size={20} />
          <span>相册</span>
        </button>

        <button
          type="button"
          className={`mobile-shutter-ring ${isLocked ? 'is-locked' : ''} ${isScanning ? 'is-scanning' : ''}`}
          disabled={status !== 'ready' || isScanning}
          onClick={() => triggerManualScan(detection.quad ?? guideQuad)}
          aria-label="立即扫描拍立得"
        >
          <span className="mobile-shutter-core" />
        </button>

        <button
          type="button"
          className={`cam-side-btn ${autoScan ? 'is-active' : ''}`}
          onClick={() => setAutoScan((v) => !v)}
          aria-label="切换自动扫描"
        >
          <Sparkles size={20} />
          <span>{autoScan ? '自动开' : '自动关'}</span>
        </button>
      </div>

      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          void handleUploadFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </div>
  );
}
