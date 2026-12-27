import type CV from '@techstark/opencv-js';

export type OpenCVInstance = typeof CV;

declare global {
  interface Window {
    cv?: OpenCVInstance | Promise<OpenCVInstance>;
  }
}

let cvPromise: Promise<OpenCVInstance> | null = null;
let resolvedCv: OpenCVInstance | null = null;

export function getOpenCVSync(): OpenCVInstance | null {
  return resolvedCv;
}

/**
 * Lazily loads /opencv.js (WASM) once and resolves when the runtime is initialized.
 */
export function loadOpenCV(): Promise<OpenCVInstance> {
  if (resolvedCv) return Promise.resolve(resolvedCv);
  if (cvPromise) return cvPromise;

  cvPromise = new Promise<OpenCVInstance>((resolve, reject) => {
    const finalize = (candidate: OpenCVInstance | Promise<OpenCVInstance> | undefined) => {
      if (!candidate) {
        reject(new Error('OpenCV global not found after script load'));
        return;
      }

      if (typeof (candidate as Promise<OpenCVInstance>).then === 'function') {
        (candidate as Promise<OpenCVInstance>)
          .then((instance) => {
            resolvedCv = instance;
            resolve(instance);
          })
          .catch(reject);
        return;
      }

      const inst = candidate as OpenCVInstance & {
        onRuntimeInitialized?: () => void;
        Mat?: unknown;
      };

      if (inst.Mat) {
        resolvedCv = inst;
        resolve(inst);
      } else {
        inst.onRuntimeInitialized = () => {
          resolvedCv = inst;
          resolve(inst);
        };
      }
    };

    if (window.cv) {
      finalize(window.cv);
      return;
    }

    const existing = document.querySelector<HTMLScriptElement>('script[data-opencv="true"]');
    if (existing) {
      existing.addEventListener('load', () => finalize(window.cv), { once: true });
      existing.addEventListener('error', () => reject(new Error('Failed to load opencv.js')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = '/opencv.js';
    script.async = true;
    script.dataset.opencv = 'true';
    script.onload = () => finalize(window.cv);
    script.onerror = () => reject(new Error('Failed to load /opencv.js'));
    document.head.appendChild(script);
  });

  return cvPromise;
}
