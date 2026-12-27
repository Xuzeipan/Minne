import { useCallback, useEffect, useRef, useState } from 'react';

export type CameraStatus = 'idle' | 'requesting' | 'ready' | 'error';
export type FacingMode = 'environment' | 'user';

export function useCameraStream(active: boolean) {
  const [status, setStatus] = useState<CameraStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<FacingMode>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [resolution, setResolution] = useState<{ width: number; height: number }>({
    width: 1080,
    height: 1920,
  });

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const startStream = useCallback(
    async (mode: FacingMode) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('error');
        setErrorMessage('当前浏览器不支持调用摄像头，请通过 HTTPS 在 Safari 或 Chrome 中打开。');
        return;
      }

      stopStream();
      setStatus('requesting');
      setErrorMessage(null);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });

        streamRef.current = stream;

        const track = stream.getVideoTracks()[0];
        if (track) {
          try {
            const caps = track.getCapabilities?.() as Record<string, unknown> | undefined;
            setTorchSupported(Boolean(caps && caps.torch));

            const advanced: Record<string, unknown> = {};
            if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
              advanced.focusMode = 'continuous';
            }
            if (
              caps &&
              Array.isArray(caps.exposureMode) &&
              caps.exposureMode.includes('continuous')
            ) {
              advanced.exposureMode = 'continuous';
            }
            if (
              caps &&
              Array.isArray(caps.whiteBalanceMode) &&
              caps.whiteBalanceMode.includes('continuous')
            ) {
              advanced.whiteBalanceMode = 'continuous';
            }
            if (Object.keys(advanced).length > 0) {
              await track.applyConstraints({
                advanced: [advanced as MediaTrackConstraintSet],
              });
            }
          } catch {
            // Ignore unsupported mobile constraints
          }

          const settings = track.getSettings();
          if (settings?.width && settings?.height) {
            setResolution({ width: settings.width, height: settings.height });
          }
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        setStatus('ready');
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setErrorMessage('摄像头权限被拒绝，请在手机浏览器设置中允许访问摄像头后重试。');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setErrorMessage('未检测到可用摄像头，你也可以直接从相册选择拍立得照片进行扫描。');
        } else {
          setErrorMessage('无法启动后置摄像头，请确认通过 HTTPS 访问并重试。');
        }
        setStatus('error');
      }
    },
    [stopStream],
  );

  useEffect(() => {
    if (!active) {
      stopStream();
      setStatus('idle');
      return;
    }
    void startStream(facingMode);
    return () => {
      stopStream();
    };
  }, [active, facingMode, startStream, stopStream]);

  const toggleFacingMode = useCallback(() => {
    setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
  }, []);

  const toggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Ignore if torch fails on this device
    }
  }, [torchOn, torchSupported]);

  const retry = useCallback(() => {
    void startStream(facingMode);
  }, [facingMode, startStream]);

  return {
    videoRef,
    status,
    errorMessage,
    facingMode,
    torchSupported,
    torchOn,
    resolution,
    toggleFacingMode,
    toggleTorch,
    retry,
  };
}
