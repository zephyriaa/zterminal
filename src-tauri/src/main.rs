#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn is_nvidia_drm_vendor(vendor: &str) -> bool {
    vendor.trim().eq_ignore_ascii_case("0x10de")
}

#[cfg(target_os = "linux")]
fn has_nvidia_drm_device() -> bool {
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return false;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if !name_str.starts_with("card") || name_str.contains('-') {
            continue;
        }
        let vendor_path = entry.path().join("device/vendor");
        if let Ok(vendor) = std::fs::read_to_string(vendor_path) {
            if is_nvidia_drm_vendor(&vendor) {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn configure_linux_webkit_env() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some() {
        return;
    }
    let force_disable = std::env::var("ZTERMINAL_DISABLE_DMABUF")
        .map(|v| matches!(v.trim(), "1" | "true" | "TRUE"))
        .unwrap_or(false);
    let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE")
            .map(|v| v.trim().eq_ignore_ascii_case("wayland"))
            .unwrap_or(false);
    if force_disable || (is_wayland && has_nvidia_drm_device()) {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_webkit_env();

    zterminal_desktop_lib::run();
}
