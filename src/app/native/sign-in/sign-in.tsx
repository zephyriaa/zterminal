"use client";

import { SignInCard } from "@/components/auth/sign-in-card";
import type { OAuthProviderId } from "@/lib/auth-runtime";

export function NativeSignIn({
  callbackUrl,
  clientId,
  initialProviders,
}: {
  callbackUrl: string;
  clientId?: string;
  initialProviders?: OAuthProviderId[];
}) {
  const productName = clientId === "zterminal-linux" ? "ZTerminal for Linux" : "ZTerminal for Windows";
  return (
    <main
      className="flex min-h-dvh items-center justify-center px-5 py-12"
      style={{
        background:
          "radial-gradient(ellipse 68% 46% at 50% -10%, rgba(139, 112, 218, 0.2), transparent 68%), #090a10",
      }}
    >
      <SignInCard
        callbackUrl={callbackUrl}
        mode="native"
        productName={productName}
        initialProviders={initialProviders}
      />
    </main>
  );
}
