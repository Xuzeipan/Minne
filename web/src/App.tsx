import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import type { DeskTheme, ScannerStep } from './types/scanner';
import { ScannerWorkspace } from './components/ScannerWorkspace';

export function App() {
  const [step, setStep] = useState<ScannerStep>('camera');
  const [desk, setDesk] = useState<DeskTheme>('light');
  const [orientation, setOrientation] = useState<{ isBack: boolean; angleDeg: number } | null>(
    null,
  );

  useEffect(() => {
    document.body.dataset.desk = desk;
  }, [desk]);

  const isCamera = step === 'camera';

  return (
    <div className={`app-shell ${isCamera ? 'is-camera-mode' : ''}`}>
      {!isCamera && (
        <header className="topbar">
          <div className="brand-group">
            <span className="brand-title" lang="en">
              Minne
            </span>
            <span className="brand-spec">instax mini</span>
          </div>

          <div className="topbar-right">
            {orientation && step === 'result' && (
              <span className="angle-badge">
                {orientation.isBack ? '背面' : '正面'} · {orientation.angleDeg}°
              </span>
            )}
            <button
              type="button"
              className="theme-btn"
              onClick={() => setDesk((d) => (d === 'light' ? 'dark' : 'light'))}
              aria-label="切换明暗桌面背景"
            >
              {desk === 'light' ? <Moon size={14} /> : <Sun size={14} />}
              <span>{desk === 'light' ? '暗房' : '日光'}</span>
            </button>
          </div>
        </header>
      )}

      <main className="workspace-main">
        <ScannerWorkspace
          step={step}
          onStepChange={setStep}
          onOrientationChange={setOrientation}
        />
      </main>
    </div>
  );
}

export default App;
