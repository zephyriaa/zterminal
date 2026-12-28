"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { signIn } from "next-auth/react";
import { ArrowRight, Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { authErrorMessage } from "@/lib/auth-policy";
import type { OAuthProviderId } from "@/lib/auth-runtime";

export interface AuthProviderDescriptor {
  id: OAuthProviderId;
  name: string;
  configured: boolean;
}

const DEFAULT_PROVIDERS: AuthProviderDescriptor[] = [
  { id: "google", name: "Google", configured: false },
  { id: "github", name: "GitHub", configured: false },
  { id: "discord", name: "Discord", configured: false },
  { id: "gitlab", name: "GitLab", configured: false },
];

export function ProviderIcon({ id, className = "h-4 w-4 shrink-0" }: { id: OAuthProviderId; className?: string }) {
  if (id === "google") {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
      </svg>
    );
  }
  if (id === "github") {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
      </svg>
    );
  }
  if (id === "discord") {
    return (
      <svg viewBox="0 0 24 24" fill="#7289da" className={className} aria-hidden="true">
        <path d="M20.317 4.37a19.79 19.79 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25.077.077 0 00-.079-.037A19.736 19.736 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 00-.041-.106 13.107 13.107 0 01-1.872-.892.077.077 0 01-.008-.128c.126-.094.252-.192.373-.292a.074.074 0 01.077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 01.078.01c.12.098.246.198.373.292a.077.077 0 01-.006.127 12.299 12.299 0 01-1.873.892.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.839 19.839 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path fill="#E24329" d="m12 21.5 3.68-11.33H8.32L12 21.5z" />
      <path fill="#FC6D26" d="m12 21.5-3.68-11.33H3.16L12 21.5z" />
      <path fill="#FCA326" d="M3.16 10.17 2.04 13.62a.76.76 0 0 0 .28.85L12 21.5 3.16 10.17z" />
      <path fill="#E24329" d="M3.16 10.17h5.16L6.1 3.34a.38.38 0 0 0-.72 0L3.16 10.17z" />
      <path fill="#FC6D26" d="m12 21.5 3.68-11.33h5.16L12 21.5z" />
      <path fill="#FCA326" d="m20.84 10.17 1.12 3.45a.76.76 0 0 1-.28.85L12 21.5l8.84-11.33z" />
      <path fill="#E24329" d="M20.84 10.17h-5.16l2.22-6.83a.38.38 0 0 1 .72 0l2.22 6.83z" />
    </svg>
  );
}

