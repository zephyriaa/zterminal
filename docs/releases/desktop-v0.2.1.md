# ZTerminal Linux Desktop Preview — 0.2.1 (`desktop-v0.2.1`)

ZTerminal **0.2.1** is the first public Linux desktop preview built with Tauri v2, Rust, and WebKitGTK 4.1. It pairs local-first charting, order flow views, offline workspace persistence, and an optional loopback Python research engine (`vectorbt 0.28.1`).

> **Preview & Signing Status:** This `.deb` package is an **unsigned preview**. Verify the downloaded file against the published SHA-256 checksum below before installing.

## Artifact

| Field | Value |
| --- | --- |
| File | `ZTerminal_0.2.1_amd64.deb` |
| Debian package | `z-terminal` (`0.2.1`, `amd64`, `Section: finance`) |
| Size | `21,858,234` bytes (`20.8 MiB`) |
| SHA-256 | `902b52d1cf4351f168d903a4eec23940a2fd2bc7b101d0a03d74d5f27e309712` |
| Channel | Preview (pre-release) |
| Signed | No (SHA-256 published) |
| Dependencies | `libwebkit2gtk-4.1-0`, `libgtk-3-0`, `libayatana-appindicator3-1`, `librsvg2-2`, `libssl3` |
| Recommended | `python3`, `python3-venv` |

## What's Included in 0.2.1

- **Offline-ready Sample Workspace:** Open `Sample: BTC/USDT EMA Crossover` immediately on first launch with no sign-in, live exchange connection, or Python install required (`128` synthetic hourly bars, `+0.33%` net return, `0.53%` max drawdown, `5` trades, `Insufficient evidence` flag).
- **Chart Reliability & Recovery:** Explicit chart state reporting (`loading`, `no_data`, `historical_ready`, `degraded_live`, `render_error`), automatic DMABUF disablement on software/virtual GPU profiles, blank-canvas detection with reset, and an SVG fallback renderer.
- **Executive-First Research Report & Trade Inspection:** Summary metrics lead the report ahead of assumptions. Clicking any trade jumps to the run's immutable archived dataset with fill timestamps/prices, `← Prev`/`Next →` stepper, and an explicit return-to-live action.
- **Stationary Daily Block Bootstrap:** Exposed alongside IID closed-trade bootstrap in the Monte Carlo tab (requires ≥ 60 complete daily return observations).
- **Consistent Feed-State Vocabulary:** Disconnected/degraded order-book panels now display `UNAVAILABLE`, `DISCONNECTED`, or `RESYNCING` instead of `"Depth: Syncing"`, and label single-venue depth scope separately from the 4-venue chart.
- **Multi-OAuth Sign-In:** Optional cloud workspace sync supports Google, GitHub, Discord, and GitLab with loopback PKCE authorization (local usage remains fully offline).

## Tested Systems

- **Cutefish 1.0 (Debian 13 `trixie`, `amd64`, Linux `6.12.122+deb13-amd64`, Intel `0x8086`, WebKitGTK `2.54.5-1~deb13u1`, Wayland `cutefish-0` + X11 `:1`):**
  - Clean `dpkg -i` install verified (`SYS_SHA=DEB_SHA=1202c5f55fb1faf2afd71823a234c52c4c85acfa16e3d6883235dc9734a97925`).
  - Clean-profile launch initialized SQLite storage (`workstation.sqlite3`, `paper_execution.sqlite3`), WebKit cache, and Mesa shader cache with zero crashes (benign `libayatana-appindicator` deprecation warning only).
  - WebKitGTK `2.54.5` software mode rendered the sample chart cleanly; sample workspace opened to `historical_ready` and persisted across reload.
  - Bundled Python Helper (`/usr/lib/ZTerminal/helper/`, tested with Python `3.12.16`, `numpy 2.2.6`, `pandas 2.2.3`, `scipy 1.15.3`, `vectorbt 0.28.1`): **82 unit tests run (75 passed, 7 skipped, 0 failures)**. Deterministic backtest on `public/research/example-result.json` matched `inputHash` (`f3d03545...`), `totalReturn` (`0.0` diff), `maxDrawdown` (`0.0` diff), and trade count (`5`).

