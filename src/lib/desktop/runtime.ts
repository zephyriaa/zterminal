import type { WorkspaceRecord } from "@/lib/workspaces/model";
import type { EconomicCalendarResponse } from "@/lib/economic-calendar/types";

const DESKTOP_EXPORT_ENABLED = process.env.NEXT_PUBLIC_DESKTOP_EXPORT === "1";

export const IS_DESKTOP_EXPORT = DESKTOP_EXPORT_ENABLED;

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
  }
}

export function formatDesktopError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return fallback;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function workspaceHref(id: string): string {
  const encoded = encodeURIComponent(id);
  return IS_DESKTOP_EXPORT || isTauriRuntime()
    ? `/workspaces/session?id=${encoded}`
    : `/workspaces/${encoded}`;
}

async function invokeTauri<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export async function openWorkspaceWindow(id: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  await invokeTauri<string>("open_workspace_window", { id });
  return true;
}

export async function focusWorkspacesDashboard(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invokeTauri<boolean>("focus_main_window");
}

export async function openExternalUrl(url: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  await invokeTauri<void>("open_external_url", { url });
  return true;
}

export async function saveExportFile(
  filename: string,
  contents: string,
): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<boolean>("save_export_file", { filename, contents });
}

export async function saveBinaryExportFile(
  filename: string,
  base64Data: string,
): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<boolean>("save_binary_export_file", { filename, base64Data });
}

export interface LocalHelperStatus {
  running: boolean;
  managed: boolean;
  port: number;
  dataDir: string;
  detail?: string | null;
}

export interface LocalHelperPairingInfo {
  code: string;
  expiresAt: number;
  consumed: boolean;
  locked: boolean;
}

export async function ensureLocalHelper(): Promise<LocalHelperStatus | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<LocalHelperStatus>("ensure_local_helper");
}

export async function getHelperPairingCode(): Promise<LocalHelperPairingInfo | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<LocalHelperPairingInfo | null>("get_helper_pairing_code");
}

export async function fetchDeribitGexNative(
  currency: "BTC" | "ETH",
): Promise<{ result: unknown[] } | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<{ result: unknown[] }>("fetch_deribit_gex", { currency });
}

interface MirroredWorkspaceRow {
  id: string;
  ownerId: string | null;
  updatedAtMs: number;
  lastOpenedAtMs: number;
  dirty: boolean;
  cloudRevision: number | null;
  payload: string;
  hash: string;
}

export async function desktopMirrorWrite(record: WorkspaceRecord): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<string>("mirror_workspace_snapshot", {
    record: {
      id: record.snapshot.id,
      ownerId: record.ownerId,
      updatedAtMs: Math.trunc(record.updatedAt),
      lastOpenedAtMs: Math.trunc(record.lastOpenedAt),
      dirty: Boolean(record.dirty),
      cloudRevision: record.cloudRevision,
      payload: JSON.stringify(record),
    },
  });
}

export async function desktopMirrorList(): Promise<WorkspaceRecord[] | null> {
  if (!isTauriRuntime()) return null;
  const rows = await invokeTauri<MirroredWorkspaceRow[]>("list_mirrored_workspaces");
  const records: WorkspaceRecord[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.payload) as WorkspaceRecord;
      if (parsed?.snapshot?.id === row.id) records.push(parsed);
    } catch {
      /* Corrupt rows fail closed in Rust; skip any unparseable JS entry. */
    }
  }
  return records;
}

export async function desktopMirrorDelete(id: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<boolean>("delete_mirrored_workspace", { id });
}

export interface NativeDesktopSession {
  authenticated: boolean;
  sessionId: string;
  scope: string;
  expiresAt: string;
  user: {
    id: string;
    name: string;
    email?: string | null;
    image?: string | null;
  };
}

export function notifyNativeAuthChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("zterminal:native-auth-changed"));
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel("zterminal-native-auth");
      channel.postMessage({ type: "changed" });
      channel.close();
    } catch {
      /* Ignore BroadcastChannel failures in restricted contexts. */
    }
  }
}

export async function startNativeSignIn(): Promise<NativeDesktopSession> {
  return invokeTauri<NativeDesktopSession>("start_native_sign_in");
}

export async function getNativeSession(): Promise<NativeDesktopSession | null> {
  if (!isTauriRuntime()) return null;
  return invokeTauri<NativeDesktopSession | null>("get_native_session");
}

export async function signOutNative(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("sign_out_native");
}

export async function cloudApiRequest<T = unknown>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  return invokeTauri<{ status: number; body: T }>("cloud_api_request", {
    method,
    path,
    ...(body === undefined ? {} : { body }),
  });
}

export type DesktopResizeDirection =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

export async function minimizeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("minimize_window");
}

export async function toggleMaximizeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("maximize_window");
}

export async function closeDesktopWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invokeTauri<void>("close_window");
}

export async function isDesktopWindowMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow().isMaximized();
}

export async function startDesktopWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().startDragging();
}

export async function startDesktopWindowResize(direction: DesktopResizeDirection): Promise<void> {
  if (!isTauriRuntime()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().startResizeDragging(direction);
}

export async function fetchLocalEconomicCalendar(
  from: string,
  to: string,
  refresh = false,
): Promise<EconomicCalendarResponse> {
  return invokeTauri<EconomicCalendarResponse>("fetch_local_economic_calendar", {
    from,
    to,
    refresh,
  });
}
