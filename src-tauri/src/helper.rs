use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};

pub const HELPER_PORT: u16 = 47321;
/// Isolated optional virtual environment directory name for event-research packages
/// (kept separate from `.venv` so `requirements-event.in` never upgrades base `pandas`).
#[allow(dead_code)]
pub const EVENT_VENV_DIR_NAME: &str = ".venv-event";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperStatus {
    pub running: bool,
    pub managed: bool,
    pub port: u16,
    pub data_dir: String,
    pub detail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperPairingInfo {
    pub code: String,
    pub expires_at: u64,
    pub consumed: bool,
    pub locked: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPairingFile {
    code: String,
    expires_at: u64,
    #[serde(default)]
    consumed: bool,
    #[serde(default)]
    locked: bool,
    #[serde(default)]
    pid: Option<u32>,
}

impl RawPairingFile {
    fn into_info(self) -> HelperPairingInfo {
        HelperPairingInfo {
            code: self.code,
            expires_at: self.expires_at,
            consumed: self.consumed,
            locked: self.locked,
        }
    }
}

impl HelperPairingInfo {
    pub fn is_usable(&self, now_ms: u64) -> bool {
        !self.code.is_empty() && !self.consumed && !self.locked && self.expires_at > now_ms
    }
}

struct ManagedHelper {
    child: Child,
    stdin: Option<ChildStdin>,
    data_dir: PathBuf,
}

#[derive(Default)]
pub struct HelperSupervisor {
    inner: Mutex<Option<ManagedHelper>>,
    bootstrap_lock: Mutex<()>,
}

impl Drop for HelperSupervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn xdg_or_default_share() -> Option<PathBuf> {
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local").join("share"))
}

fn candidate_python_paths(
    env_python: Option<&str>,
    xdg_share: Option<&Path>,
    local_data_dir: Option<&Path>,
    resource_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(custom) = env_python.map(str::trim).filter(|value| !value.is_empty()) {
        candidates.push(PathBuf::from(custom));
    }
    if let Some(share) = xdg_share {
        candidates.push(share.join("zterminal-helper/.venv/bin/python"));
    }
    if let Some(local) = local_data_dir {
        candidates.push(local.join("helper/.venv/bin/python"));
        candidates.push(local.join("helper/.venv/Scripts/python.exe"));
    }
    if let Some(res) = resource_dir {
        candidates.push(res.join("helper/.venv/bin/python"));
        candidates.push(res.join("helper/runtime/python.exe"));
    }
    candidates
}

fn candidate_script_paths(
    env_script: Option<&str>,
    resource_dir: Option<&Path>,
    manifest_dir: Option<&Path>,
    current_dir: Option<&Path>,
    xdg_share: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(custom) = env_script.map(str::trim).filter(|value| !value.is_empty()) {
        candidates.push(PathBuf::from(custom));
    }
    if let Some(res) = resource_dir {
        candidates.push(res.join("helper/server.py"));
    }
    if let Some(manifest) = manifest_dir {
        candidates.push(manifest.join("../research/desktop/server.py"));
    }
    if let Some(cwd) = current_dir {
        candidates.push(cwd.join("research/desktop/server.py"));
    }
    if let Some(share) = xdg_share {
        candidates.push(share.join("zterminal-helper/app/server.py"));
    }
    candidates
}

fn first_existing(paths: &[PathBuf]) -> Option<PathBuf> {
    paths.iter().find(|path| path.is_file()).cloned()
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum BootstrapTool {
    Uv(PathBuf),
    Python(PathBuf),
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct BootstrapStep {
    stage: &'static str,
    program: PathBuf,
    args: Vec<String>,
}

fn candidate_uv_paths(home: Option<&Path>) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(h) = home {
        paths.push(h.join(".local/bin/uv"));
        paths.push(h.join(".cargo/bin/uv"));
    }
    paths
}

fn find_in_path(binary: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn python_meets_min_version(path: &Path) -> bool {
    Command::new(path)
        .args([
            "-c",
            "import sys; raise SystemExit(0 if sys.version_info >= (3, 12) else 1)",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn resolve_bootstrap_tool() -> Option<BootstrapTool> {
    if let Some(uv) = find_in_path("uv") {
        return Some(BootstrapTool::Uv(uv));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    if let Some(uv) = first_existing(&candidate_uv_paths(home.as_deref())) {
        return Some(BootstrapTool::Uv(uv));
    }
    for py in ["python3.12", "python3"] {
        if let Some(path) = find_in_path(py) {
            if python_meets_min_version(&path) {
                return Some(BootstrapTool::Python(path));
            }
        }
    }
    None
}

fn ensure_private_dir(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn lock_file_sha256(requirements_lock: &Path) -> Result<String, String> {
    let bytes = std::fs::read(requirements_lock).map_err(|e| e.to_string())?;
    let digest = Sha256::digest(&bytes);
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn venv_marker_path(venv_dir: &Path) -> PathBuf {
    venv_dir.join(".zterminal-lock.sha256")
}

fn is_managed_venv_ready(venv_dir: &Path, requirements_lock: &Path) -> bool {
    let Ok(expected) = lock_file_sha256(requirements_lock) else {
        return false;
    };
    let Ok(actual) = std::fs::read_to_string(venv_marker_path(venv_dir)) else {
        return false;
    };
    actual.trim() == expected
}

fn write_venv_marker(venv_dir: &Path, requirements_lock: &Path) -> Result<(), String> {
    let hash = lock_file_sha256(requirements_lock)?;
    std::fs::write(venv_marker_path(venv_dir), format!("{hash}\n")).map_err(|e| e.to_string())
}

fn open_stderr_log(path: &Path) -> Option<std::fs::File> {
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path).ok()
}

fn read_bounded_stderr_tail(path: &Path) -> String {
    const MAX_TAIL_BYTES: u64 = 2048;
    let Ok(mut file) = std::fs::File::open(path) else {
        return String::new();
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return String::new();
    };
    if len > MAX_TAIL_BYTES && file.seek(SeekFrom::Start(len - MAX_TAIL_BYTES)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return String::new();
    }
    String::from_utf8_lossy(&buf).trim().to_string()
}

fn pairing_file_candidates(
    managed_dir: Option<&Path>,
    local_data: Option<&Path>,
    xdg_share: Option<&Path>,
) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let mut push_unique = |path: PathBuf| {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    };
    if let Some(managed) = managed_dir {
        push_unique(managed.join("pairing.json"));
        if let Some(local) = local_data {
            push_unique(local.join("helper/pairing.json"));
        }
        if let Some(share) = xdg_share {
            push_unique(share.join("zterminal-helper/data/pairing.json"));
        }
    } else {
        if let Some(share) = xdg_share {
            push_unique(share.join("zterminal-helper/data/pairing.json"));
        }
        if let Some(local) = local_data {
            push_unique(local.join("helper/pairing.json"));
        }
    }
    candidates
}

fn pairing_pid_alive(pid: Option<u32>) -> bool {
    #[cfg(target_os = "linux")]
    {
        if let Some(p) = pid {
            return Path::new(&format!("/proc/{p}")).exists();
        }
        true
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        true
    }
}

fn resolve_requirements_lock(script_path: &Path) -> Option<PathBuf> {
    let dir = script_path.parent()?;
    let sibling = dir.join("requirements.lock");
    if sibling.is_file() {
        return Some(sibling);
    }
    let parent_lock = dir.parent()?.join("requirements.lock");
    if parent_lock.is_file() {
        return Some(parent_lock);
    }
    None
}

fn venv_python_path(venv_dir: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        venv_dir.join("Scripts/python.exe")
    }
    #[cfg(not(windows))]
    {
        venv_dir.join("bin/python")
    }
}

fn build_bootstrap_steps(
    tool: &BootstrapTool,
    venv_dir: &Path,
    requirements_lock: &Path,
) -> Vec<BootstrapStep> {
    let venv_str = venv_dir.to_string_lossy().into_owned();
    let lock_str = requirements_lock.to_string_lossy().into_owned();
    let venv_py = venv_python_path(venv_dir);
    let venv_py_str = venv_py.to_string_lossy().into_owned();

    match tool {
        BootstrapTool::Uv(uv_path) => vec![
            BootstrapStep {
                stage: "creating_venv",
                program: uv_path.clone(),
                args: vec![
                    "venv".into(),
                    "--python".into(),
                    "3.12".into(),
                    venv_str,
                    "--allow-existing".into(),
                ],
            },
            BootstrapStep {
                stage: "installing_deps",
                program: uv_path.clone(),
                args: vec![
                    "pip".into(),
                    "install".into(),
                    "--python".into(),
                    venv_py_str,
                    "-r".into(),
                    lock_str,
                ],
            },
        ],
        BootstrapTool::Python(python_path) => vec![
            BootstrapStep {
                stage: "creating_venv",
                program: python_path.clone(),
                args: vec!["-m".into(), "venv".into(), venv_str],
            },
            BootstrapStep {
                stage: "installing_deps",
                program: venv_py,
                args: vec!["-m".into(), "pip".into(), "install".into(), "-r".into(), lock_str],
            },
        ],
    }
}

fn emit_bootstrap_status(app: &tauri::AppHandle, stage: &str, detail: &str) {
    let _ = app.emit(
        "helper-bootstrap-status",
        serde_json::json!({ "stage": stage, "detail": detail }),
    );
}

fn last_non_empty_line(bytes: &[u8]) -> Option<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

fn bootstrap_venv(
    app: &tauri::AppHandle,
    venv_dir: &Path,
    requirements_lock: &Path,
) -> Result<PathBuf, String> {
    let Some(tool) = resolve_bootstrap_tool() else {
        let msg = "Python Helper environment (.venv) is missing and neither `uv` nor Python 3.12+ (`python3-venv`) was found. Install Python 3.12 (python3-venv) or `uv`, then retry.";
        emit_bootstrap_status(app, "failed", msg);
        return Err(msg.into());
    };
    if let Some(parent) = venv_dir.parent() {
        ensure_private_dir(parent)?;
    }
    let steps = build_bootstrap_steps(&tool, venv_dir, requirements_lock);
    for step in steps {
        let detail = if step.stage == "creating_venv" {
            "Preparing isolated Python environment for ZTerminal Helper…"
        } else {
            "Installing locked Python research dependencies…"
        };
        emit_bootstrap_status(app, step.stage, detail);

        let output = Command::new(&step.program)
            .args(&step.args)
            .env_remove("UV_INDEX_URL")
            .env_remove("UV_EXTRA_INDEX_URL")
            .env_remove("PIP_INDEX_URL")
            .env_remove("PIP_EXTRA_INDEX_URL")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| {
                let msg = format!("Failed to run {}: {e}", step.program.display());
                emit_bootstrap_status(app, "failed", &msg);
                msg
            })?;

        if !output.status.success() {
            let reason = last_non_empty_line(&output.stderr)
                .unwrap_or_else(|| format!("exit status {}", output.status));
            let msg = format!(
                "Failed to provision ZTerminal Helper environment ({}): {reason}",
                step.stage
            );
            emit_bootstrap_status(app, "failed", &msg);
            return Err(msg);
        }
    }

    let python = venv_python_path(venv_dir);
    if !python.is_file() {
        let msg = format!(
            "Provisioned ZTerminal Helper environment is missing {}",
            python.display()
        );
        emit_bootstrap_status(app, "failed", &msg);
        return Err(msg);
    }

    write_venv_marker(venv_dir, requirements_lock).map_err(|e| {
        let msg = format!("Failed to record Helper environment marker: {e}");
        emit_bootstrap_status(app, "failed", &msg);
        msg
    })?;

    emit_bootstrap_status(app, "ready", "ZTerminal Helper Python environment ready.");
    Ok(python)
}

fn parse_pairing_file(path: &Path) -> Result<RawPairingFile, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    serde_json::from_str::<RawPairingFile>(&text).map_err(|e| e.to_string())
}

impl HelperSupervisor {
    fn is_port_listening() -> bool {
        let addr = SocketAddr::from(([127, 0, 0, 1], HELPER_PORT));
        TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
    }

    fn resolve_paths(app: &tauri::AppHandle) -> (Option<PathBuf>, Option<PathBuf>, PathBuf) {
        let env_python = std::env::var("ZTERMINAL_HELPER_PYTHON").ok();
        let env_script = std::env::var("ZTERMINAL_HELPER_SCRIPT").ok();
        let xdg_share = xdg_or_default_share();
        let local_data = app.path().app_local_data_dir().ok();
        let resource_dir = app.path().resource_dir().ok();
        let manifest_dir = if cfg!(debug_assertions) {
            Some(Path::new(env!("CARGO_MANIFEST_DIR")))
        } else {
            None
        };
        let current_dir = std::env::current_dir().ok();

        let pythons = candidate_python_paths(
            env_python.as_deref(),
            xdg_share.as_deref(),
            local_data.as_deref(),
            resource_dir.as_deref(),
        );
        let scripts = candidate_script_paths(
            env_script.as_deref(),
            resource_dir.as_deref(),
            manifest_dir,
            current_dir.as_deref(),
            xdg_share.as_deref(),
        );

        let data_dir = local_data
            .map(|dir| dir.join("helper"))
            .or_else(|| xdg_share.map(|share| share.join("zterminal-helper/data")))
            .unwrap_or_else(|| PathBuf::from(".zterminal-helper"));

        (first_existing(&pythons), first_existing(&scripts), data_dir)
    }

    fn check_running_locked(
        guard: &mut Option<ManagedHelper>,
        managed_data_dir: &Path,
    ) -> Option<HelperStatus> {
        if let Some(managed) = guard.as_mut() {
            match managed.child.try_wait() {
                Ok(None) if Self::is_port_listening() => {
                    return Some(HelperStatus {
                        running: true,
                        managed: true,
                        port: HELPER_PORT,
                        data_dir: managed.data_dir.display().to_string(),
                        detail: None,
                    });
                }
                Ok(None) => {
                    // Managed child exists without listening socket; terminate stale instance before respawning.
                    drop(managed.stdin.take());
                    let _ = managed.child.kill();
                    let _ = managed.child.wait();
                    *guard = None;
                }
                Ok(Some(_)) | Err(_) => {
                    *guard = None;
                }
            }
        }

        if Self::is_port_listening() {
            let standalone_data = xdg_or_default_share()
                .map(|share| share.join("zterminal-helper/data"))
                .filter(|dir| dir.join("pairing.json").is_file())
                .unwrap_or_else(|| managed_data_dir.to_path_buf());
            return Some(HelperStatus {
                running: true,
                managed: false,
                port: HELPER_PORT,
                data_dir: standalone_data.display().to_string(),
                detail: Some("Attached to running ZTerminal Helper on 127.0.0.1:47321".into()),
            });
        }
        None
    }

    pub fn ensure_running(&self, app: &tauri::AppHandle) -> Result<HelperStatus, String> {
        let (python_opt, script_opt, managed_data_dir) = Self::resolve_paths(app);
        {
            let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
            if let Some(status) = Self::check_running_locked(&mut guard, &managed_data_dir) {
                return Ok(status);
            }
        }

        let script_path = script_opt
            .ok_or_else(|| "ZTerminal Helper server.py entrypoint was not found.".to_string())?;
        let managed_venv_dir = managed_data_dir.join(".venv");
        let lock_opt = resolve_requirements_lock(&script_path);
        let bootstrap_disabled = std::env::var("ZTERMINAL_HELPER_NO_BOOTSTRAP")
            .map(|v| matches!(v.trim(), "1" | "true" | "TRUE"))
            .unwrap_or(false);

        let needs_bootstrap = match python_opt.as_ref() {
            None => true,
            Some(path) => {
                path.starts_with(&managed_venv_dir)
                    && lock_opt
                        .as_deref()
                        .is_some_and(|lock| !is_managed_venv_ready(&managed_venv_dir, lock))
            }
        };

        let python_path = if needs_bootstrap {
            if bootstrap_disabled {
                let msg = if python_opt.is_some() {
                    "ZTerminal Helper bootstrap is disabled and the managed Python environment is incomplete.".to_string()
                } else {
                    "ZTerminal Python Helper environment (.venv) was not found. Provision Python 3.12 via `uv venv --python 3.12 ~/.local/share/zterminal-helper/.venv && uv pip install --python ~/.local/share/zterminal-helper/.venv/bin/python -r research/desktop/requirements.lock`.".to_string()
                };
                return Err(msg);
            }
            let _boot_guard = self.bootstrap_lock.lock().map_err(|e| e.to_string())?;
            {
                let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
                if let Some(status) = Self::check_running_locked(&mut guard, &managed_data_dir) {
                    return Ok(status);
                }
            }
            let Some(lock_path) = lock_opt.as_deref() else {
                return Err(
                    "ZTerminal Python Helper environment (.venv) and requirements.lock were not found."
                        .to_string(),
                );
            };
            let existing_venv_python = venv_python_path(&managed_venv_dir);
            if existing_venv_python.is_file() && is_managed_venv_ready(&managed_venv_dir, lock_path)
            {
                existing_venv_python
            } else {
                ensure_private_dir(&managed_data_dir)?;
                bootstrap_venv(app, &managed_venv_dir, lock_path)?
            }
        } else {
            python_opt.expect("python_opt is Some when needs_bootstrap is false")
        };

        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        if let Some(status) = Self::check_running_locked(&mut guard, &managed_data_dir) {
            return Ok(status);
        }

        ensure_private_dir(&managed_data_dir)?;
        let stderr_path = managed_data_dir.join("helper-stderr.log");
        let stderr_stdio = open_stderr_log(&stderr_path)
            .map(Stdio::from)
            .unwrap_or_else(Stdio::null);

        let mut command = Command::new(&python_path);
        command
            .arg("-B")
            .arg(&script_path)
            .arg("--launcher")
            .arg("--data-dir")
            .arg(&managed_data_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(stderr_stdio);

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }

        let mut child = command
            .spawn()
            .map_err(|e| format!("Failed to start ZTerminal Helper: {e}"))?;
        let stdin = child.stdin.take();
        let child_pid = child.id();
        let pairing_path = managed_data_dir.join("pairing.json");

        let mut ready = false;
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                let tail = read_bounded_stderr_tail(&stderr_path);
                let suffix = if tail.is_empty() {
                    String::new()
                } else {
                    format!(": {tail}")
                };
                return Err(format!(
                    "ZTerminal Helper exited prematurely with status {status}{suffix}"
                ));
            }
            if Self::is_port_listening() {
                if let Ok(raw) = parse_pairing_file(&pairing_path) {
                    if raw.pid == Some(child_pid) {
                        ready = true;
                        break;
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        if !ready {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            let tail = read_bounded_stderr_tail(&stderr_path);
            let suffix = if tail.is_empty() {
                String::new()
            } else {
                format!(": {tail}")
            };
            return Err(format!(
                "Timed out waiting for ZTerminal Helper on 127.0.0.1:47321{suffix}"
            ));
        }

        let data_dir_str = managed_data_dir.display().to_string();
        *guard = Some(ManagedHelper {
            child,
            stdin,
            data_dir: managed_data_dir,
        });

        Ok(HelperStatus {
            running: true,
            managed: true,
            port: HELPER_PORT,
            data_dir: data_dir_str,
            detail: None,
        })
    }

    pub fn read_pairing_code(
        &self,
        app: &tauri::AppHandle,
    ) -> Result<Option<HelperPairingInfo>, String> {
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        let mut managed_alive = false;
        let mut managed_dir = None;

        if let Some(managed) = guard.as_mut() {
            if matches!(managed.child.try_wait(), Ok(None)) {
                managed_alive = true;
                managed_dir = Some(managed.data_dir.clone());
            } else {
                *guard = None;
            }
        }
        let local_data = app.path().app_local_data_dir().ok();
        let xdg_share = xdg_or_default_share();
        let candidates = pairing_file_candidates(
            managed_dir.as_deref(),
            local_data.as_deref(),
            xdg_share.as_deref(),
        );

        let mut found: Option<(PathBuf, HelperPairingInfo)> = None;
        for path in candidates {
            if !path.is_file() {
                continue;
            }
            if let Ok(raw) = parse_pairing_file(&path) {
                if pairing_pid_alive(raw.pid) {
                    found = Some((path, raw.into_info()));
                    break;
                }
            }
        }

        let Some((pairing_path, initial)) = found else {
            return Ok(None);
        };
        let now = now_ms();
        if initial.is_usable(now) || !managed_alive {
            return Ok(Some(initial));
        }

        if let Some(managed) = guard.as_mut() {
            if pairing_path.parent() == Some(managed.data_dir.as_path()) {
                if let Some(stdin) = managed.stdin.as_mut() {
                    if stdin.write_all(b"new-code\n").is_ok() && stdin.flush().is_ok() {
                        let deadline = Instant::now() + Duration::from_secs(2);
                        while Instant::now() < deadline {
                            if let Ok(updated) = parse_pairing_file(&pairing_path) {
                                let info = updated.into_info();
                                if info.is_usable(now_ms())
                                    && (info.code != initial.code
                                        || initial.consumed
                                        || initial.locked)
                                {
                                    return Ok(Some(info));
                                }
                            }
                            std::thread::sleep(Duration::from_millis(50));
                        }
                    }
                }
            }
        }

        Ok(Some(initial))
    }

    pub fn shutdown(&self) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        let Some(mut managed) = guard.take() else {
            return;
        };
        drop(managed.stdin.take());

        let deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < deadline {
            match managed.child.try_wait() {
                Ok(Some(_)) | Err(_) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            }
        }
        let _ = managed.child.kill();
        let _ = managed.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_python_and_script_candidates_in_priority_order() {
        let python = candidate_python_paths(
            Some("/custom/python"),
            Some(Path::new("/xdg")),
            Some(Path::new("/local")),
            Some(Path::new("/res")),
        );
        assert_eq!(python[0], PathBuf::from("/custom/python"));
        assert_eq!(
            python[1],
            PathBuf::from("/xdg/zterminal-helper/.venv/bin/python")
        );
        assert_eq!(python[2], PathBuf::from("/local/helper/.venv/bin/python"));

        let scripts = candidate_script_paths(
            None,
            Some(Path::new("/res")),
            Some(Path::new("/repo/src-tauri")),
            Some(Path::new("/repo")),
            Some(Path::new("/xdg")),
        );
        assert_eq!(scripts[0], PathBuf::from("/res/helper/server.py"));
        assert_eq!(
            scripts[1],
            PathBuf::from("/repo/src-tauri/../research/desktop/server.py")
        );
        assert_eq!(scripts[2], PathBuf::from("/repo/research/desktop/server.py"));
        assert_eq!(
            scripts[3],
            PathBuf::from("/xdg/zterminal-helper/app/server.py")
        );
    }

    #[test]
    fn parses_pairing_json_and_checks_freshness() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pairing.json");
        std::fs::write(
            &path,
            r#"{"code":"12345678","expiresAt":2000000,"consumed":false,"locked":false,"pid":999}"#,
        )
        .unwrap();

        let parsed = parse_pairing_file(&path).unwrap().into_info();
        assert_eq!(parsed.code, "12345678");
        assert!(parsed.is_usable(1_500_000));
        assert!(!parsed.is_usable(2_000_000));

        let consumed = HelperPairingInfo {
            consumed: true,
            ..parsed.clone()
        };
        assert!(!consumed.is_usable(1_500_000));

        let locked = HelperPairingInfo {
            locked: true,
            ..parsed
        };
        assert!(!locked.is_usable(1_500_000));
    }

    #[test]
    fn resolves_uv_candidates_including_user_local_bin() {
        let candidates = candidate_uv_paths(Some(Path::new("/home/user")));
        assert!(candidates.contains(&PathBuf::from("/home/user/.local/bin/uv")));
        assert!(candidates.contains(&PathBuf::from("/home/user/.cargo/bin/uv")));
    }

    #[test]
    fn resolves_requirements_lock_next_to_or_above_server_py() {
        let dir = tempfile::tempdir().unwrap();

        let bundled = dir.path().join("helper");
        std::fs::create_dir_all(&bundled).unwrap();
        let bundled_server = bundled.join("server.py");
        let bundled_lock = bundled.join("requirements.lock");
        std::fs::write(&bundled_server, "").unwrap();
        std::fs::write(&bundled_lock, "").unwrap();
        assert_eq!(
            resolve_requirements_lock(&bundled_server),
            Some(bundled_lock)
        );

        let standalone = dir.path().join("standalone");
        let app_dir = standalone.join("app");
        std::fs::create_dir_all(&app_dir).unwrap();
        let standalone_server = app_dir.join("server.py");
        let standalone_lock = standalone.join("requirements.lock");
        std::fs::write(&standalone_server, "").unwrap();
        std::fs::write(&standalone_lock, "").unwrap();
        assert_eq!(
            resolve_requirements_lock(&standalone_server),
            Some(standalone_lock)
        );
    }

    #[test]
    fn builds_uv_and_python_bootstrap_plans() {
        let venv = Path::new("/tmp/helper-venv");
        let lock = Path::new("/tmp/helper/requirements.lock");
        let expected_venv_python = venv_python_path(venv);

        let uv_steps = build_bootstrap_steps(&BootstrapTool::Uv(PathBuf::from("/usr/bin/uv")), venv, lock);
        assert_eq!(uv_steps.len(), 2);
        assert_eq!(uv_steps[0].stage, "creating_venv");
        assert_eq!(uv_steps[0].program, PathBuf::from("/usr/bin/uv"));
        assert_eq!(
            uv_steps[0].args,
            vec!["venv", "--python", "3.12", "/tmp/helper-venv", "--allow-existing"]
        );
        assert_eq!(uv_steps[1].stage, "installing_deps");
        assert_eq!(uv_steps[1].program, PathBuf::from("/usr/bin/uv"));
        assert_eq!(
            uv_steps[1].args,
            vec![
                "pip",
                "install",
                "--python",
                expected_venv_python.to_string_lossy().as_ref(),
                "-r",
                "/tmp/helper/requirements.lock",
            ]
        );

        let py_steps = build_bootstrap_steps(&BootstrapTool::Python(PathBuf::from("/usr/bin/python3.12")), venv, lock);
        assert_eq!(py_steps.len(), 2);
        assert_eq!(py_steps[0].stage, "creating_venv");
        assert_eq!(py_steps[0].program, PathBuf::from("/usr/bin/python3.12"));
        assert_eq!(py_steps[0].args, vec!["-m", "venv", "/tmp/helper-venv"]);
        assert_eq!(py_steps[1].stage, "installing_deps");
        assert_eq!(py_steps[1].program, expected_venv_python);
        assert_eq!(
            py_steps[1].args,
            vec!["-m", "pip", "install", "-r", "/tmp/helper/requirements.lock"]
        );
    }

    #[test]
    fn validates_venv_completion_marker_against_lock_sha256() {
        let dir = tempfile::tempdir().unwrap();
        let venv = dir.path().join(".venv");
        let lock = dir.path().join("requirements.lock");
        std::fs::create_dir_all(&venv).unwrap();
        std::fs::write(&lock, "numpy==2.0.0\n").unwrap();

        assert!(!is_managed_venv_ready(&venv, &lock));
        write_venv_marker(&venv, &lock).unwrap();
        assert!(is_managed_venv_ready(&venv, &lock));

        std::fs::write(&lock, "numpy==2.1.0\n").unwrap();
        assert!(!is_managed_venv_ready(&venv, &lock));
    }

    #[test]
    fn orders_pairing_candidates_for_standalone_when_unmanaged() {
        let managed = Path::new("/managed");
        let local = Path::new("/local");
        let xdg = Path::new("/xdg");

        let unmanaged_order = pairing_file_candidates(None, Some(local), Some(xdg));
        assert_eq!(
            unmanaged_order,
            vec![
                PathBuf::from("/xdg/zterminal-helper/data/pairing.json"),
                PathBuf::from("/local/helper/pairing.json"),
            ]
        );

        let managed_order = pairing_file_candidates(Some(managed), Some(local), Some(xdg));
        assert_eq!(managed_order[0], PathBuf::from("/managed/pairing.json"));
        assert!(managed_order.contains(&PathBuf::from("/local/helper/pairing.json")));
        assert!(managed_order.contains(&PathBuf::from("/xdg/zterminal-helper/data/pairing.json")));
    }
}
