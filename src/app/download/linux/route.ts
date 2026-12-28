import { NextResponse } from "next/server";

import { resolveLinuxRelease } from "@/lib/releases/linux-release";

export const dynamic = "force-dynamic";

export function GET() {
  const resolution = resolveLinuxRelease();
  if (!resolution.available) {
    const response = NextResponse.json(
      {
        available: false,
        reason: resolution.reason,
        message: "A public Linux desktop preview release is not configured yet.",
      },
      { status: 503 },
    );
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Content-Type-Options", "nosniff");
    return response;
  }

  const response = NextResponse.redirect(new URL(resolution.release.package_url), 302);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
