"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { signOut, useSession } from "next-auth/react";
import { LogIn, LogOut, RefreshCw, UserRound } from "lucide-react";
import { useAuthHealth } from "@/components/auth/session-provider";
import { authErrorMessage } from "@/lib/auth-policy";
import { formatDesktopError, isTauriRuntime, notifyNativeAuthChanged, signOutNative, startNativeSignIn } from "@/lib/desktop/runtime";

export function WorkspaceAccount() {
  const { data: session, status, update } = useSession(), health = useAuthHealth();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { setError(authErrorMessage(new URLSearchParams(window.location.search).get("error")) ?? ""); }, []);
  const act = async (signin: boolean) => {
    setBusy(true); setError("");
    try {
      if (isTauriRuntime()) {
        if (signin) await startNativeSignIn();
        else await signOutNative();
        notifyNativeAuthChanged();
        await update();
        return;
      }
      if (!signin) { await signOut({ redirect: false, callbackUrl: "/workspaces" }); await update(); }
    } catch (err) {
      setError(isTauriRuntime() ? formatDesktopError(err, "Account connection failed. Try again; local workspaces remain available.") : "Account connection failed. Try again; local workspaces remain available.");
    }
    finally { setBusy(false); }
  };
  return <div className="ws-account">
    {health.phase === "error" ? <button onClick={() => void health.retry()}><RefreshCw size={16} />Retry account</button> : status === "authenticated" ? <details><summary><UserRound size={16} />{session?.user?.name ?? "Account"}</summary><div className="ws-account-menu"><span>{session?.user?.email ?? "Desktop account"}</span><button disabled={busy} onClick={() => void act(false)}><LogOut size={15} />Sign out</button></div></details> : <Link href="/sign-in" aria-disabled={busy || status === "loading"} onClick={e => { if (busy || status === "loading") { e.preventDefault(); return; } if (isTauriRuntime()) { e.preventDefault(); void act(true); } }}><LogIn size={16} />{status === "loading" ? "Checking account…" : "Sign in"}</Link>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
