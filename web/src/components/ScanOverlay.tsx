import type { DetectionState, Point, Quad } from '../types/scanner';
import { INSTAX_MINI } from '../utils/perspectiveWarp';

interface ScanOverlayProps {
  guideQuad: Quad;
  detection: DetectionState;
  autoScan: boolean;
  /** Optional guided angle prompt for multi-angle anti-glare mode */
  anglePrompt?: string;
}

function quadToPoints(quad: Quad): string {
  return quad.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');
}

function lerpPoint(a: Point, b: Point, t: number): Point {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

function bilerp(quad: Quad, u: number, v: number): Point {
  const [tl, tr, br, bl] = quad;
  const top = lerpPoint(tl, tr, u);
  const bot = lerpPoint(bl, br, u);
  return lerpPoint(top, bot, v);
}

export function ScanOverlay({
  guideQuad,
  detection,
  autoScan,
  anglePrompt,
}: ScanOverlayProps) {
  const [tl, tr, , bl] = guideQuad;
  const gw = (tr.x - tl.x) * 100;
  const gh = (bl.y - tl.y) * 100;
  const gx = tl.x * 100;
  const gy = tl.y * 100;

  const detected = detection.quad;
  const isScanning = detection.phase === 'scanning';
  const progress = detection.scanProgress;
  const cornerLen = Math.min(gw, gh) * 0.14;

  // Inner 46x62mm photo aperture preview inside the detected 54x86mm card
  let innerDetectedPoly = '';
  if (detected) {
    const u0 = INSTAX_MINI.marginLeftMm / INSTAX_MINI.cardWidthMm;
    const u1 = (INSTAX_MINI.cardWidthMm - INSTAX_MINI.marginRightMm) / INSTAX_MINI.cardWidthMm;
    const v0 = INSTAX_MINI.marginTopMm / INSTAX_MINI.cardHeightMm;
    const v1 = (INSTAX_MINI.cardHeightMm - INSTAX_MINI.marginBottomMm) / INSTAX_MINI.cardHeightMm;
    innerDetectedPoly = quadToPoints([
      bilerp(detected, u0, v0),
      bilerp(detected, u1, v0),
      bilerp(detected, u1, v1),
      bilerp(detected, u0, v1),
    ]);
  }

  // Perspective-aligned laser beam geometry sweeping from top edge (TL-TR) to bottom edge (BL-BR)
  let beamLeft: Point | null = null;
  let beamRight: Point | null = null;
  let sweptPoly = '';
  let trailPoly = '';

  if (isScanning && detected) {
    const [dTL, dTR, dBR, dBL] = detected;
    beamLeft = lerpPoint(dTL, dBL, progress);
    beamRight = lerpPoint(dTR, dBR, progress);
    sweptPoly = quadToPoints([dTL, dTR, beamRight, beamLeft]);

    const trailT = Math.max(0, progress - 0.18);
    const trailLeft = lerpPoint(dTL, dBL, trailT);
    const trailRight = lerpPoint(dTR, dBR, trailT);
    trailPoly = quadToPoints([trailLeft, trailRight, beamRight, beamLeft]);
  }

  let statusText = '正在初始化 OpenCV 扫描引擎…';
  if (detection.engineReady) {
    if (isScanning) {
      statusText = `正在扫描拍立得… ${Math.round(progress * 100)}%`;
    } else if (detected) {
      if (detection.distanceHint === 'too-close') {
        statusText = '稍微抬高手机一点，完整拍下白边';
      } else if (detection.distanceHint === 'too-far') {
        statusText = '手机再靠近相纸一点，细节更清晰';
      } else if (anglePrompt) {
        statusText = `${anglePrompt} · 已锁定`;
      } else {
        statusText = autoScan
          ? '已贴边锁定 · 拿稳手机自动扫描'
          : '已贴边锁定 · 点击下方快门扫描';
      }
    } else {
      statusText = anglePrompt ?? '将拍立得平放在桌面，手机微微斜 15° 对准';
    }
  }

  return (
    <div className="scan-overlay" aria-hidden="true">
      <svg
        className="scan-overlay-svg"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <defs>
          <mask id="guide-cutout-mask">
            <rect x="0" y="0" width="100" height="100" fill="white" />
            {detected ? (
              <polygon points={quadToPoints(detected)} fill="black" />
            ) : (
              <rect x={gx} y={gy} width={gw} height={gh} rx="0.9" ry="0.9" fill="black" />
            )}
          </mask>
          <linearGradient id="scan-trail-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#34d399" stopOpacity="0.02" />
            <stop offset="100%" stopColor="#34d399" stopOpacity="0.42" />
          </linearGradient>
        </defs>

        {/* Soft dark mask outside detected card or guide box */}
        <rect
          x="0"
          y="0"
          width="100"
          height="100"
          fill={detected ? 'rgba(10, 11, 13, 0.42)' : 'rgba(12, 12, 14, 0.28)'}
          mask="url(#guide-cutout-mask)"
        />

        {/* Subtle reference guide brackets when searching */}
        {!detected && (
          <g
            fill="none"
            stroke="rgba(255, 255, 255, 0.78)"
            strokeWidth="2.2"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          >
            <path d={`M ${gx} ${gy + cornerLen} L ${gx} ${gy} L ${gx + cornerLen} ${gy}`} vectorEffect="non-scaling-stroke" />
            <path d={`M ${gx + gw - cornerLen} ${gy} L ${gx + gw} ${gy} L ${gx + gw} ${gy + cornerLen}`} vectorEffect="non-scaling-stroke" />
            <path d={`M ${gx + gw} ${gy + gh - cornerLen} L ${gx + gw} ${gy + gh} L ${gx + gw - cornerLen} ${gy + gh}`} vectorEffect="non-scaling-stroke" />
            <path d={`M ${gx + cornerLen} ${gy + gh} L ${gx} ${gy + gh} L ${gx} ${gy + gh - cornerLen}`} vectorEffect="non-scaling-stroke" />
          </g>
        )}

        {/* Magnetic OpenCV-tracked Polaroid quadrilateral */}
        {detected && (
          <g>
            {/* Swept region tint during active scan */}
            {isScanning && sweptPoly && (
              <polygon points={sweptPoly} fill="rgba(52, 211, 153, 0.14)" />
            )}

            {/* Glowing beam trail */}
            {isScanning && trailPoly && (
              <polygon points={trailPoly} fill="url(#scan-trail-grad)" />
            )}

            {/* Outer magnetic frame (54x86mm full card) */}
            <polygon
              points={quadToPoints(detected)}
              fill={isScanning ? 'rgba(52, 211, 153, 0.05)' : 'rgba(52, 211, 153, 0.10)'}
              stroke={isScanning ? '#6ee7b7' : '#34d399'}
              strokeWidth={isScanning ? '2.8' : '2.2'}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />

            {/* Inner 46x62mm photo aperture preview */}
            {innerDetectedPoly && (
              <polygon
                points={innerDetectedPoly}
                fill="none"
                stroke="rgba(255, 255, 255, 0.55)"
                strokeWidth="1.2"
                strokeDasharray="4 3"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}

            {/* Perspective laser beam line */}
            {isScanning && beamLeft && beamRight && (
              <g>
                <line
                  x1={beamLeft.x * 100}
                  y1={beamLeft.y * 100}
                  x2={beamRight.x * 100}
                  y2={beamRight.y * 100}
                  stroke="#34d399"
                  strokeWidth="6"
                  strokeOpacity="0.45"
                  vectorEffect="non-scaling-stroke"
                />
                <line
                  x1={beamLeft.x * 100}
                  y1={beamLeft.y * 100}
                  x2={beamRight.x * 100}
                  y2={beamRight.y * 100}
                  stroke="#ecfdf5"
                  strokeWidth="2.2"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            )}

            {/* 4 corner lock dots */}
            {detected.map((pt, idx) => (
              <circle
                key={idx}
                cx={pt.x * 100}
                cy={pt.y * 100}
                r="0.85"
                fill={isScanning ? '#ecfdf5' : '#34d399'}
                stroke="#065f46"
                strokeWidth="0.3"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
        )}
      </svg>

      {/* Bottom status pill */}
      <div
        className={`scan-status-pill ${detected ? 'is-locked' : ''} ${isScanning ? 'is-scanning' : ''}`}
      >
        <span className="scan-status-dot" />
        <span>{statusText}</span>
        {isScanning && (
          <span className="scan-progress-track">
            <span
              className="scan-progress-fill"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </span>
        )}
      </div>
    </div>
  );
}
