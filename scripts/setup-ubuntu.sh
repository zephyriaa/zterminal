#!/usr/bin/env bash
# ==============================================================================
# ZTerminal — Ubuntu Desktop Build Environment Setup Script
# Installs development headers and libraries required for compiling Tauri v2
# with WebKitGTK 4.1 and AppIndicator system tray support.
# ==============================================================================

set -euo pipefail

# Color formatting
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

log_info() {
  echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
  echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_warn() {
  echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
  echo -e "${RED}[ERROR]${NC} $1" >&2
}

# ------------------------------------------------------------------------------
# 1. Root / Sudo Execution Diagnostic Check
# ------------------------------------------------------------------------------
SUDO_CMD=""
if [ "${EUID:-$(id -u)}" -eq 0 ]; then
  log_info "Running with root privileges."
  SUDO_CMD=""
else
  if command -v sudo >/dev/null 2>&1; then
    log_info "Non-root user detected. sudo is available and will be used."
    SUDO_CMD="sudo"
  else
    log_error "This script requires superuser (root) privileges to install system packages via apt-get."
    log_error "Please run this script as root or install sudo."
    exit 1
  fi
fi

# ------------------------------------------------------------------------------
# 2. Package Inventory
# ------------------------------------------------------------------------------
REQUIRED_PACKAGES=(
  "build-essential"
  "curl"
  "pkg-config"
  "libssl-dev"
  "libwebkit2gtk-4.1-dev"
  "libgtk-3-dev"
  "libayatana-appindicator3-dev"
  "librsvg2-dev"
)

log_info "Preparing to install required packages for Ubuntu Tauri v2 build:"
for pkg in "${REQUIRED_PACKAGES[@]}"; do
  echo "  - ${pkg}"
done

# ------------------------------------------------------------------------------
# 3. Package Installation
# ------------------------------------------------------------------------------
export DEBIAN_FRONTEND=noninteractive

log_info "Updating apt package indices..."
$SUDO_CMD apt-get update -y

log_info "Installing required build dependencies and development headers..."
$SUDO_CMD apt-get install -y --no-install-recommends \
  build-essential \
  curl \
  pkg-config \
  libssl-dev \
  libwebkit2gtk-4.1-dev \
  libgtk-3-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev

# ------------------------------------------------------------------------------
# 4. Post-Installation Verification Check
# ------------------------------------------------------------------------------
log_info "Verifying installed development libraries using pkg-config..."

MISSING_PKG=0

# Verify webkit2gtk-4.1
if pkg-config --exists webkit2gtk-4.1; then
  log_success "Found webkit2gtk-4.1: $(pkg-config --modversion webkit2gtk-4.1)"
else
  log_error "pkg-config failed to locate webkit2gtk-4.1"
  MISSING_PKG=1
fi

# Verify gtk+-3.0
if pkg-config --exists gtk+-3.0; then
  log_success "Found gtk+-3.0: $(pkg-config --modversion gtk+-3.0)"
else
  log_error "pkg-config failed to locate gtk+-3.0"
  MISSING_PKG=1
fi

# Verify ayatana-appindicator3-0.1
if pkg-config --exists ayatana-appindicator3-0.1; then
  log_success "Found ayatana-appindicator3-0.1: $(pkg-config --modversion ayatana-appindicator3-0.1)"
else
  log_error "pkg-config failed to locate ayatana-appindicator3-0.1"
  MISSING_PKG=1
fi

# Verify librsvg-2.0
if pkg-config --exists librsvg-2.0; then
  log_success "Found librsvg-2.0: $(pkg-config --modversion librsvg-2.0)"
else
  log_error "pkg-config failed to locate librsvg-2.0"
  MISSING_PKG=1
fi

# Combined pkg-config flags check
if pkg-config --cflags --libs webkit2gtk-4.1 >/dev/null 2>&1; then
  log_success "pkg-config webkit2gtk-4.1 flags resolved successfully."
fi

if [ "$MISSING_PKG" -eq 1 ]; then
  log_error "Post-install verification failed: required development packages are missing."
  exit 1
fi

log_success "Ubuntu desktop build environment is ready for Tauri v2 compilation!"
exit 0
