"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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

  useEffect(() => {
    let ticking = false;
    const handleScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          setIsScrolled(window.scrollY > 16);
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
      >
        <Link href="/" className={styles.brand} aria-label="ZTerminal home">
          <span className={styles.brandMarkFrame}>
            <Image
              src="/brand/app-icon.svg"
              alt="ZTerminal"
              width={56}
              height={56}
              preload
              unoptimized
              className={styles.brandMarkImage}
            />
          </span>
          <span>ZTerminal</span>
        </Link>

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

          <div className={styles.navActions}>
            <Link
              href="/workspaces?account=signin"
              className={styles.accountCapsule}
              aria-label="Open ZTerminal account"
              onClick={() => setOpen(false)}
            >
              Account
            </Link>
            <Link
              href="/workspaces"
              className={styles.navCta}
              onClick={() => setOpen(false)}
            >
              Open Web Terminal
            </Link>
          </div>
        </nav>
      </header>
    </div>
  );
}
