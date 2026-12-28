"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { SignInCard } from "@/components/auth/sign-in-card";

function safeCallbackPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/workspaces";
  return raw;
}

export default function SignInPage() {
  const [callbackUrl, setCallbackUrl] = useState("/workspaces");
  const [errorCode, setErrorCode] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setCallbackUrl(safeCallbackPath(params.get("callbackUrl")));
    setErrorCode(params.get("error"));
  }, []);

  return (
    <div
      className="flex min-h-dvh flex-col text-[#f0eff5]"
      style={{
        background:
          "radial-gradient(ellipse 68% 46% at 50% -10%, rgba(139, 112, 218, 0.2), transparent 68%), #090a10",
      }}
    >
      <header className="flex h-16 items-center justify-between border-b border-white/[0.07] px-6 sm:px-8">
        <Link href="/workspaces" className="inline-flex items-center gap-2.5 text-sm font-semibold text-[#eee8f5] hover:text-white">
          <Image src="/brand/app-icon.svg" width={24} height={24} alt="" unoptimized />
          ZTerminal
        </Link>
        <div className="flex items-center gap-5 text-xs text-[#b2abc4]">
          <Link href="/docs" className="hover:text-white">Docs</Link>
          <Link href="/workspaces" className="inline-flex items-center gap-1.5 hover:text-white">
            <ArrowLeft className="h-3.5 w-3.5" />
            Workspaces
          </Link>
        </div>
      </header>
      <main className="flex flex-1 flex-col items-center justify-center px-5 py-12">
        <SignInCard callbackUrl={callbackUrl} errorCode={errorCode} />
      </main>
    </div>
  );
}
