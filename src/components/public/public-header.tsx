"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import styles from "./public-shared.module.css";
import { PublicMotion } from "./public-motion";
import { IS_DESKTOP_EXPORT } from "@/lib/desktop/runtime";

const NAV_LINKS = [
  { href: "/", label: "Product" },
  { href: "/research", label: "Research" },
  { href: "/docs", label: "Docs" },
  ...(IS_DESKTOP_EXPORT ? [] : [{ href: "/download", label: "Download" }]),
];

export function PublicHeader({ overlay = false, hero = false }: { overlay?: boolean; hero?: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const [isScrolled, setIsScrolled] = useState(false);
  const pressedControl = useRef<HTMLElement | null>(null);
  const releasePress = useCallback(() => {
    pressedControl.current?.removeAttribute("data-pressed");
    pressedControl.current = null;
  }, []);

  useEffect(() => {
    window.addEventListener("pointerup", releasePress);
    window.addEventListener("pointercancel", releasePress);
    window.addEventListener("blur", releasePress);
    return () => {
      releasePress();
      window.removeEventListener("pointerup", releasePress);
      window.removeEventListener("pointercancel", releasePress);
      window.removeEventListener("blur", releasePress);
    };
  }, [releasePress]);

  const placePressHighlight = (event: PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    releasePress();
    const control = (event.target as Element).closest<HTMLElement>("a, button");
    if (!control || !event.currentTarget.contains(control)) return;
    const bounds = control.getBoundingClientRect();
    control.style.setProperty("--press-x", `${event.clientX - bounds.left}px`);
    control.style.setProperty("--press-y", `${event.clientY - bounds.top}px`);
    control.dataset.pressed = "true";
    pressedControl.current = control;
  };

  useEffect(() => {
    let ticking = false;
    const handleScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          setIsScrolled(window.scrollY > 20);
          ticking = false;
        });
        ticking = true;
      }
    };
    handleScroll();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        menuRef.current?.focus();
      }
    };
    const dismissOutside = (event: globalThis.PointerEvent) => {
      const header = headerRef.current;
      if (header && event.target instanceof Node && !header.contains(event.target)) setOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    // All public routes share the same dismissal and keyboard behavior.
    document.addEventListener("pointerdown", dismissOutside);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", dismissOutside);
    };
  }, [open]);

  const isLinkActive = (href: string) => {
    if (href === "/") return pathname === "/";
    return pathname.startsWith(href);
  };

  return (
    <div className={`${styles.headerWrapper} ${overlay ? styles.overlay : ""} ${hero ? styles.heroHeader : ""}`}>
      <PublicMotion />
      <header
        ref={headerRef}
        className={`${styles.header} ${isScrolled ? styles.headerScrolled : ""}`}
        aria-label="Site navigation"
        onPointerDown={placePressHighlight}
        onPointerLeave={releasePress}
      >
        {/* The supplied square canvas preserves the mark's clear space. */}
        <Link href="/" className={styles.brand} aria-label="ZTerminal home">
          <span className={styles.brandMarkFrame}>
            <Image
              src="/brand/app-icon.svg"
              alt="ZTerminal"
              width={80}
              height={80}
              preload
              unoptimized
              className={styles.brandMarkImage}
            />
          </span>
          <span>ZTERMINAL</span>
        </Link>

        {/* Mobile Navigation Toggle */}
        <button
          ref={menuRef}
          className={`${styles.menuButton} ${open ? styles.menuButtonOpen : ""}`}
          type="button"
          aria-expanded={open}
          aria-controls="public-navigation"
          aria-label={open ? "Close navigation" : "Open navigation"}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span />
          <span />
          <span className={styles.srOnly}>
            {open ? "Close navigation" : "Open navigation"}
          </span>
        </button>

        {/* Primary Desktop Navigation Links */}
        <nav
          id="public-navigation"
          className={`${styles.nav} ${open ? styles.navOpen : ""}`}
          aria-label="Public navigation"
        >
          <div className={styles.navLinksGroup}>
            {NAV_LINKS.map((link) => {
              const active = isLinkActive(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`${styles.navLink} ${active ? styles.navLinkActive : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setOpen(false)}
                >
                  {link.label}
                </Link>
              );
            })}
          </div>

          <Link
            href="/workspaces?account=signin"
            className={styles.accountCapsule}
            title="Open ZTerminal account"
            aria-label="Open ZTerminal account and Google sign-in"
            onClick={() => setOpen(false)}
          >
            <span>Account</span><span aria-hidden="true">↗</span>
          </Link>
        </nav>
      </header>
    </div>
  );
}
