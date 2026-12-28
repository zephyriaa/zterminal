#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
fn is_nvidia_drm_vendor(vendor: &str) -> bool {
    vendor.trim().eq_ignore_ascii_case("0x10de")
}

#[cfg(target_os = "linux")]
fn is_virtual_drm_vendor(vendor: &str) -> bool {
    matches!(
        vendor.trim().to_ascii_lowercase().as_str(),
        "0x1af4" | "0x1234" | "0x15ad" | "0x1b36" | "0x80ee"
    )
}

#[cfg(target_os = "linux")]
fn drm_device_profile() -> (bool, bool, bool) {
    let has_render_node = std::fs::read_dir("/dev/dri")
        .ok()
        .map(|entries| {
            entries.flatten().any(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("renderD")
            })
        })
        .unwrap_or(false);

    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return (false, has_render_node, false);
    };
    let mut has_nvidia = false;
    let mut card_count = 0usize;
    let mut virtual_count = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if !name_str.starts_with("card") || name_str.contains('-') {
            continue;
        }
        let vendor_path = entry.path().join("device/vendor");
        if let Ok(vendor) = std::fs::read_to_string(vendor_path) {
            card_count += 1;
            if is_nvidia_drm_vendor(&vendor) {
                has_nvidia = true;
            }
            if is_virtual_drm_vendor(&vendor) {
                virtual_count += 1;
            }
        }
    }
    let all_virtual_gpu = card_count > 0 && virtual_count == card_count;
    (has_nvidia, has_render_node, all_virtual_gpu)
}

#[cfg(target_os = "linux")]
fn env_flag_enabled(name: &str) -> bool {
    std::env::var(name)
        .map(|v| matches!(v.trim(), "1" | "true" | "TRUE" | "yes" | "YES"))
        .unwrap_or(false)
}

#[cfg(any(target_os = "linux", test))]
fn should_disable_dmabuf(
    force_disable: bool,
    is_wayland: bool,
    has_nvidia: bool,
    has_render_node: bool,
    all_virtual_gpu: bool,
    software_gl: bool,
) -> bool {
    force_disable
        || software_gl
        || !has_render_node
        || all_virtual_gpu
        || (is_wayland && has_nvidia)
}

#[cfg(target_os = "linux")]
fn configure_linux_webkit_env() {
    let force_software_render = env_flag_enabled("ZTERMINAL_SOFTWARE_RENDER");
    if force_software_render && std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    }
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some() {
        return;
    }
    let force_disable = force_software_render || env_flag_enabled("ZTERMINAL_DISABLE_DMABUF");
    let software_gl = env_flag_enabled("LIBGL_ALWAYS_SOFTWARE");
    let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE")
            .map(|v| v.trim().eq_ignore_ascii_case("wayland"))
            .unwrap_or(false);
    let (has_nvidia, has_render_node, all_virtual_gpu) = drm_device_profile();
    if should_disable_dmabuf(
        force_disable,
        is_wayland,
        has_nvidia,
        has_render_node,
        all_virtual_gpu,
        software_gl,
    ) {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_webkit_env();

    zterminal_desktop_lib::run();
}

#[cfg(test)]
mod tests {
    use super::should_disable_dmabuf;

    #[test]
    fn dmabuf_disabled_for_virtual_headless_software_and_wayland_nvidia() {
        assert!(should_disable_dmabuf(true, false, false, true, false, false));
        assert!(should_disable_dmabuf(false, false, false, false, false, false));
        assert!(should_disable_dmabuf(false, false, false, true, true, false));
        assert!(should_disable_dmabuf(false, false, false, true, false, true));
        assert!(should_disable_dmabuf(false, true, true, true, false, false));
    }

    #[test]
    fn dmabuf_kept_on_normal_intel_or_amd_desktop() {
        assert!(!should_disable_dmabuf(false, true, false, true, false, false));
        assert!(!should_disable_dmabuf(false, false, true, true, false, false));
        assert!(!should_disable_dmabuf(false, false, false, true, false, false));
    }
}