export function SignInCard({
  callbackUrl = "/workspaces",
  mode = "web",
  productName,
  initialProviders,
  errorCode = null,
}: {
  callbackUrl?: string;
  mode?: "web" | "native";
  productName?: string;
  initialProviders?: OAuthProviderId[];
  errorCode?: string | null;
}) {
  const [providers, setProviders] = useState<AuthProviderDescriptor[]>(() =>
    initialProviders
      ? DEFAULT_PROVIDERS.map(p => ({ ...p, configured: initialProviders.includes(p.id) }))
      : DEFAULT_PROVIDERS,
  );
  const [loadingConfig, setLoadingConfig] = useState(!initialProviders);
  const [activeProvider, setActiveProvider] = useState<OAuthProviderId | null>(null);
  const [error, setError] = useState<string | null>(() => authErrorMessage(errorCode));

  useEffect(() => {
    if (initialProviders) return;
    let active = true;
    void fetch("/api/auth/config", { cache: "no-store" })
      .then(async res => ({ ok: res.ok, body: await res.json().catch(() => null) }))
      .then(({ ok, body }) => {
        if (!active) return;
        if (ok && Array.isArray(body?.providers)) {
          setProviders(body.providers as AuthProviderDescriptor[]);
        } else if (ok && body?.enabled && body?.provider) {
          setProviders(DEFAULT_PROVIDERS.map(p => ({ ...p, configured: p.id === body.provider })));
        } else {
          setProviders(DEFAULT_PROVIDERS);
        }
      })
      .catch(() => {
        if (active) setProviders(DEFAULT_PROVIDERS);
      })
      .finally(() => {
        if (active) setLoadingConfig(false);
      });
    return () => { active = false; };
  }, [initialProviders]);

  const enabledProviders = providers.filter(p => p.configured);
  const unconfiguredCount = providers.length - enabledProviders.length;

  const handleSignIn = async (providerId: OAuthProviderId) => {
    setActiveProvider(providerId);
    setError(null);
    try {
      const result = await signIn(providerId, { callbackUrl });
      if (result?.error) {
        setError(authErrorMessage(result.error));
        setActiveProvider(null);
      }
    } catch {
      setError("We couldn't start sign-in. Check your connection and try again.");
      setActiveProvider(null);
    }
  };

  return (
    <section
      className="zt-signin-card w-full max-w-[440px] rounded-2xl border border-[#344b5f] bg-[#18232d]/95 p-7 text-[#f1f5f9] shadow-[0_24px_80px_rgba(4,9,14,0.65)] backdrop-blur-xl"
      aria-labelledby="zt-signin-heading"
    >
      <div className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Image src="/brand/brandmark.svg" width={26} height={23} alt="ZTerminal" unoptimized className="object-contain" />
          <span className="text-[15px] font-semibold tracking-tight text-[#f1f5f9]">ZTerminal</span>
        </div>
        <span className="rounded-full border border-[#9ac7e5]/30 bg-[#538bb2]/15 px-2.5 py-0.5 font-mono text-[9.5px] font-medium uppercase tracking-[0.1em] text-[#9ac7e5]">
          {mode === "native" ? "Desktop link" : "Workspace sync"}
        </span>
      </div>

      <h1 id="zt-signin-heading" className="text-[24px] font-semibold leading-tight tracking-[-0.02em] text-[#f1f5f9]">
        {mode === "native" ? `Connect ${productName ?? "ZTerminal Desktop"}` : "Sign in to ZTerminal"}
      </h1>
      <p className="mt-2 text-[13.5px] leading-relaxed text-[#a6b7c7]">
        Sync named workspaces across devices. Your charts, Python backtests, and historical datasets always stay local on your computer.
      </p>

      {error && (
        <div role="alert" className="mt-5 flex items-start gap-2.5 rounded-lg border border-warn/40 bg-warn/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-warn">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="mt-6 space-y-2.5">
        {loadingConfig ? (
          <div className="flex items-center justify-center gap-2 rounded-lg border border-[#344b5f] bg-[#233341]/55 py-4 text-xs text-[#a6b7c7]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Checking sign-in providers…</span>
          </div>
        ) : enabledProviders.length > 0 ? (
          enabledProviders.map(provider => {
            const isPrimary = provider.id === "google";
            const busy = activeProvider !== null;
            return (
              <button
                key={provider.id}
                type="button"
                disabled={busy}
                onClick={() => void handleSignIn(provider.id)}
                className={
                  isPrimary
                    ? "flex w-full items-center justify-center gap-2.5 rounded-lg border border-[#9ac7e5]/50 bg-[#9ac7e5] px-4 py-2.5 text-[13px] font-semibold text-[#142532] shadow-sm transition-[background-color,transform] duration-150 hover:bg-[#b4d7ee] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a4cfe8] disabled:opacity-60"
                    : "flex w-full items-center justify-center gap-2.5 rounded-lg border border-[#344b5f] bg-[#233341]/70 px-4 py-2.5 text-[13px] font-medium text-[#f1f5f9] transition-[background-color,border-color,transform] duration-150 hover:border-[#9ac7e5]/50 hover:bg-[#233341] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a4cfe8] disabled:opacity-60"
                }
              >
                {activeProvider === provider.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ProviderIcon id={provider.id} />
                )}
                <span>{activeProvider === provider.id ? `Connecting to ${provider.name}…` : `Continue with ${provider.name}`}</span>
              </button>
            );
          })
        ) : (
          <div className="rounded-lg border border-[#344b5f] bg-[#233341]/45 p-4 text-[12px] leading-relaxed text-[#a6b7c7]">
            <p className="font-medium text-[#f1f5f9]">Cloud sign-in is not configured on this host.</p>
            <p className="mt-1">Supported OAuth providers (Google, GitHub, Discord, GitLab) activate automatically once their client credentials, session secret, and PostgreSQL database are configured. Local charting and Python research work offline without an account.</p>
          </div>
        )}
        {enabledProviders.length > 0 && unconfiguredCount > 0 && (
          <p className="pt-1 text-center text-[11px] text-[#a6b7c7]">
            {unconfiguredCount} additional OAuth {unconfiguredCount === 1 ? "provider is" : "providers are"} available when configured by the host.
          </p>
        )}
      </div>

      <div className="mt-6 flex items-center gap-2 border-t border-[#344b5f]/65 pt-4 text-[11px] text-[#a6b7c7]">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-pos" />
        <span>Research identity only · No broker or trading permissions · Revoke anytime</span>
      </div>

      <div className="mt-4">
        {mode === "native" ? (
          <p className="text-center text-[12px] text-[#a6b7c7]">
            You can close this tab and continue offline in the desktop app.
          </p>
        ) : (
          <Link
            href="/workspaces"
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#344b5f] bg-transparent px-4 py-2 text-[12.5px] font-medium text-[#c4d2de] transition-[background-color,border-color,color] duration-150 hover:border-[#9ac7e5]/45 hover:bg-[#233341]/60 hover:text-[#f1f5f9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a4cfe8]"
          >
            Continue offline without signing in
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
    </section>
  );
}
