import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import './InstaxMiniCard.css';

export interface InstaxMiniCardHandle {
  flip: (direction?: 1 | -1) => void;
  ensureFront: () => void;
  replayDevelop: () => void;
}

interface InstaxMiniCardProps {
  photoUrl: string;
  caption?: string;
  /** Increment to trigger chemical developing animation */
  developKey?: number;
  onOrientationChange?: (info: { isBack: boolean; angleDeg: number }) => void;
  onInteractStart?: () => void;
}

function rubberband(val: number, limit: number, c = 0.52): number {
  if (Math.abs(val) <= limit) return val;
  const sign = Math.sign(val);
  const over = Math.abs(val) - limit;
  return sign * (limit + (over * limit * c) / (limit + c * over));
}

function project(velocityDegPerSec: number, decel = 0.992): number {
  return ((velocityDegPerSec / 1000) * decel) / (1 - decel);
}

function normalizeAngle(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function isBackFacing(ry: number): boolean {
  const a = normalizeAngle(ry);
  return a > 90 && a < 270;
}

export const InstaxMiniCard = forwardRef<InstaxMiniCardHandle, InstaxMiniCardProps>(
  function InstaxMiniCard(
    { photoUrl, caption = '', developKey = 0, onOrientationChange, onInteractStart },
    ref,
  ) {
    const stageRef = useRef<HTMLDivElement>(null);
    const cardRef = useRef<HTMLDivElement>(null);
    const deskShadowRef = useRef<HTMLDivElement>(null);
    const contactShadowRef = useRef<HTMLDivElement>(null);
    const photoWindowRef = useRef<HTMLDivElement>(null);
    const audioCtxRef = useRef<AudioContext | null>(null);
    const onOrientationRef = useRef(onOrientationChange);
    const onInteractRef = useRef(onInteractStart);

    onOrientationRef.current = onOrientationChange;
    onInteractRef.current = onInteractStart;

    const physicsRef = useRef({
      rx: 2,
      vx: 0,
      tx: 2,
      ry: -5,
      vy: 0,
      ty: -5,
      rz: -1.1,
      vz: 0,
      tz: -1.1,
      lift: 0,
      vLift: 0,
      tLift: 0,
      baseRotY: 0,
      isDragging: false,
      isHovering: false,
      hoverX: 0,
      hoverY: 0,
      dragStartX: 0,
      dragStartY: 0,
      dragStartRx: 0,
      dragStartRy: 0,
      grabNormY: 0,
      movedDist: 0,
      pointerId: null as number | null,
      history: [] as Array<{ t: number; ry: number; rx: number }>,
      flipLiftTimer: 0,
      lastReportedDeg: -1,
      lastReportedBack: false,
    });

    const playFlipSound = (intensity = 0.5) => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        if (!audioCtxRef.current) audioCtxRef.current = new AudioCtx();
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') void ctx.resume();

        const now = ctx.currentTime;
        const dur = 0.08;
        const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < data.length; i++) {
          const t = i / data.length;
          data[i] = (Math.random() * 2 - 1) * Math.sin(t * Math.PI) * Math.pow(1 - t, 1.8);
        }

        const src = ctx.createBufferSource();
        src.buffer = buf;

        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1600, now);
        filter.frequency.exponentialRampToValueAtTime(720, now + dur);
        filter.Q.value = 1.5;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.05 * Math.min(1.2, intensity), now);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + dur);

        src.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        src.start(now);
      } catch {
        // Ignore audio errors when blocked by autoplay policy
      }
    };

    const triggerFlip = (direction: 1 | -1 = 1) => {
      const s = physicsRef.current;
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      s.baseRotY += 180 * direction;
      playFlipSound(0.75);
      if (!prefersReducedMotion) {
        s.vy += 130 * direction;
        s.vx += 45;
        s.vz += 16 * direction;
        s.flipLiftTimer = 0.24;
      }
    };

    const replayDevelop = () => {
      const s = physicsRef.current;
      if (isBackFacing(s.baseRotY)) {
        triggerFlip(1);
      }
      const win = photoWindowRef.current;
      if (!win) return;
      win.classList.remove('is-developing');
      void win.offsetWidth;
      win.classList.add('is-developing');
    };

    useImperativeHandle(ref, () => ({
      flip: triggerFlip,
      ensureFront: () => {
        if (isBackFacing(physicsRef.current.baseRotY)) {
          triggerFlip(1);
        }
      },
      replayDevelop,
    }));

    useEffect(() => {
      if (developKey > 0) {
        replayDevelop();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [developKey]);

    useEffect(() => {
      const stage = stageRef.current;
      const card = cardRef.current;
      const deskShadow = deskShadowRef.current;
      const contactShadow = contactShadowRef.current;
      if (!stage || !card || !deskShadow || !contactShadow) return;

      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const state = physicsRef.current;

      const updateVisuals = () => {
        const { rx, ry, rz, lift } = state;
        const radY = (ry * Math.PI) / 180;
        const radX = (rx * Math.PI) / 180;
        const cosY = Math.cos(radY);
        const sinY = Math.sin(radY);
        const cosX = Math.cos(radX);
        const sinX = Math.sin(radX);

        const scale = 1 + lift * 0.0005;
        card.style.transform =
          `translate3d(0px, ${(-lift * 0.16).toFixed(2)}px, ${lift.toFixed(2)}px) ` +
          `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) rotateZ(${rz.toFixed(2)}deg) scale(${scale.toFixed(4)})`;

        const absCosY = Math.abs(cosY);
        const shadowScaleX = Math.max(0.05, absCosY * (1 + lift * 0.0012));
        const shadowScaleY = 1 + lift * 0.0012 + Math.abs(sinX) * 0.04;
        const shadowOffsetX = sinY * (18 + lift * 0.24);
        const shadowOffsetY = 18 + lift * 0.46 - sinX * 16;
        const shadowBlur = 19 + lift * 0.36;
        const shadowOpacity = Math.max(0.16, 0.72 - lift * 0.0042) * (0.28 + 0.72 * absCosY);

        deskShadow.style.transform =
          `translate3d(${shadowOffsetX.toFixed(1)}px, ${shadowOffsetY.toFixed(1)}px, 0) ` +
          `rotateZ(${(rz * 0.6).toFixed(2)}deg) scale(${shadowScaleX.toFixed(3)}, ${shadowScaleY.toFixed(3)})`;
        deskShadow.style.filter = `blur(${shadowBlur.toFixed(1)}px)`;
        deskShadow.style.opacity = shadowOpacity.toFixed(3);

        const contactOp = Math.max(0, 0.54 - lift * 0.011) * absCosY;
        contactShadow.style.transform =
          `translate3d(${(sinY * 5.5).toFixed(1)}px, ${(6 - sinX * 4.5).toFixed(1)}px, 0) ` +
          `rotateZ(${rz.toFixed(2)}deg) scale(${Math.max(0.04, absCosY).toFixed(3)}, 1)`;
        contactShadow.style.opacity = contactOp.toFixed(3);

        const ndotv = Math.max(0.03, Math.abs(cosY * cosX));
        const fresnel = 0.04 + 0.96 * Math.pow(1 - ndotv, 3.2);
        const tiltMag = Math.min(1, Math.hypot(sinY, sinX));

        card.style.setProperty('--env-x', `${(-sinY * 95).toFixed(1)}px`);
        card.style.setProperty('--env-y', `${(sinX * 88).toFixed(1)}px`);
        card.style.setProperty('--env-rot', `${(-6 + sinY * 10).toFixed(1)}deg`);
        card.style.setProperty('--front-env-op', (0.16 + fresnel * 0.52 + tiltMag * 0.16).toFixed(3));
        card.style.setProperty('--glare-x', `${(50 - sinY * 155).toFixed(1)}%`);
        card.style.setProperty('--glare-y', `${(48 + sinX * 130).toFixed(1)}%`);
        card.style.setProperty('--gloss-angle', `${(124 + sinY * 28 - sinX * 16).toFixed(1)}deg`);
        card.style.setProperty('--fresnel-front', (fresnel * 0.42).toFixed(3));
        card.style.setProperty('--front-sheen-op', (0.34 + tiltMag * 0.46 + fresnel * 0.25).toFixed(3));
        card.style.setProperty(
          '--front-shade',
          Math.max(0, (1 - Math.max(0, cosY)) * 0.18 + Math.max(0, -sinX) * 0.06).toFixed(3),
        );
        card.style.setProperty('--dir-shade', (0.04 + tiltMag * 0.15).toFixed(3));
        card.style.setProperty('--shade-angle', `${(116 + sinY * 65 - sinX * 28).toFixed(1)}deg`);
        card.style.setProperty('--scratch-op', (0.06 + tiltMag * 0.22 + fresnel * 0.24).toFixed(3));
        card.style.setProperty('--ridge-op', (0.45 + Math.abs(sinX) * 0.55).toFixed(3));

        card.style.setProperty('--back-env-x', `${(sinY * 102).toFixed(1)}px`);
        card.style.setProperty('--back-env-y', `${(sinX * 92).toFixed(1)}px`);
        card.style.setProperty('--back-env-rot', `${(5 - sinY * 12).toFixed(1)}deg`);
        card.style.setProperty('--back-mirror-op', (0.24 + fresnel * 0.72 + tiltMag * 0.16).toFixed(3));
        card.style.setProperty('--back-glare-x', `${(50 + sinY * 150).toFixed(1)}%`);
        card.style.setProperty('--back-glare-y', `${(46 + sinX * 125).toFixed(1)}%`);
        card.style.setProperty('--back-gloss-angle', `${(130 - sinY * 28).toFixed(1)}deg`);
        card.style.setProperty('--fresnel-back', (0.04 + fresnel * 0.68).toFixed(3));
        card.style.setProperty('--back-gloss-op', (0.46 + fresnel * 0.54).toFixed(3));
        card.style.setProperty('--back-scratch-op', (0.14 + tiltMag * 0.26 + fresnel * 0.22).toFixed(3));
        card.style.setProperty('--back-shade', Math.max(0, (1 - Math.max(0, -cosY)) * 0.20).toFixed(3));
        card.style.setProperty('--back-dir-shade', (0.06 + tiltMag * 0.16).toFixed(3));
        card.style.setProperty('--back-shade-angle', `${(122 - sinY * 60).toFixed(1)}deg`);

        const back = isBackFacing(ry);
        const deg = Math.round(normalizeAngle(ry));
        if (deg !== state.lastReportedDeg || back !== state.lastReportedBack) {
          state.lastReportedDeg = deg;
          state.lastReportedBack = back;
          onOrientationRef.current?.({ isBack: back, angleDeg: deg });
        }
      };

      let lastTime = performance.now();
      let rafId = 0;

      const tick = (now: number) => {
        const dt = Math.min(0.032, (now - lastTime) / 1000);
        lastTime = now;

        if (!state.isDragging) {
          state.tx = state.isHovering ? state.hoverY * -15 : 2;
          state.ty = state.baseRotY + (state.isHovering ? state.hoverX * 18 : -5);
          state.tz = state.isHovering ? state.hoverX * 2.2 : -1.1;

          if (state.flipLiftTimer > 0) {
            state.flipLiftTimer -= dt;
            state.tLift = 58;
          } else {
            state.tLift = state.isHovering ? 14 : 0;
          }

          if (prefersReducedMotion) {
            state.rx += (state.tx - state.rx) * 0.25;
            state.ry += (state.ty - state.ry) * 0.25;
            state.rz += (state.tz - state.rz) * 0.25;
            state.lift += (state.tLift - state.lift) * 0.25;
          } else {
            const kY = 148,
              dY = 19.8;
            const kX = 190,
              dX = 25.5;
            const kZ = 180,
              dZ = 25.0;
            const kL = 220,
              dL = 28.0;

            state.vy += ((state.ty - state.ry) * kY - state.vy * dY) * dt;
            state.ry += state.vy * dt;

            state.vx += ((state.tx - state.rx) * kX - state.vx * dX) * dt;
            state.rx += state.vx * dt;

            state.vz += ((state.tz - state.rz) * kZ - state.vz * dZ) * dt;
            state.rz += state.vz * dt;

            state.vLift += ((state.tLift - state.lift) * kL - state.vLift * dL) * dt;
            state.lift += state.vLift * dt;
          }
        } else {
          state.vLift += ((40 - state.lift) * 260 - state.vLift * 30) * dt;
          state.lift += state.vLift * dt;
        }

        updateVisuals();
        rafId = requestAnimationFrame(tick);
      };

      const onPointerDown = (e: PointerEvent) => {
        onInteractRef.current?.();
        state.isDragging = true;
        state.pointerId = e.pointerId;
        stage.setPointerCapture(e.pointerId);
        stage.classList.add('is-dragging');

        state.vx = 0;
        state.vy = 0;
        state.vz = 0;
        state.flipLiftTimer = 0;

        state.dragStartX = e.clientX;
        state.dragStartY = e.clientY;
        state.dragStartRx = state.rx;
        state.dragStartRy = state.ry;
        state.movedDist = 0;

        const rect = card.getBoundingClientRect();
        state.grabNormY = Math.max(
          -1,
          Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1),
        );
        state.history = [{ t: performance.now(), ry: state.ry, rx: state.rx }];
      };

      const onPointerMove = (e: PointerEvent) => {
        const rect = stage.getBoundingClientRect();
        if (!state.isDragging) {
          if (e.pointerType === 'mouse') {
            state.isHovering = true;
            state.hoverX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            state.hoverY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
          }
          return;
        }
        if (e.pointerId !== state.pointerId) return;

        const dx = e.clientX - state.dragStartX;
        const dy = e.clientY - state.dragStartY;
        state.movedDist = Math.max(state.movedDist, Math.hypot(dx, dy));

        state.ry = state.dragStartRy + dx * 0.85;
        state.rx = rubberband(state.dragStartRx - dy * 0.4, 36);
        state.rz = Math.max(-11, Math.min(11, -dx * 0.04 * state.grabNormY));

        const now = performance.now();
        state.history.push({ t: now, ry: state.ry, rx: state.rx });
        while (state.history.length > 1 && now - state.history[0].t > 90) {
          state.history.shift();
        }
      };

      const endDrag = (e: PointerEvent) => {
        if (!state.isDragging || e.pointerId !== state.pointerId) return;
        state.isDragging = false;
        stage.classList.remove('is-dragging');
        if (stage.hasPointerCapture(e.pointerId)) {
          stage.releasePointerCapture(e.pointerId);
        }
        state.pointerId = null;

        if (state.movedDist < 7) {
          triggerFlip(1);
          return;
        }

        let velY = 0;
        let velX = 0;
        if (state.history.length >= 2) {
          const first = state.history[0];
          const last = state.history[state.history.length - 1];
          const span = Math.max(0.012, (last.t - first.t) / 1000);
          velY = (last.ry - first.ry) / span;
          velX = (last.rx - first.rx) / span;
        }

        velY = Math.max(-1700, Math.min(1700, velY));
        velX = Math.max(-650, Math.min(650, velX));

        const prevSnap = state.baseRotY;
        const projectedY = state.ry + project(velY, 0.992);
        state.baseRotY = Math.round(projectedY / 180) * 180;
        if (state.baseRotY !== prevSnap) {
          playFlipSound(Math.min(1.1, Math.abs(velY) / 500 + 0.4));
        }

        state.vy = velY;
        state.vx = velX * 0.6;
        if (Math.abs(velY) > 220) state.flipLiftTimer = 0.18;
      };

      const onPointerLeave = () => {
        state.isHovering = false;
      };

      stage.addEventListener('pointerdown', onPointerDown);
      stage.addEventListener('pointermove', onPointerMove);
      stage.addEventListener('pointerup', endDrag);
      stage.addEventListener('pointercancel', endDrag);
      stage.addEventListener('pointerleave', onPointerLeave);

      rafId = requestAnimationFrame(tick);

      return () => {
        cancelAnimationFrame(rafId);
        stage.removeEventListener('pointerdown', onPointerDown);
        stage.removeEventListener('pointermove', onPointerMove);
        stage.removeEventListener('pointerup', endDrag);
        stage.removeEventListener('pointercancel', endDrag);
        stage.removeEventListener('pointerleave', onPointerLeave);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
      <div
        ref={stageRef}
        className="instax-stage"
        aria-label="Instax Mini 3D 拍立得相纸交互区"
      >
        <div ref={deskShadowRef} className="instax-desk-shadow" />
        <div ref={contactShadowRef} className="instax-contact-shadow" />

        <div
          ref={cardRef}
          className="instax-card"
          role="button"
          tabIndex={0}
          aria-label="拍立得相纸，点击或拖动可3D翻转"
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
              e.preventDefault();
              triggerFlip(1);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              triggerFlip(-1);
            }
          }}
        >
          <div className="instax-edge-slice instax-edge-1" />
          <div className="instax-edge-slice instax-edge-2" />
          <div className="instax-edge-slice instax-edge-3" />
          <div className="instax-edge-slice instax-edge-4" />

          {/* FRONT */}
          <div className="instax-face instax-face-front">
            <div className="instax-front-micro-grain" />
            <div className="instax-front-pouch-ridge" />

            <div ref={photoWindowRef} className="instax-photo-window">
              <img className="instax-photo-img" src={photoUrl} alt="扫描生成的拍立得相片" />
              <div className="instax-develop-veil" />
              <div className="instax-photo-film-fx" />
              <div className="instax-photo-grain" />
            </div>

            <div className="instax-chin-area">
              <span className="instax-chin-note">{caption}</span>
            </div>

            <div className="instax-front-env-reflect" />
            <div className="instax-front-fresnel" />
            <div className="instax-front-shading" />
            <div className="instax-micro-scratches" />
          </div>

          {/* BACK */}
          <div className="instax-face instax-face-back">
            <div className="instax-back-top-tape">
              <div className="instax-back-top-print" />
            </div>

            <div className="instax-back-emulsion-body">
              <div className="instax-back-mirror-env" />
              <div className="instax-back-fresnel-gloss" />
              <div className="instax-back-scratches" />
            </div>

            <div className="instax-back-bottom-tape">
              <div className="instax-back-bottom-print" />
            </div>

            <div className="instax-back-shading" />
          </div>
        </div>
      </div>
    );
  },
);
