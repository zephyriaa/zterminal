"use client";

import { useEffect, useState, type MouseEvent } from "react";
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

export function DesktopTitlebar() {
  const [active, setActive] = useState(false);
  const [maximized, setMaximized] = useState(false);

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

  const handleDragMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.detail === 2) {
      void toggleMaximizeDesktopWindow().then(() => isDesktopWindowMaximized().then(setMaximized).catch(() => {})).catch(() => {});
      return;
    }
    if (event.detail === 1) {
      void startDesktopWindowDragging().catch(() => {});
    }
  };

  const handleToggleMaximize = () => {
    void toggleMaximizeDesktopWindow()
      .then(() => isDesktopWindowMaximized().then(setMaximized).catch(() => {}))
      .catch(() => {});
  };

  return (
    <>
      <div
        className="fixed inset-x-0 top-0 z-[9500] flex h-[28px] select-none items-center justify-between border-b border-white/[0.07] bg-[#090a0e] pl-2.5 text-[#cfc9dc]"
        role="banner"
        aria-label="Window title bar"
      >
        <div
          data-tauri-drag-region
          onMouseDown={handleDragMouseDown}
          className="flex h-full min-w-0 flex-1 cursor-default items-center gap-2 pr-2"
        >
          <img
            src="/brand/app-icon.svg"
            alt=""
            width={14}
            height={14}
            draggable={false}
            className="h-3.5 w-3.5 shrink-0 rounded-[3px]"
          />
          <span className="truncate text-[11px] font-medium leading-none tracking-[0.02em] text-[#cfc9dc]">
            ZTerminal - Linux
          </span>
        </div>

        <div
          className="flex h-full shrink-0 items-center"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => void minimizeDesktopWindow().catch(() => {})}
            className="grid h-[28px] w-[36px] place-items-center text-[#9d97ac] transition-colors hover:bg-white/[0.08] hover:text-white"
            aria-label="Minimize window"
            title="Minimize"
          >
            <Minus className="h-[13px] w-[13px]" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={handleToggleMaximize}
            className="grid h-[28px] w-[36px] place-items-center text-[#9d97ac] transition-colors hover:bg-white/[0.08] hover:text-white"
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
            className="grid h-[28px] w-[36px] place-items-center text-[#9d97ac] transition-colors hover:bg-[#e5484d] hover:text-white"
            aria-label="Close window"
            title="Close"
          >
            <X className="h-[13px] w-[13px]" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {!maximized &&
        RESIZE_HANDLES.map(({ direction, className }) => (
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
