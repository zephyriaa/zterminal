export type AuthEnvironment = Record<string, string | undefined>;
export type OAuthProviderId = "google" | "github" | "discord" | "gitlab";

export const OAUTH_PROVIDER_META: ReadonlyArray<{ id: OAuthProviderId; name: string }> = [
  { id: "google", name: "Google" },
  { id: "github", name: "GitHub" },
  { id: "discord", name: "Discord" },
  { id: "gitlab", name: "GitLab" },
];

export type AuthRuntime = {
  isProduction: boolean;
  sessionSecret?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  discordClientId?: string;
  discordClientSecret?: string;
  gitlabClientId?: string;
  gitlabClientSecret?: string;
  databaseUrl?: string;
  siteUrl?: string;
  durableDatabaseConfigured: boolean;
  googleOAuthConfigured: boolean;
  githubOAuthConfigured: boolean;
  discordOAuthConfigured: boolean;
  gitlabOAuthConfigured: boolean;
  configuredProviders: OAuthProviderId[];
  authConfigured: boolean;
  cloudSyncConfigured: boolean;
  missing: string[];
};

const value = (environment: AuthEnvironment, key: string) => environment[key]?.trim() || undefined;

/**
 * Resolves the minimum production boundary for Auth.js and workspace sync.
 * This module deliberately has no database or Auth.js imports so it can be
 * exercised in tests without opening a database connection.
 */
export function resolveAuthRuntime(environment: AuthEnvironment = process.env): AuthRuntime {
  const sessionSecret = value(environment, "NEXTAUTH_SECRET") ?? value(environment, "AUTH_SECRET") ?? value(environment, "JWT_SECRET");
  const googleClientId = value(environment, "GOOGLE_CLIENT_ID");
  const googleClientSecret = value(environment, "GOOGLE_CLIENT_SECRET");
  const githubClientId = value(environment, "GITHUB_CLIENT_ID");
  const githubClientSecret = value(environment, "GITHUB_CLIENT_SECRET");
  const discordClientId = value(environment, "DISCORD_CLIENT_ID");
  const discordClientSecret = value(environment, "DISCORD_CLIENT_SECRET");
  const gitlabClientId = value(environment, "GITLAB_CLIENT_ID");
  const gitlabClientSecret = value(environment, "GITLAB_CLIENT_SECRET");
  const databaseUrl = value(environment, "DATABASE_URL");
  const isProduction = environment.NODE_ENV === "production";
  const siteUrl = value(environment, "NEXTAUTH_URL") ?? (isProduction ? undefined : "http://localhost:3000");
  let validSiteUrl = false;
  try {
    if (siteUrl) {
      const parsed = new URL(siteUrl);
      validSiteUrl = parsed.origin === siteUrl.replace(/\/$/, "") &&
        !parsed.username && !parsed.password &&
        (parsed.protocol === "https:" || (!isProduction && parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)));
    }
  } catch { /* Invalid public origin is reported in missing. */ }
  const durableDatabaseConfigured = Boolean(databaseUrl && /^postgres(?:ql)?:\/\//i.test(databaseUrl));
  const googleOAuthConfigured = Boolean(googleClientId && googleClientSecret);
  const githubOAuthConfigured = Boolean(githubClientId && githubClientSecret);
  const discordOAuthConfigured = Boolean(discordClientId && discordClientSecret);
  const gitlabOAuthConfigured = Boolean(gitlabClientId && gitlabClientSecret);
  const configuredProviders: OAuthProviderId[] = [
    ...(googleOAuthConfigured ? ["google" as const] : []),
    ...(githubOAuthConfigured ? ["github" as const] : []),
    ...(discordOAuthConfigured ? ["discord" as const] : []),
    ...(gitlabOAuthConfigured ? ["gitlab" as const] : []),
  ];
  const anyProviderConfigured = configuredProviders.length > 0;
  const missing = [
    !sessionSecret && "NEXTAUTH_SECRET (or AUTH_SECRET / JWT_SECRET)",
    isProduction && sessionSecret && sessionSecret.length < 32 && "NEXTAUTH_SECRET (at least 32 characters)",
    !anyProviderConfigured && !googleClientId && "GOOGLE_CLIENT_ID",
    !anyProviderConfigured && !googleClientSecret && "GOOGLE_CLIENT_SECRET",
    !validSiteUrl && "NEXTAUTH_URL (public HTTPS origin)",
    isProduction && !durableDatabaseConfigured && "a PostgreSQL DATABASE_URL",
  ].filter((entry): entry is string => Boolean(entry));
  const authConfigured = missing.length === 0 && anyProviderConfigured;

  return {
    isProduction,
    sessionSecret,
    googleClientId,
    googleClientSecret,
    githubClientId,
    githubClientSecret,
    discordClientId,
    discordClientSecret,
    gitlabClientId,
    gitlabClientSecret,
    databaseUrl,
    siteUrl,
    durableDatabaseConfigured,
    googleOAuthConfigured,
    githubOAuthConfigured,
    discordOAuthConfigured,
    gitlabOAuthConfigured,
    configuredProviders,
    authConfigured,
    cloudSyncConfigured: authConfigured,
    missing,
  };
}

export function requireProductionAuthRuntime(runtime = resolveAuthRuntime()) {
  if (runtime.isProduction && !runtime.authConfigured) {
    throw new Error(`ZTerminal authentication is not configured for production: missing ${runtime.missing.join(", ")}.`);
  }
  return runtime;
}
