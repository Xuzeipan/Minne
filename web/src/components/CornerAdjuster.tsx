import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, RotateCcw, Wand2 } from 'lucide-react';
import type { Point, Quad } from '../types/scanner';
import { getDefaultGuideQuad, INSTAX_MINI } from '../utils/perspectiveWarp';

interface CornerAdjusterProps {
  sourceCanvas: HTMLCanvasElement;
  initialQuad: Quad;
  enhance: boolean;
  onToggleEnhance: () => void;
  onRetake: () => void;
  onConfirm: (quad: Quad) => void;
}

const CORNER_LABELS = ['左上', '右上', '右下', '左下'] as const;

/**
 * Bilinear interpolation inside a quad for normalized (u, v) in [0..1]×[0..1].
 * Used to preview the inner 46×62mm photo aperture directly on the captured frame.
 */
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

export function CornerAdjuster({
  sourceCanvas,
  initialQuad,
  enhance,
  onToggleEnhance,
  onRetake,
  onConfirm,
}: CornerAdjusterProps) {
  const [quad, setQuad] = useState<Quad>(initialQuad);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const previewUrl = useMemo(() => sourceCanvas.toDataURL('image/jpeg', 0.9), [sourceCanvas]);

  // Inner 46x62mm photo window projected onto the user's quad
  const innerPhotoQuad = useMemo<Quad>(() => {
    const u0 = INSTAX_MINI.marginLeftMm / INSTAX_MINI.cardWidthMm;
    const u1 = (INSTAX_MINI.cardWidthMm - INSTAX_MINI.marginRightMm) / INSTAX_MINI.cardWidthMm;
    const v0 = INSTAX_MINI.marginTopMm / INSTAX_MINI.cardHeightMm;
    const v1 = (INSTAX_MINI.cardHeightMm - INSTAX_MINI.marginBottomMm) / INSTAX_MINI.cardHeightMm;
    return [
      bilerp(quad, u0, v0),
      bilerp(quad, u1, v0),
      bilerp(quad, u1, v1),
      bilerp(quad, u0, v1),
    ];
  }, [quad]);

  useEffect(() => {
    if (activeIndex === null) return;

    const handleMove = (e: PointerEvent) => {
      const box = containerRef.current?.getBoundingClientRect();
      if (!box || box.width === 0 || box.height === 0) return;

      const x = Math.max(0.01, Math.min(0.99, (e.clientX - box.left) / box.width));
      const y = Math.max(0.01, Math.min(0.99, (e.clientY - box.top) / box.height));

      setQuad((prev) => {
        const next: Quad = [
          { ...prev[0] },
          { ...prev[1] },
          { ...prev[2] },
          { ...prev[3] },
        ];
        next[activeIndex] = { x, y };
        return next;
      });
    };

    const handleUp = () => setActiveIndex(null);

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [activeIndex]);

  const toSvgPoints = (q: Quad) =>
    q.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');

  return (
    <div className="adjust-layout">
      <div className="adjust-stage">
        <div ref={containerRef} className="adjust-frame">
          <img
            src={previewUrl}
            alt="已捕获的拍立得画面"
            className="adjust-img"
            draggable={false}
          />

          <svg
            className="adjust-svg"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <mask id="adjust-quad-mask">
                <rect x="0" y="0" width="100" height="100" fill="white" />
                <polygon points={toSvgPoints(quad)} fill="black" />
              </mask>
            </defs>

            <rect
              x="0"
              y="0"
              width="100"
              height="100"
              fill="rgba(10, 10, 12, 0.45)"
              mask="url(#adjust-quad-mask)"
            />

            {/* Outer 54x86mm physical card border */}
            <polygon
              points={toSvgPoints(quad)}
              fill="none"
              stroke="#ffffff"
              strokeWidth="2"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />

            {/* Inner 46x62mm photo crop preview */}
            <polygon
              points={toSvgPoints(innerPhotoQuad)}
              fill="none"
              stroke="#34d399"
              strokeWidth="1.5"
              strokeDasharray="4 3"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>

          {/* Draggable 4 Corner Handles */}
          {quad.map((pt, idx) => (
            <button
              key={idx}
              type="button"
              className={`corner-handle ${activeIndex === idx ? 'is-active' : ''}`}
              style={{
                left: `${pt.x * 100}%`,
                top: `${pt.y * 100}%`,
              }}
              aria-label={`拖动调整${CORNER_LABELS[idx]}角点`}
              onPointerDown={(e) => {
                e.preventDefault();
                setActiveIndex(idx);
              }}
            >
              <span className="corner-handle-dot" />
            </button>
          ))}
        </div>
      </div>

      <div className="dock-wrap">
        <div className="dock" role="toolbar" aria-label="角点校准操作栏">
          <button type="button" className="dock-btn" onClick={onRetake}>
            <ArrowLeft size={15} />
            <span>重拍</span>
          </button>

          <button
            type="button"
            className="dock-btn"
            onClick={() =>
              setQuad(getDefaultGuideQuad(sourceCanvas.width, sourceCanvas.height))
            }
          >
            <RotateCcw size={15} />
            <span>重置选区</span>
          </button>

          <button
            type="button"
            className={`dock-btn ${enhance ? 'is-toggled' : ''}`}
            onClick={onToggleEnhance}
          >
            <Wand2 size={15} />
            <span>{enhance ? '校色 开' : '校色 关'}</span>
          </button>

          <div className="dock-sep" aria-hidden="true" />

          <button
            type="button"
            className="shutter-btn"
            onClick={() => onConfirm(quad)}
          >
            <Check size={16} />
            <span>生成 3D 相纸</span>
          </button>
        </div>

        <p className="hint-text">
          将 4 个白点对齐拍立得外边框四角，绿色虚线会自动对准 46×62mm 画面区域
        </p>
      </div>
    </div>
  );
}