## Install & Verify

```bash
sha256sum ZTerminal_0.2.1_amd64.deb
# Expected:
# 902b52d1cf4351f168d903a4eec23940a2fd2bc7b101d0a03d74d5f27e309712  ZTerminal_0.2.1_amd64.deb

sudo apt install ./ZTerminal_0.2.1_amd64.deb
zterminal-desktop
```

## First-Run Python Research Engine

The offline sample workspace works immediately. When you run custom Python backtests, ZTerminal provisions an isolated virtual environment from `/usr/lib/ZTerminal/helper/requirements.lock` using `uv` or `python3 -m venv` (Python ≥ 3.12) and binds the local engine to `127.0.0.1` only.

## Known Issues & Limitations

- **Unsigned preview:** No GPG/Debian repository signature yet; always verify SHA-256.
- **Virtual / headless displays:** In a Debian 13 cloud virtual display audit, the chart stayed blank under default WebKitGTK DMABUF rendering even with historical bars loaded; locally on Wayland default, `Gdk.pixbuf_get_from_window` returned a black frame while software/no-DMABUF/X11 rendered cleanly. Launch with:
  ```bash
  ZTERMINAL_SOFTWARE_RENDER=1 zterminal-desktop
  ```
  or click **Use SVG fallback renderer** if the canvas recovery prompt appears.
- **Other distros unverified on 0.2.1:** Ubuntu 22.04/24.04 and Fedora desktop sessions have not been tested directly with this 0.2.1 package.
- **Reproducibility hash note:** `resultHash` embeds the exact Python patch version (`3.12.10` vs `3.12.16`), while `inputHash` and numerical results match identically.

---

## Maintainer Publication Checklist (Manual Steps)

1. **Publish the GitHub pre-release** (requires authenticated `gh`):
   ```bash
   sha256sum src-tauri/target/release/bundle/deb/ZTerminal_0.2.1_amd64.deb \
     > src-tauri/target/release/bundle/deb/ZTerminal_0.2.1_amd64.deb.sha256

   gh release create desktop-v0.2.1 \
     src-tauri/target/release/bundle/deb/ZTerminal_0.2.1_amd64.deb \
     src-tauri/target/release/bundle/deb/ZTerminal_0.2.1_amd64.deb.sha256 \
     --repo zephyriaa/zterminal \
     --title "ZTerminal Linux Desktop Preview 0.2.1" \
     --notes-file docs/releases/desktop-v0.2.1.md \
     --prerelease
   ```

2. **Verify the public URL bytes match SHA-256:**
   ```bash
   curl -fsSL https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb \
     | sha256sum
   # Must equal: 902b52d1cf4351f168d903a4eec23940a2fd2bc7b101d0a03d74d5f27e309712
   ```

3. **Enable the live `/download` CTA in `wrangler.jsonc` (`vars`) before deploying Cloudflare:**
   ```jsonc
   "ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED": "true",
   "ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS": "github.com",
   "ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON": "{\"schema_version\":1,\"state\":\"published\",\"platform\":\"linux\",\"architecture\":\"amd64\",\"channel\":\"preview\",\"format\":\"deb\",\"version\":\"0.2.1\",\"filename\":\"ZTerminal_0.2.1_amd64.deb\",\"package_url\":\"https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb\",\"checksum_url\":\"https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb.sha256\",\"release_notes_url\":\"https://github.com/zephyriaa/zterminal/releases/tag/desktop-v0.2.1\",\"sha256\":\"902b52d1cf4351f168d903a4eec23940a2fd2bc7b101d0a03d74d5f27e309712\",\"size_bytes\":21858234,\"published_at\":\"2026-12-28T19:00:00.000Z\",\"signed\":false,\"tested_systems\":[\"Cutefish 1.0 (Debian 13 trixie · amd64 · Linux 6.12.122 · WebKitGTK 2.54.5 · Wayland/X11)\"],\"known_issues\":[\"Unsigned preview package: verify SHA-256 before installing.\",\"Virtual displays may require ZTERMINAL_SOFTWARE_RENDER=1 zterminal-desktop or the SVG fallback renderer.\"]}"
   ```
