"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { PublicScroll } from "./public-scroll";

/** Progressive enhancement: one observer, no scroll loop, no hidden SSR content. */
export function PublicMotion() {
  const marker = useRef<HTMLSpanElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    const scope = marker.current?.closest<HTMLElement>(".publicScope");
    if (!scope || !("IntersectionObserver" in window)) return;
    let pressed: HTMLElement | null = null;
    const release = () => { pressed?.removeAttribute("data-pressed"); pressed = null; };
    const press = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;
      release();
      const control = (event.target as Element).closest<HTMLElement>("a, button");
      if (!control || control.closest("header") || !scope.contains(control)) return;
      pressed = control;
      control.dataset.pressed = "true";
    };
    scope.addEventListener("pointerdown", press);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    return () => {
      release();
      scope.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
    };
  }, []);

  useEffect(() => {
    const scope = marker.current?.closest<HTMLElement>(".publicScope");
    if (!scope) return;
    // Keep all sections immediately readable without scroll-linked opacity hiding.
    scope.querySelectorAll<HTMLElement>("[data-public-reveal]").forEach((target) => {
      delete target.dataset.revealState;
    });
  }, [pathname]);

  return <><span ref={marker} hidden aria-hidden="true" /><PublicScroll /></>;
}
