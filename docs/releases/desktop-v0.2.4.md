# ZTerminal Linux Desktop Preview — 0.2.4 (`desktop-v0.2.4`)

ZTerminal **0.2.4** is the Linux desktop preview release combining **Wave 1** (`P0` & `P1.1` audit fixes) and **Wave 2** (`P1.2` core event pipeline & SQLite WAL alert daemon), aligned on Tauri `2.12.7` (`@tauri-apps/api 2.12.5` / `@tauri-apps/cli 2.12.6`), with both `.deb` and `.AppImage` packages built and smoke-tested on GitHub Actions.

> **Preview & Signing Status:** Artifacts published for `desktop-v0.2.4` are **unsigned previews**. Verify every download against its published `.sha256` checksum before installing.

## Verified Artifacts

| Format | File | Size | SHA-256 |
| --- | --- | --- | --- |
| Debian package (`.deb`, `amd64`) | `ZTerminal_0.2.4_amd64.deb` | `22,185,406` bytes (`21.2 MiB`) | `6ed2454845cd44f9862bf89ad1f2eb475e4f3884f74035abd4c11b41af35bdb3` |
| AppImage (`.AppImage`, `amd64`) | `ZTerminal_0.2.4_amd64.AppImage` | `99,891,704` bytes (`95.3 MiB`) | `c4db819a070f48cd652336842440217c763683a5cd976be881b36ee00a4011d8` |

- **Channel:** Preview (pre-release) · **Signed:** No (SHA-256 published) · **Commit:** `740110587951bbb51933598745b10c91bcc40749`
- **CI build run:** https://github.com/zephyriaa/zterminal/actions/runs/52616773959

## What Changed in 0.2.4

### Packaging & Release Fixes
- **Tauri 2.12 alignment:** Pinned `tauri = "~2.12"` in `src-tauri/Cargo.toml` and aligned `@tauri-apps/api` (`~2.12.5`) and `@tauri-apps/cli` (`~2.12.6`) so `.deb` and `.AppImage` builds pass Tauri's minor-version gate cleanly.
- **Wave 1 minor cleanups:** Cleared `drawingCoordinatesRef` / primitive coordinates on chart effect cleanup and passed explicit `enabled: !snapshot` to `useMarketStream` in secondary panes. Added repeatable `--ignore-origin <origin>` (non-WebSocket HTTP(S) only) to `scripts/benchmark-workstation.mjs` for Cloudflare-proxied smoke checks.
- **CI `.deb` smoke-install fix:** Prefixed `./` on the local `.deb` path in `.github/workflows/linux-desktop.yml` so `apt-get` installs the built file directly.

### Wave 2 · Core Parity & Free Delivery (`P1.2`)
- **Normalized L2 Protocol & Deterministic Order-Book State Machine (`P1.2a`):** Extended `crates/zt-protocol` (zero new deps, backwards-compatible) with `PriceLevel`, `ChannelKind`, `GapReason`, `DepthSnapshotEvent`, `DepthDeltaEvent`, `GapEvent`, and `NormalizedEvent`. Added `crates/zt-core/src/order_book.rs` with venue-specific bridging (`Binance`, `GateIo`, `Bybit`, `Okx`), integer tick/lot books (`BTreeMap<i64, i64>`), crossed-book/gap/overload resets, deterministic `state_hash()` & imbalance ratio, and pure-Rust IEEE CRC32 OKX checksum validation wired into `src-tauri/src/market_stream.rs` snapshot decoding.
- **Immutable Event Journal, Portable Bundles & Rolling Retention (`P1.2b`):** Added `crates/zt-core/src/event_journal.rs` (`ZTEV` v1 canonical binary codec, strict decode bounds, FNV-1a manifest/bundle integrity verification, bounded hot queue with explicit `Overloaded` drop counters withholding `replay_certified`, and rolling LRU disk retention reusing `zt-storage::{SegmentStore, CacheIndex}`).
- **Shared Deterministic Event Replay Cursor (`P1.2c`):** Added `crates/zt-core/src/replay.rs` synchronizing candles, footprint (`POC`, net delta, diagonal `3x` & stacked imbalances), bounded L2 DOM, and recent tape through one checkpointed cursor (`available_at_ns, original_index`). Verified with 100 seeded forward/backward checkpoints across a forced gap, two-venue byte-identical normalized replay parity, and a release-mode benchmark (`replay_bench`, 100k events: **4.93M record / 5.67M replay events/s**, `0.13 ms` average seek, `0` drops).
- **SQLite WAL Desktop Alert Daemon (`P1.2d`):** Added `AlertEvalMode` (`onEvent` / `onClosedBar`), deterministic `dedup_key`, and `AlertDaemonStatus` (`Armed`, `Sleeping`, `Disconnected`, `CatchUpComplete`) in `crates/zt-core/src/alerts.rs`. Persisted rules, deduplicated trigger history (`INSERT OR IGNORE` on `dedup_key`), and daemon metadata in a dedicated `alerts.sqlite3` WAL database (`src-tauri/workstation-core/src/alerts_store.rs`) with one-time migration from legacy `alerts.json`. Wired closed-bar & feed-state events through `market_stream.rs`, added Tauri commands (`get_alert_daemon_status`, `evaluate_price_alert_closed_bar`, `set_alert_daemon_feed_state`), and updated the Alerts UI with a lifecycle status badge, `Trigger: On tick | On closed bar` selector, and Slate & Steel Blue styling.

