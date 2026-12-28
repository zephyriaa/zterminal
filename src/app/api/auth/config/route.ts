import { NextResponse } from "next/server";
import { authConfigurationMissing, cloudSyncConfigured, configuredAuthProviders } from "@/lib/auth";
import { OAUTH_PROVIDER_META } from "@/lib/auth-runtime";

/** Public capability disclosure only. It never exposes configuration values. */
export function GET() {
  const providers = OAUTH_PROVIDER_META.map(meta => ({
    id: meta.id,
    name: meta.name,
    configured: configuredAuthProviders.includes(meta.id),
  }));
  return NextResponse.json(
    {
      enabled: cloudSyncConfigured,
      provider: configuredAuthProviders[0] ?? null,
      providers,
      unavailableReason: cloudSyncConfigured ? null : "Cloud identity is not configured for this deployment.",
      missing: cloudSyncConfigured ? [] : authConfigurationMissing,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
