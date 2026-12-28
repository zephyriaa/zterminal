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
      className="flex min-h-dvh flex-col text-[#f1f5f9]"
      style={{
        background:
          "radial-gradient(ellipse 68% 46% at 50% -10%, rgba(83, 139, 178, 0.2), transparent 68%), #10171d",
      }}
    >
      <header className="flex h-16 items-center justify-between border-b border-[#344b5f]/65 px-6 sm:px-8">
        <Link href="/workspaces" className="inline-flex items-center gap-2.5 text-sm font-semibold text-[#f1f5f9] hover:text-[#9ac7e5]">
          <Image src="/brand/brandmark.svg" width={22} height={19} alt="" unoptimized className="object-contain" />
          ZTerminal
        </Link>
        <div className="flex items-center gap-5 text-xs text-[#a6b7c7]">
          <Link href="/docs" className="hover:text-[#f1f5f9]">Docs</Link>
          <Link href="/workspaces" className="inline-flex items-center gap-1.5 hover:text-[#f1f5f9]">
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
