"use client";
import { useCloudSyncStatus } from "@/stores/cloud-sync-status";

import { useEffect, useRef, useState } from "react";
import { signIn, signOut, useSession } from "next-auth/react";
import { authErrorMessage } from "@/lib/auth-policy";
import type { OAuthProviderId } from "@/lib/auth-runtime";
import { ProviderIcon, type AuthProviderDescriptor } from "@/components/auth/sign-in-card";
import { useAuthHealth } from "@/components/auth/session-provider";
import {
  Camera,
  Check,
  Cloud,
  CloudOff,
  Database,
  Edit2,
  Image as ImageIcon,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  cloudApiRequest,
  formatDesktopError,
  isTauriRuntime,
  notifyNativeAuthChanged,
  signOutNative,
  startNativeSignIn,
} from "@/lib/desktop/runtime";

// Curated institutional quantitative avatar presets (encoded SVG data URIs)
export const INSTITUTIONAL_AVATAR_PRESETS = [
  {
    id: "quant-teal",
    label: "Quant",
    url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Cdefs%3E%3ClinearGradient id='g1' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%2306b6d4'/%3E%3Cstop offset='100%25' stop-color='%233b82f6'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='100' height='100' rx='50' fill='%230b1329'/%3E%3Ccircle cx='50' cy='50' r='40' fill='none' stroke='url(%23g1)' stroke-width='4' stroke-dasharray='6 3'/%3E%3Ccircle cx='50' cy='50' r='24' fill='url(%23g1)' opacity='0.85'/%3E%3Ctext x='50' y='57' font-family='monospace' font-size='20' font-weight='bold' fill='%23ffffff' text-anchor='middle'%3EQT%3C/text%3E%3C/svg%3E",
  },
  {
    id: "alpha-gold",
    label: "Alpha",
    url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Cdefs%3E%3ClinearGradient id='g2' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%23f59e0b'/%3E%3Cstop offset='100%25' stop-color='%23ef4444'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='100' height='100' rx='50' fill='%231c150c'/%3E%3Cpolygon points='50,18 78,74 22,74' fill='none' stroke='url(%23g2)' stroke-width='4'/%3E%3Ccircle cx='50' cy='52' r='12' fill='url(%23g2)'/%3E%3Ctext x='50' y='56' font-family='sans-serif' font-size='14' font-weight='bold' fill='%23000' text-anchor='middle'%3E%CE%B1%3C/text%3E%3C/svg%3E",
  },
  {
    id: "cyber-matrix",
    label: "Matrix",
    url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Cdefs%3E%3ClinearGradient id='g3' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%2310b981'/%3E%3Cstop offset='100%25' stop-color='%23059669'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='100' height='100' rx='50' fill='%23051a14'/%3E%3Crect x='28' y='28' width='44' height='44' rx='8' fill='none' stroke='url(%23g3)' stroke-width='4'/%3E%3Cpath d='M38 50 L46 58 L62 42' fill='none' stroke='%2334d399' stroke-width='4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E",
  },
  {
    id: "deep-neural",
    label: "Neural",
    url: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Cdefs%3E%3ClinearGradient id='g4' x1='0%25' y1='0%25' x2='100%25' y2='100%25'%3E%3Cstop offset='0%25' stop-color='%238b5cf6'/%3E%3Cstop offset='100%25' stop-color='%23ec4899'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='100' height='100' rx='50' fill='%231a0b2e'/%3E%3Ccircle cx='35' cy='35' r='10' fill='url(%23g4)'/%3E%3Ccircle cx='65' cy='35' r='10' fill='url(%23g4)'/%3E%3Ccircle cx='50' cy='68' r='12' fill='url(%23g4)'/%3E%3Cline x1='35' y1='35' x2='50' y2='68' stroke='%23a78bfa' stroke-width='3'/%3E%3Cline x1='65' y1='35' x2='50' y2='68' stroke='%23a78bfa' stroke-width='3'/%3E%3Cline x1='35' y1='35' x2='65' y2='35' stroke='%23a78bfa' stroke-width='3'/%3E%3C/svg%3E",
  },
];

