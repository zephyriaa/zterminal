"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { z } from "zod";
import { WorkspaceClient } from "@/components/workspaces/workspace-client";

const workspaceIdSchema = z.string().uuid();

function WorkspaceSessionLoader() {
  const searchParams = useSearchParams();
  const id = searchParams.get("id") ?? "";
  if (!workspaceIdSchema.safeParse(id).success) {
    return (
      <main className="ws-recovery">
        <h1>Workspace not found</h1>
        <p>This workspace link is missing a valid workspace identifier.</p>
        <Link href="/workspaces">Back to workspaces</Link>
      </main>
    );
  }
  return <WorkspaceClient id={id} />;
}

export default function WorkspaceSessionPage() {
  return (
    <Suspense
      fallback={
        <main className="ws-recovery" aria-busy="true">
          <h1>Opening workspace…</h1>
          <p>Restoring its saved charts and layout.</p>
          <Link href="/workspaces">Back to workspaces</Link>
        </main>
      }
    >
      <WorkspaceSessionLoader />
    </Suspense>
  );
}
