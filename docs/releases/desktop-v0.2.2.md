# ZTerminal Linux Desktop Preview — 0.2.2 (`desktop-v0.2.2`)

ZTerminal **0.2.2** is a Linux desktop preview release delivering Wave 1 audit remediation (P0 & P1.1) on top of `0.2.1`. It remains built with Tauri v2, Rust, and WebKitGTK 4.1, with local-first charting, offline workspace persistence, and an optional loopback Python research engine (`vectorbt 0.28.1`).

> **Preview & Signing Status:** Artifacts published for `desktop-v0.2.2` are **unsigned previews**. Verify the downloaded file against the published `.sha256` checksum from the GitHub release before installing.

## What Changed in 0.2.2 (Wave 1 Audit Remediation)

- **Multi-chart link persistence (P0.1):** `syncTimeframe` and per-pane `linkGroup` now persist cleanly across IndexedDB reloads and workspace capture/restore without Zustand migration warnings.
- **Zero-network offline sample & truthful picker labels (P0.2):** Opening the offline sample workspace (`/workspaces?open=sample`) skips live market sockets and exchange REST catalogue fetches, including in 4-chart `2x2` mode (`0` external requests verified across 20 cold + 20 warm runs locally). Archived pickers show `Sample Archive` with an explicit **Switch to live** action, and live catalogue errors sanitize raw `"Failed to fetch"` messages.
- **Drawing readiness & atomic creation (P0.3):** `createDrawing` validates anchor counts and seed IDs before committing atomically, the drawing interaction layer exposes `data-drawing-ready`, coordinate transforms refresh across chart instance/fallback transitions, and residual violet focus rings are replaced with Slate & Steel Blue.
- **Optional Linux system tray preflight (P0.4):** Tray initialization now checks `ZTERMINAL_DISABLE_TRAY`, display variables, `DBUS_SESSION_BUS_ADDRESS`, and `libayatana-appindicator3`/`libappindicator3` availability, wrapped in `catch_unwind` so headless or minimal desktop environments launch cleanly without crashing.
- **Isolated `.venv-event` environment (P0.4):** Optional event-study dependencies are documented in `research/desktop/requirements-event.in` for a separate `.venv-event` directory so the base `.venv` remains locked at `pandas==2.2.3`.
- **CI packaging & smoke checks (P0.4):** `.github/workflows/linux-desktop.yml` now runs a headless Xvfb smoke launch with `DBUS_SESSION_BUS_ADDRESS` unset and publishes both `.deb` and `.AppImage` artifacts with SHA-256 checksums.
- **Site, docs & interactive example report (P0.5):** Added `/sitemap.xml` (12 canonical routes including `/docs/windows/install`), category-first landing copy, Linux/Windows archive paths in `/docs/backtesting`, Free Access & Data Matrix + license link on `/download`, and clickable trade fill inspection on `/research/example`.
- **O(visible) 2D liquidity heatmap & gateway backpressure (P1.1):** Replaced full-array sorting in the heatmap primitive with a 1024-bin log histogram P95 estimator, pre-aligned frames, binary-search visible culling, and Y-axis-aware cache invalidation. Fixed the `market-data` `tsx` script and added per-client byte-budget backpressure with drop/disconnect metrics on `/healthz`.

## Install & Verify (After Release Artifacts Publish)

Replace `<filename>` with the exact asset from the `desktop-v0.2.2` GitHub release (`.deb` or `.AppImage`):

```bash
sha256sum -c <filename>.sha256

# Debian / Ubuntu (.deb):
sudo apt install ./ZTerminal_0.2.2_amd64.deb
zterminal-desktop
```

To upgrade from `0.2.1`, install the `0.2.2` `.deb` over the existing package; local workspaces and SQLite archives at `~/.local/share/com.zterminal.workstation/research/research.sqlite3` are preserved. To roll back, reinstall `ZTerminal_0.2.1_amd64.deb` with `sudo apt install --allow-downgrades ./ZTerminal_0.2.1_amd64.deb`.

## First-Run Python Research Engine

The offline sample workspace requires no sign-in, live exchange feed, or Python install. Custom Python backtests use an isolated `.venv` provisioned from `/usr/lib/ZTerminal/helper/requirements.lock` (Python ≥ 3.12) bound to `127.0.0.1`. Keep optional event dependencies in a separate `.venv-event` environment (`research/desktop/requirements-event.in`) so the base research environment stays on `pandas==2.2.3`.

## Known Issues & Limitations

- **Unsigned preview:** No GPG/Debian repository signature yet; always verify `.sha256` checksums.
- **Virtual / headless displays:** Launch with `ZTERMINAL_SOFTWARE_RENDER=1 zterminal-desktop` or use the SVG fallback renderer if WebKitGTK DMABUF shows a blank canvas.
- **Pending live-feed & desktop-GUI verification:** Multi-distro desktop sessions (Ubuntu 22.04/24.04, Fedora) and fresh `0.2.2` `.deb`/`.AppImage` physical GUI smoke tests remain to be verified after CI publishes artifacts.
- **Deferred audit waves:** Wave 2 (`P1.2`: Rust L2 book state machine, event recorder, replay cursor, SQLite WAL alerts) and `P2`–`P3` remain on the roadmap.
- **Site download pin:** `wrangler.jsonc` keeps the live `/download` button pinned to verified `0.2.1` until `desktop-v0.2.2` GitHub Actions publishes and the new artifacts are checksum-verified.