export function AccountPanel({
  symbol,
  provider,
  dataStatus,
  onClose,
}: {
  symbol: string;
  provider?: string;
  dataStatus: string;
  onClose: () => void;
}) {
  const { data: session, status, update: updateSession } = useSession();
  const health = useAuthHealth();
  const syncStatus = useCloudSyncStatus(state => state.status);
  const [signingIn, setSigningIn] = useState(false);
  const [signingInProvider, setSigningInProvider] = useState<OAuthProviderId | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [googleSignInAvailable, setGoogleSignInAvailable] = useState<boolean | null>(null);
  const [configuredProviders, setConfiguredProviders] = useState<AuthProviderDescriptor[]>([]);
  const [authError, setAuthError] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const urlParams = new URLSearchParams(window.location.search);
    const err = urlParams.get("error");
    if (!err) return null;
    return authErrorMessage(err);
  });

  // Profile Edit State
  const [isEditing, setIsEditing] = useState(false);
  const [nameInput, setNameInput] = useState("");
  const [imageInput, setImageInput] = useState("");
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [profileSuccessMsg, setProfileSuccessMsg] = useState<string | null>(null);
  const [profileErrorMsg, setProfileErrorMsg] = useState<string | null>(null);
  const [uploadMode, setUploadMode] = useState<"preset" | "upload" | "url">("preset");

  const panelRef = useRef<HTMLElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleStartEditing = () => {
    setNameInput(session?.user?.name || "");
    setImageInput(session?.user?.image || "");
    setProfileErrorMsg(null);
    setProfileSuccessMsg(null);
    setIsEditing(true);
  };

  // Handle closing on escape / outside click
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest(".zt-research-account")) return;
      if (!panelRef.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  useEffect(() => {
    if (isTauriRuntime()) {
      setGoogleSignInAvailable(true);
      setConfiguredProviders([{ id: "google", name: "Google", configured: true }]);
      return;
    }
    let active = true;
    void fetch("/api/auth/config", { cache: "no-store" })
      .then(async (response) => ({ response, body: await response.json().catch(() => null) }))
      .then(({ response, body }) => {
        if (!active) return;
        const enabled = Boolean(response.ok && body?.enabled);
        setGoogleSignInAvailable(enabled);
        if (response.ok && Array.isArray(body?.providers)) {
          setConfiguredProviders((body.providers as AuthProviderDescriptor[]).filter(p => p.configured));
        } else if (enabled && body?.provider) {
          setConfiguredProviders([{ id: body.provider as OAuthProviderId, name: String(body.provider), configured: true }]);
        } else {
          setConfiguredProviders([]);
        }
      })
      .catch(() => {
        if (active) {
          setGoogleSignInAvailable(false);
          setConfiguredProviders([]);
        }
      });
    return () => { active = false; };
  }, []);

  const handleOAuthSignIn = async (providerId: OAuthProviderId = "google") => {
    if (isTauriRuntime()) {
      setSigningIn(true);
      setSigningInProvider(providerId);
      setAuthError(null);
      try {
        await startNativeSignIn();
        notifyNativeAuthChanged();
        await updateSession();
      } catch (err) {
        setAuthError(formatDesktopError(err, "We couldn't start desktop sign-in. Please try again."));
      } finally {
        setSigningIn(false);
        setSigningInProvider(null);
      }
      return;
    }
    if (!googleSignInAvailable) {
      setAuthError("Cloud identity is not configured for this deployment. Your local research remains available on this device.");
      return;
    }
    setSigningIn(true);
    setSigningInProvider(providerId);
    setAuthError(null);
    try {
      const result = await signIn(providerId, { callbackUrl: window.location.pathname.startsWith("/workspaces/") ? window.location.pathname : "/workspaces" });
      if (result?.error) throw new Error(result.error);
    } catch {
      setAuthError("We couldn't start sign-in. Please try again.");
      setSigningIn(false);
      setSigningInProvider(null);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true); setAuthError(null);
    try {
      if (isTauriRuntime()) {
        await signOutNative();
        notifyNativeAuthChanged();
        await updateSession();
        return;
      }
      await signOut({ callbackUrl: "/workspaces", redirect: false });
      const remaining = await updateSession();
      if (remaining) setAuthError("Sign-out could not be completed. Please try again.");
    } catch { setAuthError("Sign-out is temporarily unavailable. Please try again."); }
    finally { setSigningOut(false); }
  };

  const handleImageFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 500 * 1024) {
      setProfileErrorMsg("Image size exceeds 500KB limit. Please choose a smaller image.");
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImageInput(reader.result);
        setProfileErrorMsg(null);
      }
    };
    reader.onerror = () => {
      setProfileErrorMsg("Failed to read selected image file.");
    };
    reader.readAsDataURL(file);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProfile(true);
    setProfileSuccessMsg(null);
    setProfileErrorMsg(null);

    try {
      const trimmedName = nameInput.trim();
      const trimmedImage = imageInput.trim();

      if (isTauriRuntime()) {
        const res = await cloudApiRequest<{ message?: string; errors?: Array<{ message?: string }> }>(
          "PATCH",
          "/api/user/profile",
          {
            name: trimmedName || undefined,
            image: trimmedImage || null,
          },
        );
        if (res.status < 200 || res.status >= 300) {
          throw new Error(res.body?.message || res.body?.errors?.[0]?.message || "Failed to update profile");
        }
        await updateSession();
        setProfileSuccessMsg("Profile updated successfully");
        setTimeout(() => {
          setProfileSuccessMsg(null);
          setIsEditing(false);
        }, 1400);
        return;
      }

      const response = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName || undefined,
          image: trimmedImage || null,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || data.errors?.[0]?.message || "Failed to update profile");
      }

      // The server session callback re-reads the adapter user record.
      await updateSession();

      setProfileSuccessMsg("Profile updated successfully");
      setTimeout(() => {
        setProfileSuccessMsg(null);
        setIsEditing(false);
      }, 1400);
    } catch (err) {
      setProfileErrorMsg(err instanceof Error ? err.message : "Error saving profile");
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleResetToGoogleImage = () => {
    setImageInput("https://lh3.googleusercontent.com/a/default-user=s96-c");
  };

  const authenticated = status === "authenticated" && Boolean(session?.user?.email || (session?.user as { id?: string } | undefined)?.id);
  const displayName = session?.user?.name || session?.user?.email || "Research workspace";
  const userImage = session?.user?.image;

  if (health.phase === "error") return <section ref={panelRef} className="zt-account-panel" role="alert" aria-label="Session verification unavailable"><p className="p-4 text-xs">Your session could not be verified. Check your connection and try again.</p><button type="button" className="px-4 pb-4 text-xs" onClick={() => void health.retry()}>Retry session verification</button></section>;
  if (status === "loading") return <section ref={panelRef} className="zt-account-panel" aria-busy="true" aria-label="Loading account"><p className="p-4 text-xs text-muted-foreground">Checking your session…</p></section>;

  return (
    <section
      ref={panelRef}
      className="zt-account-panel zt-account-panel-auth max-h-[85vh] overflow-y-auto"
      aria-label="Research account and cloud workspace"
    >
      <header className="sticky top-0 z-10 bg-panel/95 backdrop-blur-sm border-b border-border/60">
        <div>
          <span>ZT RESEARCH IDENTITY</span>
          <h2>{authenticated ? "Quantitative Profile" : "Save Your Research"}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Close account information">
          <X />
        </button>
      </header>

      {authError && (
        <div className="m-3 p-2.5 rounded border border-warn/40 bg-warn/10 text-warn text-[10.5px] leading-relaxed flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1">
            <b className="block font-semibold">Sign-In Notice</b>
            <span>{authError}</span>
          </div>
        </div>
      )}

      {authenticated ? (
        <div className="p-3 border-b border-border/70 bg-gradient-to-r from-accent/10 via-surface/40 to-transparent">
          {!isEditing ? (
            <div>
              <div className="flex items-center gap-3">
                <div className="relative group shrink-0">
                  {userImage ? (
                    <img
                      src={userImage}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-11 h-11 rounded-full border-2 border-accent/60 object-cover shadow-sm bg-surface"
                    />
                  ) : (
                    <div className="w-11 h-11 rounded-full border-2 border-accent/60 bg-surface grid place-items-center text-accent font-bold text-sm">
                      {displayName[0]?.toUpperCase() || <UserRound className="w-5 h-5" />}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleStartEditing}
                    className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-accent text-accent-foreground grid place-items-center shadow hover:scale-110 transition-transform"
                    title="Change profile picture"
                  >
                    <Camera className="w-2.5 h-2.5" />
                  </button>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <b className="truncate text-xs font-semibold text-foreground tracking-tight">{displayName}</b>
                    <span className="inline-flex items-center px-1.5 py-0.2 text-[9px] rounded-full bg-pos/15 text-pos border border-pos/30 font-mono">
                      Verified
                    </span>
                  </div>
                  <p className="truncate text-[10.5px] text-muted-foreground font-mono mt-0.5">{session?.user?.email}</p>
                </div>

                <button
                  type="button"
                  className="zt-account-signout"
                  disabled={signingOut}
                  onClick={() => void handleSignOut()}
                  title="Sign out of Google"
                >
                  <LogOut />
                </button>
              </div>

              <div className="mt-3 flex items-center justify-between pt-2 border-t border-border/40">
                <button
                  type="button"
                  onClick={handleStartEditing}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-medium rounded border border-border hover:border-accent/60 hover:text-accent transition-colors text-muted-foreground bg-surface/60"
                >
                  <Edit2 className="w-3 h-3" />
                  Edit Profile & Avatar
                </button>
                <span className="text-[9.5px] font-mono text-muted-foreground/80">Cloud identity active</span>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSaveProfile} className="space-y-3">
              <div className="flex items-center justify-between pb-1 border-b border-border/50">
                <span className="text-[11px] font-semibold text-foreground flex items-center gap-1.5">
                  <Edit2 className="w-3.5 h-3.5 text-accent" />
                  Update Profile Details
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setProfileErrorMsg(null);
                    setProfileSuccessMsg(null);
                  }}
                  className="text-[10px] text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
              </div>

              {profileErrorMsg && (
                <div className="p-2 text-[10px] rounded bg-neg/10 border border-neg/30 text-neg">
                  {profileErrorMsg}
                </div>
              )}
              {profileSuccessMsg && (
                <div className="p-2 text-[10px] rounded bg-pos/10 border border-pos/30 text-pos flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5" />
                  {profileSuccessMsg}
                </div>
              )}

              {/* Display Name Field */}
              <div className="space-y-1">
                <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider block">
                  Display Name
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="Your Name / Quantitative Analyst"
                  maxLength={80}
                  className="w-full px-2.5 py-1.5 text-xs font-medium rounded bg-surface border border-border text-foreground focus:outline-none focus:border-accent"
                />
              </div>

              {/* Avatar Selector Section */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wider">
                    Profile Picture / Avatar
                  </label>
                  <div className="flex items-center gap-1 text-[9px]">
                    <button
                      type="button"
                      onClick={() => setUploadMode("preset")}
                      className={cn(
                        "px-1.5 py-0.5 rounded transition-colors",
                        uploadMode === "preset" ? "bg-accent text-accent-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Presets
                    </button>
                    <button
                      type="button"
                      onClick={() => setUploadMode("upload")}
                      className={cn(
                        "px-1.5 py-0.5 rounded transition-colors",
                        uploadMode === "upload" ? "bg-accent text-accent-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      Upload
                    </button>
                    <button
                      type="button"
                      onClick={() => setUploadMode("url")}
                      className={cn(
                        "px-1.5 py-0.5 rounded transition-colors",
                        uploadMode === "url" ? "bg-accent text-accent-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      URL
                    </button>
                  </div>
                </div>

                {/* Avatar Preview */}
                <div className="flex items-center gap-3 p-2 rounded bg-surface/80 border border-border/60">
                  <div className="relative shrink-0">
                    {imageInput ? (
                      <img
                        src={imageInput}
                        alt="Preview"
                        className="w-12 h-12 rounded-full border border-accent/70 object-cover shadow bg-background"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-full border border-border bg-background grid place-items-center text-muted-foreground">
                        <UserRound className="w-6 h-6" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 text-[10px] text-muted-foreground">
                    <p className="font-semibold text-foreground">Avatar Live Preview</p>
                    <p className="truncate mt-0.5">Select a preset badge, upload a custom picture, or link an image.</p>
                  </div>
                </div>

                {/* Mode 1: Presets */}
                {uploadMode === "preset" && (
                  <div className="space-y-1.5">
                    <span className="text-[9.5px] text-muted-foreground block">Institutional Quant Presets:</span>
                    <div className="grid grid-cols-4 gap-2">
                      {INSTITUTIONAL_AVATAR_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setImageInput(preset.url)}
                          className={cn(
                            "flex flex-col items-center gap-1 p-1.5 rounded border transition-all hover:border-accent/80 hover:bg-accent/5",
                            imageInput === preset.url ? "border-accent bg-accent/15 ring-1 ring-accent" : "border-border/60 bg-surface/50"
                          )}
                        >
                          <img src={preset.url} alt={preset.label} className="w-7 h-7 rounded-full" />
                          <span className="text-[9px] font-mono text-muted-foreground">{preset.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Mode 2: File Upload */}
                {uploadMode === "upload" && (
                  <div className="space-y-2">
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={handleImageFileUpload}
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full py-2.5 px-3 rounded border border-dashed border-border/80 hover:border-accent/80 hover:bg-accent/5 transition-all text-[11px] font-medium flex items-center justify-center gap-2 text-foreground"
                    >
                      <Upload className="w-3.5 h-3.5 text-accent" />
                      Choose Image File (max 500KB)
                    </button>
                  </div>
                )}

                {/* Mode 3: Image URL */}
                {uploadMode === "url" && (
                  <div className="space-y-1">
                    <input
                      type="url"
                      value={imageInput}
                      onChange={(e) => setImageInput(e.target.value)}
                      placeholder="https://example.com/avatar.jpg"
                      className="w-full px-2.5 py-1.5 text-[11px] font-mono rounded bg-surface border border-border text-foreground focus:outline-none focus:border-accent"
                    />
                  </div>
                )}

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={handleResetToGoogleImage}
                    className="text-[9.5px] text-muted-foreground hover:text-accent flex items-center gap-1 transition-colors"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    Reset to Google Photo
                  </button>
                </div>
              </div>

              {/* Submit Buttons */}
              <div className="flex items-center gap-2 pt-2">
                <button
                  type="submit"
                  disabled={isSavingProfile}
                  className="flex-1 py-1.5 px-3 rounded bg-accent text-accent-foreground text-[11px] font-semibold flex items-center justify-center gap-1.5 hover:opacity-95 transition-opacity disabled:opacity-50"
                >
                  {isSavingProfile ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    <>
                      <Check className="w-3 h-3" />
                      Save Profile
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  disabled={isSavingProfile}
                  className="py-1.5 px-3 rounded border border-border text-muted-foreground text-[11px] hover:text-foreground"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      ) : (
        /* Unauthenticated: Multi-Provider OAuth Sign-In */
        <div className="zt-account-signin-card p-4 space-y-3">
          <div>
            <b className="text-xs font-semibold text-foreground">Connect ZTerminal Account</b>
            <p className="text-[10px] text-muted-foreground mt-0.5 leading-relaxed">
              Sign in with a verified OAuth identity to sync named workspaces across devices. Local charts and Python backtests stay on this computer.
            </p>
          </div>

          <div className="w-full space-y-2 pt-1">
            {googleSignInAvailable === false ? (
              <div className="rounded border border-border bg-surface/60 p-3 text-[10px] leading-relaxed text-muted-foreground">
                Cloud identity and synchronization are unavailable until this deployment has an OAuth provider (Google, GitHub, Discord, or GitLab), a session secret, and PostgreSQL configured. Local research remains on this device.
              </div>
            ) : isTauriRuntime() ? (
              <button
                type="button"
                className="w-full py-2.5 px-4 rounded bg-white hover:bg-slate-100 text-slate-900 border border-slate-300 font-medium text-xs shadow-sm flex items-center justify-center gap-2 transition-all disabled:opacity-60 disabled:cursor-not-allowed hover:shadow"
                disabled={signingIn}
                onClick={() => void handleOAuthSignIn("google")}
              >
                {signingIn ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
                    <span>Opening browser sign-in…</span>
                  </>
                ) : (
                  <>
                    <LogIn className="w-4 h-4 text-slate-700" />
                    <span className="tracking-tight">Sign in via browser</span>
                  </>
                )}
              </button>
            ) : (
              (configuredProviders.length ? configuredProviders : [{ id: "google" as OAuthProviderId, name: "Google", configured: true }]).map(provider => {
                const isPrimary = provider.id === "google";
                return (
                  <button
                    key={provider.id}
                    type="button"
                    className={cn(
                      "w-full py-2 px-4 rounded font-medium text-xs flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60 disabled:cursor-not-allowed",
                      isPrimary
                        ? "bg-white hover:bg-slate-100 text-slate-900 border border-slate-300 shadow-sm"
                        : "bg-surface hover:bg-hover text-foreground border border-border",
                    )}
                    disabled={signingIn || googleSignInAvailable !== true}
                    onClick={() => void handleOAuthSignIn(provider.id)}
                  >
                    {signingInProvider === provider.id ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ProviderIcon id={provider.id} />
                    )}
                    <span className="tracking-tight">
                      {signingInProvider === provider.id ? `Connecting to ${provider.name}…` : `Continue with ${provider.name}`}
                    </span>
                  </button>
                );
              })
            )}
            {googleSignInAvailable !== false && (
              <p className="text-[9.5px] text-center text-muted-foreground mt-2">
                {isTauriRuntime() ? "Choose Google, GitHub, Discord, or GitLab in your browser." : <>Verified OAuth only · <a href="/sign-in" className="underline underline-offset-2 hover:text-foreground">Open full sign-in page</a></>}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Account Facts */}
      <div className="zt-account-facts">
        <div>
          <span>Permission scope</span>
          <b>
            <ShieldCheck />
            Research only
          </b>
        </div>
        <div>
          <span>Active provider</span>
          <b>
            <Database />
            {provider?.toUpperCase() ?? "Awaiting provider"}
          </b>
        </div>
        <div>
          <span>Selected market</span>
          <b>{symbol}</b>
        </div>
        <div>
          <span>Feed state</span>
          <b className={cn(dataStatus === "LIVE" && "is-live")}>{dataStatus}</b>
        </div>
        <div>
          <span>Cloud workspace</span>
          <b className={authenticated ? "text-pos font-semibold" : ""}>
            {authenticated ? <Cloud className="text-pos" /> : <CloudOff />}
            {authenticated ? syncStatus : "Local until sign-in"}
          </b>
        </div>
      </div>

      <div className="zt-account-not-connected">
        <b>{authenticated ? "Verified OAuth Account" : "No trading account connected"}</b>
        <p>
          {authenticated
            ? "Your identity is authenticated via a verified OAuth provider. Named workspaces can sync across devices; no broker, order, or execution authority is attached."
            : "OAuth sign-in is used only for workspace identity and synchronization. It never grants brokerage, balance, position, or order permissions."}
        </p>
      </div>
    </section>
  );
}
