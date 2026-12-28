"use client";

import { useEffect, useRef } from "react";

/** Lighting reacts subtly to pointer/scroll; content remains immediately readable in normal flow. */
export function HeroAtmosphere() {
  const marker = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const scene = marker.current?.closest<HTMLElement>("[data-hero-scene]");
    if (!scene) return;
    if (!location.hash && window.scrollY < 10) scene.dataset.heroEntry = "true";

    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    const pointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    let frame = 0;
    let visible = true;
    let lightX = 50;
    let lightY = 24;

    const paint = () => {
      frame = 0;
      if (!visible || !motion.matches || document.hidden) return;
      const bounds = scene.getBoundingClientRect();
      const travel = Math.min(1, Math.max(0, -bounds.top / Math.max(1, window.innerHeight)));
      scene.style.setProperty("--scene-travel", travel.toFixed(4));
      scene.style.setProperty("--light-x", `${lightX.toFixed(2)}%`);
      scene.style.setProperty("--light-y", `${lightY.toFixed(2)}%`);
    };

    const schedule = () => {
      if (!frame && visible && motion.matches) frame = requestAnimationFrame(paint);
    };

    const move = (event: PointerEvent) => {
      if (!pointer.matches || !motion.matches) return;
      const bounds = scene.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;
      lightX = 42 + ((event.clientX - bounds.left) / bounds.width) * 16;
      lightY = 16 + Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)) * 18;
      schedule();
    };

    const reset = () => {
      lightX = 50;
      lightY = 24;
      schedule();
    };

    const configure = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (!motion.matches) {
        scene.style.setProperty("--scene-travel", "0");
        scene.style.setProperty("--light-x", "50%");
        scene.style.setProperty("--light-y", "24%");
        return;
      }
      scene.style.removeProperty("--scene-travel");
      scene.style.removeProperty("--light-x");
      scene.style.removeProperty("--light-y");
      schedule();
    };

    const observer =
      "IntersectionObserver" in window
        ? new IntersectionObserver((entries) => {
            visible = entries[0]?.isIntersecting ?? true;
            if (visible) schedule();
          })
        : undefined;

    observer?.observe(scene);
    scene.addEventListener("pointermove", move, { passive: true });
    scene.addEventListener("pointerleave", reset);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    document.addEventListener("visibilitychange", schedule);
    motion.addEventListener("change", configure);
    configure();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      scene.removeEventListener("pointermove", move);
      scene.removeEventListener("pointerleave", reset);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("visibilitychange", schedule);
      motion.removeEventListener("change", configure);
      scene.style.removeProperty("--scene-travel");
      scene.style.removeProperty("--light-x");
      scene.style.removeProperty("--light-y");
      delete scene.dataset.heroEntry;
    };
  }, []);

  return <span ref={marker} hidden />;
}