### Included from Wave 1 (`0.2.2` / `8fc779a`)
- Multi-chart `syncTimeframe` and per-pane `linkGroup` IndexedDB persistence.
- Zero-network offline sample isolation (including 4-chart `2x2` mode) and truthful picker/palette labels.
- Atomic drawing creation with `data-drawing-ready` and DPR 1/2 E2E verification.
- Optional Linux system tray preflight (`catch_unwind` + D-Bus/libappindicator checks) and isolated `.venv-event` documentation.
- Canonical `/sitemap.xml` (12 routes), category-first landing copy, Free Access & Data Matrix, license link, and interactive `/research/example` trade inspector.
- O(visible) 2D liquidity heatmap (1024-bin log histogram P95) and gateway byte-budget backpressure.

## Tested Systems

- **Ubuntu 24.04 (`amd64`, GitHub Actions CI run `52616773959`):** Rust workspace tests, `workstation-core` (`28`), `src-tauri` (`80 lib + 2 bin`), desktop contract tests (`107 / 107`), `dpkg-deb -I/-c` metadata & bundled Helper check, and clean `.deb` headless Xvfb launch with `DBUS_SESSION_BUS_ADDRESS` unset passed.
- **Ubuntu 22.04 (`amd64`, GitHub Actions CI run `52616773959`):** `.AppImage` built and passed `APPIMAGE_EXTRACT_AND_RUN=1` Xvfb smoke launch.
- **Cutefish 1.0 (Debian 13 `trixie`, `amd64`, local workstation):** Local `.deb` build, full unit suites (`npm test 513/513`), `replay_bench --release`, and Playwright E2E (`drawings DPR 1/2`, `terminal 1440/768/390`, `0 max` external requests on offline sample) passed.

## Install & Verify

```bash
# Verify SHA-256 before installing (.deb):
sha256sum -c ZTerminal_0.2.4_amd64.deb.sha256
# Expected:
# 6ed2454845cd44f9862bf89ad1f2eb475e4f3884f74035abd4c11b41af35bdb3  ZTerminal_0.2.4_amd64.deb

sudo apt install ./ZTerminal_0.2.4_amd64.deb
zterminal-desktop

# Or AppImage:
sha256sum -c ZTerminal_0.2.4_amd64.AppImage.sha256
chmod +x ZTerminal_0.2.4_amd64.AppImage
./ZTerminal_0.2.4_amd64.AppImage
```

To upgrade from `0.2.1`, install the `0.2.4` `.deb` over the existing package; local workspaces and SQLite databases (`workstation.sqlite3`, `paper_execution.sqlite3`, `alerts.sqlite3`, and `research.sqlite3`) are preserved, and legacy `alerts.json` migrates once when `alerts.sqlite3` is empty. To roll back to `0.2.1`, run `sudo apt install --allow-downgrades ./ZTerminal_0.2.1_amd64.deb`.

## Known Issues & Limitations

- **Unsigned preview:** No GPG/Debian repository signature yet; always verify `.sha256` checksums.
- **Virtual / headless displays:** Launch with `ZTERMINAL_SOFTWARE_RENDER=1 zterminal-desktop` or use the SVG fallback renderer if WebKitGTK DMABUF shows a blank canvas.
- **Multi-distro & live-feed limits:** Physical desktop GUI sessions outside Debian 13 (Ubuntu 22.04/24.04 desktop, Fedora) and long-duration 8-hour live-feed soaks remain unverified.
- **Roadmap remaining:** `P2` (WebGPU/WGPU order-flow canvas, 16-chart linking, event simulator, shared-capital portfolio, walk-forward, scoped MCP) and `P3` (scripting SDK, connector conformance kit, Flatpak/RPM).

## Published Release Links

- **GitHub Release (pre-release):** https://github.com/zephyriaa/zterminal/releases/tag/desktop-v0.2.4
- **Debian package (`.deb`, `amd64`, `22,185,406` bytes):** https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.4/ZTerminal_0.2.4_amd64.deb
- **Debian SHA-256 checksum:** https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.4/ZTerminal_0.2.4_amd64.deb.sha256
- **AppImage (`.AppImage`, `amd64`, `99,891,704` bytes):** https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.4/ZTerminal_0.2.4_amd64.AppImage
- **AppImage SHA-256 checksum:** https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.4/ZTerminal_0.2.4_amd64.AppImage.sha256
