"use client";

import { useEffect, useRef } from "react";

const BEAT_COUNT = 5;
const BEAT_DURATION_MS = 3600;

/**
 * Coordinates scroll-driven chapter tracking, direct button jumps, and optional
 * auto-playing workflow film transport. Zero per-frame React state updates; all
 * chapters and captures remain readable without JavaScript or motion.
 */
export function WorkflowMotion() {
  const marker = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = marker.current?.closest<HTMLElement>("[data-workflow]");
    if (!root || !("IntersectionObserver" in window)) return;

    const chapters = Array.from(root.querySelectorAll<HTMLElement>("[data-workflow-step]"));
    const indicators = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-workflow-indicator]"));
    const playBtn = root.querySelector<HTMLButtonElement>("[data-workflow-play]");
    const playLabel = root.querySelector<HTMLElement>("[data-workflow-play-label]");
    const desktop = window.matchMedia(
      "(min-width: 1024px) and (min-height: 720px) and (prefers-reduced-motion: no-preference)",
    );

    let observer: IntersectionObserver | undefined;
    let playTimer: number | undefined;
    let isPlaying = false;
    let ignoreScrollUntil = 0;

    const setStep = (index: number) => {
      const clamped = Math.max(0, Math.min(BEAT_COUNT - 1, index));
      root.dataset.activeStep = String(clamped);
      root.style.setProperty("--workflow-progress", String(clamped / Math.max(1, BEAT_COUNT - 1)));
      indicators.forEach((btn, idx) => {
        btn.setAttribute("aria-pressed", idx === clamped ? "true" : "false");
      });
    };

    const syncPlayUI = () => {
      root.dataset.playing = isPlaying ? "true" : "false";
      if (playBtn) playBtn.setAttribute("aria-pressed", isPlaying ? "true" : "false");
      if (playLabel) playLabel.textContent = isPlaying ? "Pause film" : "Play film";
    };

    const stopPlayback = () => {
      isPlaying = false;
      if (playTimer) {
        window.clearInterval(playTimer);
        playTimer = undefined;
      }
      syncPlayUI();
    };

    const startPlayback = () => {
      if (!desktop.matches || document.hidden) return;
      stopPlayback();
      isPlaying = true;
      syncPlayUI();
      playTimer = window.setInterval(() => {
        if (document.hidden || !desktop.matches) {
          stopPlayback();
          return;
        }
        const current = Number(root.dataset.activeStep ?? "0");
        const next = (current + 1) % BEAT_COUNT;
        root.dataset.beatTick = String(Number(root.dataset.beatTick ?? "0") + 1);
        setStep(next);
      }, BEAT_DURATION_MS);
    };

    const activateFromScroll = () => {
      if (isPlaying || Date.now() < ignoreScrollUntil) return;
      const middle = window.innerHeight * 0.48;
      let selected = 0;
      chapters.forEach((chapter, index) => {
        if (chapter.getBoundingClientRect().top <= middle) selected = index;
      });
      setStep(selected);
    };

    const handleIndicatorClick = (event: Event) => {
      const btn = event.currentTarget as HTMLButtonElement;
      const index = Number(btn.dataset.workflowIndicator ?? "0");
      stopPlayback();
      // Keep the selected beat locked while smooth scrolling settles so IO does not snap back.
      ignoreScrollUntil = Date.now() + 1800;
      setStep(index);
      const chapter = chapters[index];
      if (chapter && desktop.matches) {
        const targetY = window.scrollY + chapter.getBoundingClientRect().top - window.innerHeight * 0.34;
        window.scrollTo({ top: Math.max(0, targetY), behavior: "instant" });
      }
    };

    const handleChapterClick = (event: Event) => {
      if (!desktop.matches) return;
      const chapter = event.currentTarget as HTMLElement;
      const index = Number(chapter.dataset.workflowStep ?? "0");
      stopPlayback();
      ignoreScrollUntil = Date.now() + 1200;
      setStep(index);
    };

    const handlePlayToggle = () => {
      if (isPlaying) {
        stopPlayback();
      } else {
        startPlayback();
      }
    };

    const handleWheel = () => {
      if (isPlaying) stopPlayback();
    };

    const handleVisibility = () => {
      if (document.hidden && isPlaying) stopPlayback();
    };

    const configure = () => {
      observer?.disconnect();
      stopPlayback();
      if (!desktop.matches) {
        delete root.dataset.enhanced;
        delete root.dataset.playing;
        root.style.removeProperty("--workflow-progress");
        return;
      }
      root.dataset.enhanced = "true";
      activateFromScroll();
      observer = new IntersectionObserver(activateFromScroll, {
        rootMargin: `-${Math.round(window.innerHeight * 0.47)}px 0px -${Math.round(window.innerHeight * 0.51)}px 0px`,
        threshold: 0,
      });
      chapters.forEach((chapter) => observer?.observe(chapter));
    };

    indicators.forEach((btn) => btn.addEventListener("click", handleIndicatorClick));
    chapters.forEach((chapter) => chapter.addEventListener("click", handleChapterClick));
    playBtn?.addEventListener("click", handlePlayToggle);
    window.addEventListener("wheel", handleWheel, { passive: true });
    document.addEventListener("visibilitychange", handleVisibility);
    desktop.addEventListener("change", configure);
    window.addEventListener("pageshow", configure);
    window.addEventListener("resize", configure);
    configure();

    return () => {
      stopPlayback();
      observer?.disconnect();
      indicators.forEach((btn) => btn.removeEventListener("click", handleIndicatorClick));
      chapters.forEach((chapter) => chapter.removeEventListener("click", handleChapterClick));
      playBtn?.removeEventListener("click", handlePlayToggle);
      window.removeEventListener("wheel", handleWheel);
      document.removeEventListener("visibilitychange", handleVisibility);
      desktop.removeEventListener("change", configure);
      window.removeEventListener("pageshow", configure);
      window.removeEventListener("resize", configure);
      delete root.dataset.enhanced;
      delete root.dataset.playing;
      root.style.removeProperty("--workflow-progress");
    };
  }, []);

  return <span ref={marker} hidden />;
}
