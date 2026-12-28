"use client";
import React, { useEffect } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { Monitor } from 'lucide-react';

export default function LaunchPage() {
  const router = useRouter();

  useEffect(() => {
    // Optionally resize window to be compact on launch
    invoke('resize_window', { width: 600, height: 480 }).catch(console.error);
  }, []);

  const handleOffline = async () => {
    await invoke('resize_window', { width: 1440, height: 900 }).catch(console.error);
    router.push('/workspaces');
  };

  return (
    <div
      className="flex h-screen w-screen flex-col items-center justify-center p-8 text-[#f1f5f9]"
      style={{
        background:
          "radial-gradient(ellipse 70% 48% at 50% -10%, rgba(83, 139, 178, 0.2), transparent 68%), #10171d",
      }}
    >
      <div className="flex w-full max-w-sm flex-col items-center">
        <div className="mb-6 flex h-24 w-24 items-center justify-center">
          <Image
            src="/brand/brandmark.svg"
            alt="ZTerminal"
            width={48}
            height={42}
            unoptimized
            className="object-contain"
          />
        </div>

        <h1 className="mb-2 text-2xl font-light tracking-widest text-[#f1f5f9]">ZTERMINAL</h1>
        <p className="mb-10 text-sm text-[#a6b7c7]">Research infrastructure for traders</p>

        <p className="mb-4 text-center text-xs text-[#a6b7c7]">Cloud sign-in is not yet available in the Windows app. Your local research remains on this device.</p>

        <button
          onClick={handleOffline}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#344b5f] bg-[#18232d] px-4 py-3 text-sm font-medium text-[#f1f5f9] transition-colors hover:border-[#9ac7e5]/50 hover:bg-[#233341]"
        >
          <Monitor className="h-4 w-4 text-[#9ac7e5]" />
          Continue offline
        </button>
      </div>
    </div>
  );
}
