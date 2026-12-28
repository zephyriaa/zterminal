/** Only return to this application's origin. Never trust callback URL input. */
export function safeAuthRedirect(url: string, baseUrl: string) {
  const base = new URL(baseUrl);
  try {
    const target = new URL(url, base);
    if (target.origin === base.origin && !target.username && !target.password) return target.href;
  } catch { /* Fall back to the workspace chooser on malformed input. */ }
  return new URL("/workspaces", base).href;
}

export function googleIdentityVerified(account: { provider?: string; providerAccountId?: string } | null, profile: unknown) {
  if (!profile || typeof profile !== "object") return false;
  const claims = profile as { sub?: unknown; email?: unknown; email_verified?: unknown };
  return account?.provider === "google" && typeof claims.sub === "string" && claims.sub.length > 0 &&
    account.providerAccountId === claims.sub && typeof claims.email === "string" && claims.email.includes("@") && claims.email_verified === true;
}

/** Fail-closed identity verification across all supported OAuth providers. */
export function oauthIdentityVerified(account: { provider?: string; providerAccountId?: string } | null, profile: unknown) {
  if (!account?.provider || !account.providerAccountId || !profile || typeof profile !== "object") return false;
  if (account.provider === "google") return googleIdentityVerified(account, profile);
  const claims = profile as { id?: unknown; sub?: unknown; email?: unknown; verified?: unknown; email_verified?: unknown };
  const validEmail = typeof claims.email === "string" && claims.email.includes("@");
  if (!validEmail) return false;
  const rawId = claims.id ?? claims.sub;
  const id = typeof rawId === "string" ? rawId : typeof rawId === "number" && Number.isFinite(rawId) ? String(rawId) : null;
  if (!id || id !== account.providerAccountId) return false;
  if (account.provider === "github" || account.provider === "gitlab") return true;
  if (account.provider === "discord") return claims.verified === true || claims.email_verified === true;
  return false;
}

export function authErrorMessage(code: string | null) {
  if (!code) return null;
  if (code === "OAuthAccountNotLinked") return "This email is already linked to another sign-in provider. Use that provider first.";
  if (code === "AccessDenied") return "Sign-in was cancelled or permission was denied.";
  if (code === "OAuthCallback") return "Sign-in could not be verified. Enable cookies and start again from ZTerminal.";
  return "We couldn't complete sign-in. Please try again.";
}

/** Cookie-authenticated mutations require the browser's same-origin boundary. */
export function isSameOriginMutation(request: Request) {
  const origin = request.headers.get("origin");
  return origin === new URL(request.url).origin && request.headers.get("sec-fetch-site") !== "cross-site";
}

/** Native clients call APIs directly without cookies or browser origins. */
export function extractNativeBearerToken(request: Request) {
  if (request.headers.has("origin") || request.headers.has("cookie")) return null;
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "");
  return match ? match[1] : null;
}
