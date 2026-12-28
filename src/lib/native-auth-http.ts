import { getServerSession } from "next-auth";
import { authOptions } from "./auth";
import { resolveAuthRuntime } from "./auth-runtime";
import { sessionAvailabilityProbe } from "./auth-session";
import { isSameOriginMutation } from "./auth-policy";

export const nativeHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" };
export const nativeEnabled = () => resolveAuthRuntime().authConfigured && process.env.ZTERMINAL_NATIVE_AUTH_ENABLED === "1";
export function nativeAvailable(request: Request) {
  if (!nativeEnabled() || new URL(request.url).origin !== resolveAuthRuntime().siteUrl?.replace(/\/$/, "")) throw new Error("Native identity unavailable");
}
export async function nativeBrowserSession(request: Request, mutation = false) {
  nativeAvailable(request);
  if (mutation && !isSameOriginMutation(request)) throw new Error("Invalid origin");
  const probe = sessionAvailabilityProbe(authOptions);
  const session = await getServerSession(probe.options);
  if (probe.failed()) throw new Error("Identity storage unavailable");
  const id = (session?.user as { id?: string } | undefined)?.id;
  return id && session && Date.parse(session.expires) > Date.now() ? { id, name: session.user?.name ?? "ZTerminal account" } : null;
}
export async function nativeBody(request: Request) {
  if (Number(request.headers.get("content-length")) > 4096) throw new Error("Request too large");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing request");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength;
      if (size > 4096) throw new Error("Request too large"); chunks.push(value); }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks).toString("utf-8");
}
export function nativeServerClient(request: Request) {
  nativeAvailable(request);
  // Browser cookie sessions and CORS never grant access to the native token boundary.
  if (request.headers.has("origin") || request.headers.has("cookie")) throw new Error("Native client required");
}
export function nativeResponse(value: unknown, status = 200) { return Response.json(value, { status, headers: nativeHeaders }); }
export function nativeFailure(status = 400) { return nativeResponse({ error: status === 503 ? "temporarily_unavailable" : "invalid_grant", message: "Sign-in could not be verified. Start again or continue offline." }, status); }
export const escapeNativeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export function nativeHtml(content: string, formAction = "'self'") {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`;
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ZTerminal · Desktop connection</title><style>*{box-sizing:border-box}body{color-scheme:dark;background:radial-gradient(ellipse 68% 46% at 50% -10%,rgba(139,112,218,.2),transparent 68%),#090a10;color:#f0eff5;font:15px/1.6 system-ui,-apple-system,sans-serif;margin:0;padding:32px;min-height:100vh;display:grid;place-items:center}main{width:100%;max-width:460px;padding:32px;border:1px solid rgba(255,255,255,.09);border-radius:16px;background:rgba(14,15,23,.95);box-shadow:0 24px 80px rgba(0,0,0,.65)}h1{margin:0 0 12px;font-size:22px;letter-spacing:-.02em}p{margin:0 0 16px;color:#b2abc4}form{display:flex;flex-wrap:wrap;gap:10px;margin:20px 0}button,a{font:inherit;font-size:13px;font-weight:600}button{padding:10px 18px;border:1px solid rgba(255,255,255,.12);border-radius:8px;background:rgba(255,255,255,.05);color:#f0eff5;cursor:pointer}button[value="approve"]{background:linear-gradient(180deg,#c1aef0,#a78fe0);border-color:rgba(215,200,252,.5);color:#140d24}button:focus-visible,a:focus-visible{outline:2px solid #b5a2e8;outline-offset:3px}a{color:#c9b6f5;text-decoration:none}a:hover{text-decoration:underline}</style><main>${content}</main></html>`, { headers: { ...nativeHeaders, "Content-Security-Policy": csp, "Content-Type": "text/html; charset=utf-8" } });
}
