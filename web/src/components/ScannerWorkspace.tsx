import { useCallback, useRef, useState } from 'react';
import {
  Camera,
  Clock,
  Download,
  Layers,
  PenLine,
  Repeat2,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { Quad, ScannedPhoto, ScannerStep } from '../types/scanner';
import { INSTAX_MINI, warpCardAndExtractPhoto } from '../utils/perspectiveWarp';
import { enhanceScannedCanvas } from '../utils/imageEnhance';
import { fuseMultiAngleScans, type AngleCapture } from '../utils/glareFusion';
import { CameraViewfinder } from './CameraViewfinder';
import { CornerAdjuster } from './CornerAdjuster';
import { InstaxMiniCard, type InstaxMiniCardHandle } from './InstaxMiniCard';

interface ScannerWorkspaceProps {
  step: ScannerStep;
  onStepChange: (step: ScannerStep) => void;
  onOrientationChange?: (info: { isBack: boolean; angleDeg: number } | null) => void;
  /** Extension point reserved for the future album feature */
  onSaveToAlbum?: (photo: ScannedPhoto) => void;
}

export function ScannerWorkspace({
  step,
  onStepChange,
  onOrientationChange,
  onSaveToAlbum,
}: ScannerWorkspaceProps) {
  const [captures, setCaptures] = useState<AngleCapture[]>([]);
  const [rawPhotoCanvas, setRawPhotoCanvas] = useState<HTMLCanvasElement | null>(null);
  const [rawCardCanvas, setRawCardCanvas] = useState<HTMLCanvasElement | null>(null);
  const [fusedCount, setFusedCount] = useState(1);
  const [enhance, setEnhance] = useState(true);
  const [scannedPhoto, setScannedPhoto] = useState<ScannedPhoto | null>(null);
  const [caption, setCaption] = useState('');
  const [captionOpen, setCaptionOpen] = useState(false);
  const [isBack, setIsBack] = useState(false);
  const [developKey, setDevelopKey] = useState(0);

  const cardRef = useRef<InstaxMiniCardHandle>(null);
  const captionInputRef = useRef<HTMLInputElement>(null);

  const finalizeCanvases = useCallback(
    (
      baseCard: HTMLCanvasElement,
      basePhoto: HTMLCanvasElement,
      useEnhance: boolean,
      replayDev = true,
    ) => {
      setRawCardCanvas(baseCard);
      setRawPhotoCanvas(basePhoto);

      const finalPhotoCanvas = useEnhance ? enhanceScannedCanvas(basePhoto) : basePhoto;
      const finalCardCanvas = useEnhance ? enhanceScannedCanvas(baseCard) : baseCard;

      const photo: ScannedPhoto = {
        id: `minne-${Date.now()}`,
        photoUrl: finalPhotoCanvas.toDataURL('image/png'),
        fullCardUrl: finalCardCanvas.toDataURL('image/png'),
        caption,
        createdAt: Date.now(),
        aspectRatio: INSTAX_MINI.cardAspect,
      };

      setScannedPhoto(photo);
      if (replayDev) {
        setDevelopKey((k) => k + 1);
      }
      onStepChange('result');
      onSaveToAlbum?.(photo);
    },
    [caption, onSaveToAlbum, onStepChange],
  );

  const handleScanComplete = useCallback(
    (incoming: AngleCapture[], autoProceed: boolean) => {
      if (incoming.length === 0) return;
      setCaptures(incoming);
      onOrientationChange?.(null);

      if (autoProceed) {
        const { fullCardCanvas, photoCanvas, alignedCount } = fuseMultiAngleScans(incoming);
        setFusedCount(alignedCount);
        finalizeCanvases(fullCardCanvas, photoCanvas, enhance, true);
      } else {
        setFusedCount(1);
        onStepChange('adjust');
      }
    },
    [enhance, finalizeCanvases, onOrientationChange, onStepChange],
  );

  const handleConfirmCorners = useCallback(
    (finalQuad: Quad) => {
      const primary = captures[0];
      if (!primary) return;

      const updated: AngleCapture[] = [
        { canvas: primary.canvas, quad: finalQuad },
        ...captures.slice(1),
      ];
      setCaptures(updated);

      if (updated.length > 1) {
        const { fullCardCanvas, photoCanvas, alignedCount } = fuseMultiAngleScans(updated);
        setFusedCount(alignedCount);
        finalizeCanvases(fullCardCanvas, photoCanvas, enhance, true);
      } else {
        const { fullCardCanvas, photoCanvas } = warpCardAndExtractPhoto(
          primary.canvas,
          finalQuad,
        );
        setFusedCount(1);
        finalizeCanvases(fullCardCanvas, photoCanvas, enhance, true);
      }
    },
    [captures, enhance, finalizeCanvases],
  );

  const handleToggleEnhanceLive = () => {
    const next = !enhance;
    setEnhance(next);
    if (step === 'result' && rawCardCanvas && rawPhotoCanvas) {
      finalizeCanvases(rawCardCanvas, rawPhotoCanvas, next, false);
    }
  };

  const handleDownload = () => {
    if (!scannedPhoto) return;
    const link = document.createElement('a');
    link.href = scannedPhoto.fullCardUrl;
    link.download = `${scannedPhoto.id}.png`;
    link.click();
  };

  const handleRetake = () => {
    setCaptionOpen(false);
    onOrientationChange?.(null);
    onStepChange('camera');
  };

  const handleBackToAdjust = () => {
    if (captures.length === 0) {
      handleRetake();
      return;
    }
    setCaptionOpen(false);
    onOrientationChange?.(null);
    onStepChange('adjust');
  };

  if (step === 'camera') {
    return <CameraViewfinder onScanComplete={handleScanComplete} />;
  }

  if (step === 'adjust' && captures[0]) {
    return (
      <CornerAdjuster
        sourceCanvas={captures[0].canvas}
        initialQuad={captures[0].quad}
        enhance={enhance}
        onToggleEnhance={() => setEnhance((v) => !v)}
        onRetake={handleRetake}
        onConfirm={handleConfirmCorners}
      />
    );
  }

  if (step === 'result' && scannedPhoto) {
    return (
      <div className="result-layout">
        {fusedCount > 1 && (
          <div className="fusion-badge">
            <Layers size={12} />
            <span>已融合 {fusedCount} 个角度消除反光</span>
          </div>
        )}

        <div className="result-stage">
          <InstaxMiniCard
            ref={cardRef}
            photoUrl={scannedPhoto.photoUrl}
            caption={caption}
            developKey={developKey}
            onInteractStart={() => setCaptionOpen(false)}
            onOrientationChange={(info) => {
              setIsBack(info.isBack);
              onOrientationChange?.(info);
            }}
          />
        </div>

        <div className="dock-wrap">
          <div className={`caption-bar ${captionOpen ? 'is-open' : ''}`}>
            <input
              ref={captionInputRef}
              className="caption-input"
              type="text"
              maxLength={26}
              value={caption}
              placeholder="留白或手写一句纪念…"
              aria-label="相纸底部手写签字"
              onChange={(e) => setCaption(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  setCaptionOpen(false);
                }
              }}
            />
            <button
              type="button"
              className="dock-btn dock-btn-sm"
              onClick={() => setCaptionOpen(false)}
            >
              完成
            </button>
          </div>

          <div className="dock" role="toolbar" aria-label="3D 相纸操作栏">
            <button
              type="button"
              className="dock-btn"
              onClick={() => cardRef.current?.flip(1)}
            >
              <Repeat2 size={15} />
              <span>{isBack ? '翻回正面' : '翻到背面'}</span>
            </button>

            <button
              type="button"
              className="dock-btn"
              onClick={() => cardRef.current?.replayDevelop()}
            >
              <Clock size={15} />
              <span>重新显影</span>
            </button>

            <button
              type="button"
              className="dock-btn"
              onClick={() => {
                cardRef.current?.ensureFront();
                setCaptionOpen((open) => {
                  const next = !open;
                  if (next) {
                    window.setTimeout(() => {
                      captionInputRef.current?.focus();
                      captionInputRef.current?.select();
                    }, 40);
                  }
                  return next;
                });
              }}
            >
              <PenLine size={15} />
              <span>签字</span>
            </button>

            <button
              type="button"
              className={`dock-btn ${enhance ? 'is-toggled' : ''}`}
              onClick={handleToggleEnhanceLive}
            >
              <Sparkles size={15} />
              <span>{enhance ? '锐化增强 开' : '锐化增强 关'}</span>
            </button>

            <button type="button" className="dock-btn" onClick={handleBackToAdjust}>
              <SlidersHorizontal size={15} />
              <span>微调四角</span>
            </button>

            <div className="dock-sep" aria-hidden="true" />

            <button type="button" className="dock-btn" onClick={handleDownload}>
              <Download size={15} />
              <span>导出图片</span>
            </button>

            <button type="button" className="shutter-btn" onClick={handleRetake}>
              <Camera size={15} />
              <span>再扫一张</span>
            </button>
          </div>

          <p className="hint-text">
            手指拖动自由旋转或轻甩翻转 · 点击翻面查看背面乳剂膜
          </p>
        </div>
      </div>
    );
  }

  return <CameraViewfinder onScanComplete={handleScanComplete} />;
}
