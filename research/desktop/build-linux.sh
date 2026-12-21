#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VERSION="1.2.0-preview.1"
PKG_NAME="zterminal-helper-${VERSION}-linux-x64"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

PKG_DIR="$STAGE_DIR/$PKG_NAME"
mkdir -p "$PKG_DIR/app" "$REPO_ROOT/public/downloads"

# Copy Python backend directly from the repository source tree
for module in \
  analytics.py \
  archive.py \
  child.py \
  controller.py \
  engine.py \
  execution_models.py \
  process_limits.py \
  research_analysis.py \
  research_market.py \
  script_inspection.py \
  server.py \
  validation.py \
  zterminal.py; do
  cp "$REPO_ROOT/research/desktop/$module" "$PKG_DIR/app/$module"
done
cp "$REPO_ROOT/research/desktop/gui.py" "$PKG_DIR/gui.py"
cp "$REPO_ROOT/research/desktop/requirements.lock" "$PKG_DIR/requirements.lock"
cp "$REPO_ROOT/research/desktop/LICENSE.txt" "$PKG_DIR/LICENSE.txt"
cp "$REPO_ROOT/research/desktop/THIRD-PARTY-NOTICES.md" "$PKG_DIR/THIRD-PARTY-NOTICES.md"
cp "$REPO_ROOT/research/desktop/VECTORBT-LICENSE.md" "$PKG_DIR/VECTORBT-LICENSE.md"
cp "$REPO_ROOT/public/brand/pwa-512.png" "$PKG_DIR/zterminal-icon.png"

cat > "$PKG_DIR/install.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPER_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/zterminal-helper"
BIN_DIR="$HOME/.local/bin"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"

mkdir -p "$HELPER_HOME" "$BIN_DIR" "$APPS_DIR"
rm -rf "$HELPER_HOME/app"
cp -r "$SRC_DIR/app" "$HELPER_HOME/app"
cp "$SRC_DIR/gui.py" "$HELPER_HOME/gui.py"
cp "$SRC_DIR/zterminal-icon.png" "$HELPER_HOME/zterminal-icon.png"
cp "$SRC_DIR/requirements.lock" "$HELPER_HOME/requirements.lock"
cp "$SRC_DIR/LICENSE.txt" "$SRC_DIR/THIRD-PARTY-NOTICES.md" "$SRC_DIR/VECTORBT-LICENSE.md" "$HELPER_HOME/"
chmod +x "$HELPER_HOME/gui.py"

if command -v uv >/dev/null 2>&1; then
  uv venv --python 3.12 "$HELPER_HOME/.venv" --allow-existing
  uv pip install --python "$HELPER_HOME/.venv/bin/python" -r "$HELPER_HOME/requirements.lock"
else
  PY_BIN="$(command -v python3.12 || command -v python3)"
  "$PY_BIN" -m venv "$HELPER_HOME/.venv"
  "$HELPER_HOME/.venv/bin/python" -m pip install --upgrade pip
  "$HELPER_HOME/.venv/bin/python" -m pip install -r "$HELPER_HOME/requirements.lock"
fi

cat > "$BIN_DIR/zterminal-helper" <<'BIN'
#!/usr/bin/env bash
set -euo pipefail
HELPER_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/zterminal-helper"
if [[ "${1:-}" == "--cli" ]]; then
  shift
  exec "$HELPER_HOME/.venv/bin/python" -B "$HELPER_HOME/app/server.py" "$@"
fi
if [[ -n "${DISPLAY:-}" || -n "${WAYLAND_DISPLAY:-}" ]] && [[ $# -eq 0 ]]; then
  exec /usr/bin/python3 "$HELPER_HOME/gui.py"
fi
exec "$HELPER_HOME/.venv/bin/python" -B "$HELPER_HOME/app/server.py" "$@"
BIN
chmod +x "$BIN_DIR/zterminal-helper"

cat > "$APPS_DIR/zterminal-helper.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=ZTerminal Research Helper
Comment=Local Python strategy research helper for ZTerminal
Exec=$BIN_DIR/zterminal-helper
Icon=$HELPER_HOME/zterminal-icon.png
Terminal=false
Categories=Development;
StartupNotify=true
DESKTOP
chmod +x "$APPS_DIR/zterminal-helper.desktop"
update-desktop-database "$APPS_DIR" 2>/dev/null || true

echo "Installed ZTerminal Research Helper to $HELPER_HOME"
echo "Launch 'ZTerminal Research Helper' from your Applications menu, or run: zterminal-helper"
EOF
chmod +x "$PKG_DIR/install.sh"

OUT_FILE="$REPO_ROOT/public/downloads/${PKG_NAME}.tar.gz"
tar -C "$STAGE_DIR" -czf "$OUT_FILE" "$PKG_NAME"
sha256sum "$OUT_FILE"
wc -c "$OUT_FILE"
