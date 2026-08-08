import { useEffect, useRef, useState } from "react";
import { Window } from "@tauri-apps/api/window";

export function TitleBar() {
  const [maximized, setMaximized] = useState(false);
  const winRef = useRef<Window | null>(null);

  useEffect(() => {
    const w = new Window("main");
    winRef.current = w;

    w.isMaximized().then(setMaximized);
    const unlisten = w.onResized(() => {
      w.isMaximized().then(setMaximized);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  return (
    <div data-tauri-drag-region className="tb">
      <div className="tb-ctrls">
        <button className="tb-btn" title="最小化" onClick={() => winRef.current?.minimize()}>
          <svg width="12" height="12" viewBox="0 0 12 12">
            <rect x="1" y="5.5" width="10" height="1" fill="currentColor" />
          </svg>
        </button>
        <button className="tb-btn" title={maximized ? "还原" : "最大化"} onClick={() => winRef.current?.toggleMaximize()}>
          <svg width="12" height="12" viewBox="0 0 12 12">
            {maximized ? (
              <>
                <rect x="2.5" y="0.5" width="8" height="8" rx="1" fill="none" stroke="currentColor" strokeWidth="1" />
                <rect x="0.5" y="2.5" width="8" height="8" rx="1" fill="transparent" stroke="currentColor" strokeWidth="1" />
              </>
            ) : (
              <rect x="1.5" y="1.5" width="9" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1" />
            )}
          </svg>
        </button>
        <button className="tb-btn tb-close" title="关闭" onClick={() => winRef.current?.close()}>
          <svg width="12" height="12" viewBox="0 0 12 12">
            <path d="M1 1L11 11M11 1L1 11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
