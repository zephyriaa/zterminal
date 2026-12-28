"use client";

import { useEffect, useState, useSyncExternalStore, type MouseEvent } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import {
  closeDesktopWindow,
  isDesktopWindowMaximized,
  isTauriRuntime,
  minimizeDesktopWindow,
  startDesktopWindowDragging,
  startDesktopWindowResize,
  toggleMaximizeDesktopWindow,
  type DesktopResizeDirection,
} from "@/lib/desktop/runtime";

const RESIZE_HANDLES: Array<{ direction: DesktopResizeDirection; className: string }> = [
  { direction: "North", className: "top-0 left-[5px] right-[112px] h-[5px] cursor-n-resize" },
  { direction: "South", className: "bottom-0 left-[5px] right-[5px] h-[5px] cursor-s-resize" },
  { direction: "West", className: "left-0 top-[5px] bottom-[5px] w-[5px] cursor-w-resize" },
  { direction: "East", className: "right-0 top-[28px] bottom-[5px] w-[5px] cursor-e-resize" },
  { direction: "NorthWest", className: "top-0 left-0 h-[7px] w-[7px] cursor-nw-resize" },
  { direction: "NorthEast", className: "top-0 right-0 h-[7px] w-[7px] cursor-ne-resize" },
  { direction: "SouthWest", className: "bottom-0 left-0 h-[7px] w-[7px] cursor-sw-resize" },
  { direction: "SouthEast", className: "bottom-0 right-0 h-[7px] w-[7px] cursor-se-resize" },
];

const NO_DRAG_SELECTOR =
  "button, a, input, select, textarea, summary, label, [role='button'], [role='menuitem'], [role='option'], [role='dialog'], .zt-instrument-picker, .zt-account-panel, .ws-add-panel, [data-no-drag]";

let integratedCount = 0;
const integratedListeners = new Set<() => void>();

function notifyIntegratedListeners() {
  for (const listener of integratedListeners) listener();
}

function subscribeIntegratedHeader(listener: () => void) {
  integratedListeners.add(listener);
  return () => {
    integratedListeners.delete(listener);
  };
}

function getIntegratedSnapshot() {
  return integratedCount > 0;
}

export function useDesktopIntegratedHeader(): boolean {
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    integratedCount += 1;
    document.documentElement.dataset.desktopIntegratedHeader = "true";
    notifyIntegratedListeners();
    setActive(true);
    return () => {
      integratedCount = Math.max(0, integratedCount - 1);
      if (integratedCount === 0) {
        delete document.documentElement.dataset.desktopIntegratedHeader;
      }
      notifyIntegratedListeners();
    };
  }, []);

  return active;
}

export function handleDesktopHeaderMouseDown(event: MouseEvent<HTMLElement>) {
  if (!isTauriRuntime() || event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest(NO_DRAG_SELECTOR)) return;
  if (event.detail === 2) {
    void toggleMaximizeDesktopWindow().catch(() => {});
    return;
  }
  if (event.detail === 1) {
    void startDesktopWindowDragging().catch(() => {});
  }
}

export function DesktopWindowControls({ className = "" }: { className?: string }) {
  const [active, setActive] = useState(false);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    setActive(true);

    let disposed = false;
    const syncMaximized = () => {
      void isDesktopWindowMaximized()
        .then((next) => {
          if (!disposed) setMaximized(next);
        })
        .catch(() => {});
    };
    syncMaximized();
    window.addEventListener("resize", syncMaximized);

    return () => {
      disposed = true;
      window.removeEventListener("resize", syncMaximized);
    };
  }, []);

  if (!active) return null;

  const handleToggleMaximize = () => {
    void toggleMaximizeDesktopWindow()
      .then(() => isDesktopWindowMaximized().then(setMaximized).catch(() => {}))
      .catch(() => {});
  };

  return (
    <div
      className={`flex h-full shrink-0 items-center ${className}`.trim()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => void minimizeDesktopWindow().catch(() => {})}
        className="grid h-full w-[36px] place-items-center text-[#9d97ac] transition-colors hover:bg-white/[0.08] hover:text-white"
        aria-label="Minimize window"
        title="Minimize"
      >
        <Minus className="h-[13px] w-[13px]" strokeWidth={1.75} />
      </button>
      <button
        type="button"
        onClick={handleToggleMaximize}
        className="grid h-full w-[36px] place-items-center text-[#9d97ac] transition-colors hover:bg-white/[0.08] hover:text-white"
        aria-label={maximized ? "Restore window" : "Maximize window"}
        title={maximized ? "Restore" : "Maximize"}
      >
        {maximized ? (
          <Copy className="h-[11px] w-[11px]" strokeWidth={1.75} />
        ) : (
          <Square className="h-[11px] w-[11px]" strokeWidth={1.75} />
        )}
      </button>
      <button
        type="button"
        onClick={() => void closeDesktopWindow().catch(() => {})}
        className="grid h-full w-[36px] place-items-center text-[#9d97ac] transition-colors hover:bg-[#e5484d] hover:text-white"
        aria-label="Close window"
        title="Close"
      >
        <X className="h-[13px] w-[13px]" strokeWidth={1.75} />
      </button>
    </div>
  );
}

export function DesktopTitlebar() {
  const [active, setActive] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const integrated = useSyncExternalStore(
    subscribeIntegratedHeader,
    getIntegratedSnapshot,
    () => false,
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    setActive(true);
    document.documentElement.dataset.desktopChrome = "true";

    let disposed = false;
    const syncMaximized = () => {
      void isDesktopWindowMaximized()
        .then((next) => {
          if (!disposed) setMaximized(next);
        })
        .catch(() => {});
    };
    syncMaximized();
    window.addEventListener("resize", syncMaximized);

    return () => {
      disposed = true;
      window.removeEventListener("resize", syncMaximized);
      delete document.documentElement.dataset.desktopChrome;
    };
  }, []);

  if (!active) return null;

  const resizeHandles = RESIZE_HANDLES.map(({ direction, className }) => {
    if (!integrated) return { direction, className };
    if (direction === "North") {
      return { direction, className: "top-0 left-[5px] right-[112px] h-[4px] cursor-n-resize" };
    }
    if (direction === "East") {
      return { direction, className: "right-0 top-[38px] bottom-[5px] w-[5px] cursor-e-resize" };
    }
    return { direction, className };
  });

  return (
    <>
      {!integrated && (
        <div
          className="fixed inset-x-0 top-0 z-[9500] flex h-[28px] select-none items-center justify-between border-b border-[#344b5f]/65 bg-[#10171d] pl-2.5 text-[#c4d2de]"
          role="banner"
          aria-label="Window title bar"
        >
          <div
            data-tauri-drag-region
            onMouseDown={handleDesktopHeaderMouseDown}
            className="flex h-full min-w-0 flex-1 cursor-default items-center gap-2 pr-2"
          >
            <img
              src="/brand/brandmark.svg"
              alt=""
              width={16}
              height={14}
              draggable={false}
              className="h-3.5 w-4 shrink-0 object-contain"
            />
            <span className="truncate text-[11px] font-medium leading-none tracking-[0.02em] text-[#c4d2de]">
              ZTerminal - Linux
            </span>
          </div>

          <DesktopWindowControls />
        </div>
      )}

      {!maximized &&
        resizeHandles.map(({ direction, className }) => (
          <div
            key={direction}
            aria-hidden="true"
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              void startDesktopWindowResize(direction).catch(() => {});
            }}
            className={`fixed z-[9600] ${className}`}
          />
        ))}
    </>
  );
}
