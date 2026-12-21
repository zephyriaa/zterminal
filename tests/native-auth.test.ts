import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { extractNativeBearerToken } from "../src/lib/auth-policy";
import { authorizeNative, exchangeNative, nativeAuthorization, nativeCodeHash, nativeConsent, nativeHash, nativeIdentity, nativeSyncIdentity, nativeTokenRequest, NATIVE_SCOPE, NATIVE_SYNC_SCOPE, revokeNative, revokeNativeDevices, verifyNativeConsent } from "../src/lib/native-auth";

test("native identity boundaries use real isolated database transactions; no real login", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "zt-native-auth-test-"));
  const url = `file:${path.join(root, "identity.db").replaceAll("\\", "/")}`;
  const db = new PrismaClient({ datasources: { db: { url } } });
  const now = new Date(), verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const request = nativeAuthorization.parse({ client_id: "zterminal-windows", code_challenge_method: "S256", code_challenge: nativeHash(verifier), state: "s".repeat(43), redirect_uri: "http://127.0.0.1:51000/native/callback" });
  const redeem = (code: string) => ({ grant_type: "authorization_code" as const, client_id: "zterminal-windows" as const, code, code_verifier: verifier, redirect_uri: request.redirect_uri });
  const refresh = (token: string) => ({ grant_type: "refresh_token" as const, client_id: "zterminal-windows" as const, refresh_token: token });
  try {
    await db.$executeRawUnsafe('CREATE TABLE "User" ("id" TEXT PRIMARY KEY,"email" TEXT UNIQUE,"name" TEXT,"image" TEXT,"emailVerified" DATETIME,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    await db.$executeRawUnsafe('CREATE TABLE "Session" ("id" TEXT PRIMARY KEY,"userId" TEXT NOT NULL,"sessionToken" TEXT UNIQUE NOT NULL,"expires" DATETIME NOT NULL)');
    await db.$executeRawUnsafe('CREATE TABLE "Workspace" ("id" TEXT PRIMARY KEY,"ownerId" TEXT,"name" TEXT NOT NULL,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    await db.$executeRawUnsafe('CREATE TABLE "CloudWorkspaceState" ("id" TEXT PRIMARY KEY,"workspaceId" TEXT UNIQUE NOT NULL,"schemaVersion" INTEGER NOT NULL DEFAULT 1,"payload" TEXT NOT NULL,"createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    const migration = await readFile("prisma/migrations/20261028140000_native_identity/migration.sql", "utf-8");
    for (const statement of migration.split(";").filter(s => s.trim())) await db.$executeRawUnsafe(statement);
    await db.user.createMany({ data: [{ id: "TEST-native-a", name: "TEST ONLY A" }, { id: "TEST-native-b", name: "TEST ONLY B" }] });
    await t.test("exact loopback allowlist, S256 and signed identity-bound consent", () => {
      assert.equal(nativeHash(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
      for (const redirect_uri of ["http://localhost:51000/native/callback", "http://127.0.0.1:80/native/callback", "https://hostile.invalid/callback", "http://127.0.0.1:51000/other", "http://127.0.0.1:51000/native/callback?next=evil", "http://2130706433:51000/native/callback", "zterminal://callback"]) assert.throws(() => nativeAuthorization.parse({ ...request, redirect_uri }));
      assert.throws(() => nativeAuthorization.parse({ ...request, code_challenge_method: "plain" }));
      const consent = nativeConsent(request, "TEST-native-a", "TEST ONLY key", now.getTime() + 60_000);
      assert(verifyNativeConsent(consent, request, "TEST-native-a", "TEST ONLY key", now.getTime()));
      assert(!verifyNativeConsent(consent, request, "TEST-native-b", "TEST ONLY key", now.getTime()));
      assert(!verifyNativeConsent(consent, { ...request, state: "x".repeat(43) }, "TEST-native-a", "TEST ONLY key", now.getTime()));
      assert(!verifyNativeConsent(consent, request, "TEST-native-a", "TEST ONLY key", now.getTime() + 60_001));
      assert.throws(() => nativeTokenRequest.parse({ ...redeem("x".repeat(43)), scope: "workspace:write" }));
    });
    await t.test("wrong verifier/callback, expiry and code replay fail closed; hashes only", async () => {
      const code = await authorizeNative(db, "TEST-native-a", request, now);
      const stored = await db.nativeAuthorizationCode.findUniqueOrThrow({ where: { codeHash: nativeCodeHash(request.client_id, code) } });
      assert.notEqual(stored.codeHash, code);
      await assert.rejects(exchangeNative(db, { ...redeem(code), client_id: "zterminal-linux" }, now));
      await assert.rejects(exchangeNative(db, { ...redeem(code), code_verifier: "wrong".repeat(10) }, now));
      await assert.rejects(exchangeNative(db, { ...redeem(code), redirect_uri: "http://127.0.0.1:51001/native/callback" }, now));
      const session = await exchangeNative(db, redeem(code), now);
      assert.equal((await nativeIdentity(db, session.access_token, now)).user.id, "TEST-native-a");
      await assert.rejects(exchangeNative(db, redeem(code), now));
      await assert.rejects(nativeIdentity(db, session.access_token, new Date(now.getTime() + 300_001)));
      const expired = await authorizeNative(db, "TEST-native-a", request, now);
      await assert.rejects(exchangeNative(db, redeem(expired), new Date(now.getTime() + 60_001)));
      assert.equal((await db.nativeDeviceSession.findUniqueOrThrow({ where: { id: session.session_id } })).scope, "native:identity");
      assert.notEqual((await db.nativeRefreshToken.findFirstOrThrow({ where: { sessionId: session.session_id } })).tokenHash, session.refresh_token);
    });
    await t.test("simultaneous exchange consumes a grant at most once", async () => {
      const code = await authorizeNative(db, "TEST-native-b", request, now);
      const results = await Promise.allSettled([exchangeNative(db, redeem(code), now), exchangeNative(db, redeem(code), now)]);
      assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    });
    await t.test("refresh rotates both credentials; reuse revokes whole family", async () => {
      const code = await authorizeNative(db, "TEST-native-b", request, now), first = await exchangeNative(db, redeem(code), now);
      const second = await exchangeNative(db, refresh(first.refresh_token), new Date(now.getTime() + 1000));
      assert.notEqual(first.refresh_token, second.refresh_token); assert.notEqual(first.access_token, second.access_token);
      await assert.rejects(nativeIdentity(db, first.access_token, now));
      assert.equal((await nativeIdentity(db, second.access_token, new Date(now.getTime() + 1000))).user.id, "TEST-native-b");
      await assert.rejects(exchangeNative(db, refresh(first.refresh_token), now));
      await assert.rejects(nativeIdentity(db, second.access_token, now));
      assert((await db.nativeDeviceSession.findUniqueOrThrow({ where: { id: first.session_id } })).revokedAt);
    });
    await t.test("device removal is owner-isolated; all-account removal invalidates pending grants", async () => {
      const code = await authorizeNative(db, "TEST-native-b", request, now), session = await exchangeNative(db, redeem(code), now);
      await revokeNativeDevices(db, "TEST-native-a", session.session_id, now);
      assert.equal((await nativeIdentity(db, session.access_token, now)).user.id, "TEST-native-b");
      const pending = await authorizeNative(db, "TEST-native-b", request, now);
      await db.session.create({ data: { id: "TEST-browser-session", userId: "TEST-native-b", sessionToken: "TEST ONLY browser token", expires: new Date(now.getTime() + 3600_000) } });
      await revokeNativeDevices(db, "TEST-native-b", "all", now);
      await assert.rejects(nativeIdentity(db, session.access_token, now));
      await assert.rejects(exchangeNative(db, redeem(pending), now));
      assert.equal(await db.session.count({ where: { userId: "TEST-native-b" } }), 0);
      await assert.rejects(exchangeNative(db, refresh(session.refresh_token), now));
    });
    await t.test("native logout and absolute session expiry retain no usable credentials", async () => {
      const code = await authorizeNative(db, "TEST-native-a", request, new Date(now.getTime() + 120_000));
      const session = await exchangeNative(db, redeem(code), new Date(now.getTime() + 120_000));
      await assert.rejects(exchangeNative(db, refresh(session.refresh_token), new Date(Date.parse(session.expires_at) + 1)));
      await revokeNative(db, session.refresh_token, now);
      await assert.rejects(nativeIdentity(db, session.access_token, new Date(now.getTime() + 120_000)));
    });
    await t.test("HTTP endpoints reject browser cookies/origins and oversized bodies; scoped native exchange works", async () => {
      const environment = { DATABASE_URL: url, NEXTAUTH_URL: "https://zterminal.test", NEXTAUTH_SECRET: "TEST ONLY native endpoint signing key",
        GOOGLE_CLIENT_ID: "TEST ONLY", GOOGLE_CLIENT_SECRET: "TEST ONLY", ZTERMINAL_NATIVE_AUTH_ENABLED: "1" };
      const previous = Object.fromEntries(Object.keys(environment).map(k => [k, process.env[k]]));
      Object.assign(process.env, environment);
      const { db: endpointDb } = await import("../src/lib/db");
      try {
        const { POST: token } = await import("../src/app/api/native/auth/token/route");
        const { GET: identity } = await import("../src/app/api/native/auth/session/route");
        const { GET: config } = await import("../src/app/api/native/auth/route");
        const { POST: revoke } = await import("../src/app/api/native/auth/revoke/route");
        const { POST: approve } = await import("../src/app/api/native/auth/authorize/route");
        const origin = "https://zterminal.test/api/native/auth";
        assert.equal((await config(new Request(origin))).status, 200);
        const grant = await authorizeNative(db, "TEST-native-a", request);
        for (const headers of [{ origin: "https://zterminal.test" }, { cookie: "TEST ONLY browser cookie" }, { origin: "https://hostile.invalid" }] as Record<string, string>[]) {
          assert.equal((await token(new Request(origin + "/token", { method: "POST", headers, body: JSON.stringify(redeem(grant)) }))).status, 400);
        }
        assert.equal((await token(new Request(origin + "/token", { method: "POST", body: "x".repeat(4097) }))).status, 400);
        assert.equal((await approve(new Request(origin + "/authorize?" + new URLSearchParams(request), { method: "POST", headers: { origin: "https://hostile.invalid" }, body: "decision=approve" }))).status, 400);
        const response = await token(new Request(origin + "/token", { method: "POST", body: JSON.stringify(redeem(grant)) }));
        assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
        const session = await response.json();
        const identityRequest = () => new Request(origin + "/session", { headers: { authorization: `Bearer ${session.access_token}` } });
        const info = await identity(identityRequest()); assert.equal(info.status, 200); assert.equal((await info.json()).scope, "native:identity");
        assert.equal((await revoke(new Request(origin + "/revoke", { method: "POST", body: JSON.stringify({ refresh_token: session.refresh_token }) }))).status, 200);
        assert.equal((await identity(identityRequest())).status, 401);

        // Linux desktop client receives workspace sync scope while Windows stays identity-only.
        const linuxReq = nativeAuthorization.parse({ client_id: "zterminal-linux", code_challenge_method: "S256", code_challenge: nativeHash(verifier), state: "l".repeat(43), redirect_uri: "http://127.0.0.1:51001/native/callback" });
        const linuxGrant = await authorizeNative(db, "TEST-native-a", linuxReq);
        const linuxTokenRes = await token(new Request(origin + "/token", {
          method: "POST",
          body: JSON.stringify({ grant_type: "authorization_code", client_id: "zterminal-linux", code: linuxGrant, code_verifier: verifier, redirect_uri: linuxReq.redirect_uri }),
        }));
        assert.equal(linuxTokenRes.status, 200);
        const linuxSession = await linuxTokenRes.json();
        assert.equal(linuxSession.scope, NATIVE_SYNC_SCOPE);
        const linuxStored = await db.nativeDeviceSession.findUniqueOrThrow({ where: { id: linuxSession.session_id } });
        assert.equal(linuxStored.name, "ZTerminal for Linux");
        assert.equal(linuxStored.scope, NATIVE_SYNC_SCOPE);

        // Refresh retains sync scope and refuses cross-client spoofing.
        await assert.rejects(exchangeNative(db, { grant_type: "refresh_token", client_id: "zterminal-windows", refresh_token: linuxSession.refresh_token }));
        const linuxRefreshed = await exchangeNative(db, { grant_type: "refresh_token", client_id: "zterminal-linux", refresh_token: linuxSession.refresh_token });
        assert.equal(linuxRefreshed.scope, NATIVE_SYNC_SCOPE);
        assert.equal((await nativeIdentity(db, linuxRefreshed.access_token)).scope, NATIVE_SYNC_SCOPE);
        assert.equal((await nativeSyncIdentity(db, linuxRefreshed.access_token)).user.id, "TEST-native-a");

        // Windows identity-only token is valid for /session but rejected by sync boundaries.
        const winGrant = await authorizeNative(db, "TEST-native-a", request);
        const winSession = await exchangeNative(db, redeem(winGrant));
        assert.equal(winSession.scope, NATIVE_SCOPE);
        assert.equal((await nativeIdentity(db, winSession.access_token)).scope, NATIVE_SCOPE);
        await assert.rejects(nativeSyncIdentity(db, winSession.access_token));

        // extractNativeBearerToken rejects mixed browser Origin/Cookie headers.
        assert.equal(extractNativeBearerToken(new Request(origin, { headers: { authorization: `Bearer ${linuxRefreshed.access_token}` } })), linuxRefreshed.access_token);
        assert.equal(extractNativeBearerToken(new Request(origin, { headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, origin: "https://zterminal.test" } })), null);
        assert.equal(extractNativeBearerToken(new Request(origin, { headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, cookie: "a=b" } })), null);

        // Bearer-authenticated cloud workspace CRUD & profile routes enforce scope, ownership, and origin rules.
        const { NextRequest } = await import("next/server");
        const { GET: getWorkspaces, POST: postWorkspaces, DELETE: deleteWorkspaces } = await import("../src/app/api/cloud/workspaces/route");
        const { GET: getProfile, PATCH: patchProfile } = await import("../src/app/api/user/profile/route");

        const wsId = "123e4567-e89b-12d3-a456-426614174099";
        const workspacePayload = {
          id: wsId,
          name: "Linux Cloud Desk",
          view: "chart",
          symbol: "BTCUSDT",
          timeframe: "5m",
          timezone: "UTC",
          createdAt: Date.now(),
          chartDocuments: [],
          expectedRevision: null,
        };

        assert.equal((await postWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces", {
          method: "POST",
          headers: { origin: "https://hostile.invalid", "content-type": "application/json" },
          body: JSON.stringify(workspacePayload),
        }))).status, 403);
        assert.equal((await postWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces", {
          method: "POST",
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, origin: "https://hostile.invalid", "content-type": "application/json" },
          body: JSON.stringify(workspacePayload),
        }))).status, 403);
        assert.equal((await postWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces", {
          method: "POST",
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, origin: "https://zterminal.test", "content-type": "application/json" },
          body: JSON.stringify(workspacePayload),
        }))).status, 401);

        // Windows token cannot access workspace sync or profile APIs.
        assert.equal((await getWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces", {
          headers: { authorization: `Bearer ${winSession.access_token}` },
        }))).status, 401);
        assert.equal((await postWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces", {
          method: "POST",
          headers: { authorization: `Bearer ${winSession.access_token}`, "content-type": "application/json" },
          body: JSON.stringify(workspacePayload),
        }))).status, 401);
        assert.equal((await patchProfile(new NextRequest("https://zterminal.test/api/user/profile", {
          method: "PATCH",
          headers: { authorization: `Bearer ${winSession.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ name: "Should Fail" }),
        }))).status, 401);

        // Linux sync token succeeds cleanly.
        const createdWs = await postWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces", {
          method: "POST",
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, "content-type": "application/json" },
          body: JSON.stringify(workspacePayload),
        }));
        assert.equal(createdWs.status, 201);

        const listedWs = await getWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces?summary=1", {
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}` },
        }));
        assert.equal(listedWs.status, 200);
        const listedJson = await listedWs.json();
        assert.equal(listedJson.workspaces.length, 1);
        assert.equal(listedJson.workspaces[0].id, wsId);

        // Foreign user cannot overwrite or delete user A's workspace.
        const otherGrant = await authorizeNative(db, "TEST-native-b", linuxReq);
        const otherSession = await exchangeNative(db, { grant_type: "authorization_code", client_id: "zterminal-linux", code: otherGrant, code_verifier: verifier, redirect_uri: linuxReq.redirect_uri });
        assert.equal((await postWorkspaces(new NextRequest("https://zterminal.test/api/cloud/workspaces", {
          method: "POST",
          headers: { authorization: `Bearer ${otherSession.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ ...workspacePayload, name: "Hijack" }),
        }))).status, 403);

        assert.equal((await deleteWorkspaces(new NextRequest(`https://zterminal.test/api/cloud/workspaces?id=${wsId}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}` },
        }))).status, 200);

        // Profile GET & PATCH work over native Bearer token while rejecting mixed Origin/Cookie headers.
        assert.equal((await patchProfile(new NextRequest("https://zterminal.test/api/user/profile", {
          method: "PATCH",
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, origin: "https://hostile.invalid", "content-type": "application/json" },
          body: JSON.stringify({ name: "Origin Blocked" }),
        }))).status, 403);
        assert.equal((await patchProfile(new NextRequest("https://zterminal.test/api/user/profile", {
          method: "PATCH",
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, origin: "https://zterminal.test", "content-type": "application/json" },
          body: JSON.stringify({ name: "Origin Blocked" }),
        }))).status, 401);
        const patchedProfile = await patchProfile(new NextRequest("https://zterminal.test/api/user/profile", {
          method: "PATCH",
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}`, "content-type": "application/json" },
          body: JSON.stringify({ name: "Linux Desk User" }),
        }));
        assert.equal(patchedProfile.status, 200);
        assert.equal((await patchedProfile.json()).profile.name, "Linux Desk User");
        const fetchedProfile = await getProfile(new NextRequest("https://zterminal.test/api/user/profile", {
          headers: { authorization: `Bearer ${linuxRefreshed.access_token}` },
        }));
        assert.equal(fetchedProfile.status, 200);
        assert.equal((await fetchedProfile.json()).profile.name, "Linux Desk User");

        process.env.ZTERMINAL_NATIVE_AUTH_ENABLED = "0";
        assert.equal((await config(new Request(origin))).status, 503);
      } finally {
        await endpointDb.$disconnect();
        for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      }
    });
  } finally { await db.$disconnect(); await rm(root, { recursive: true, force: true }); }
});

test("native auth production config, loopback form-action CSP, and idempotent Postgres SQL", async () => {
  const wranglerRaw = await readFile("wrangler.jsonc", "utf-8");
  const wrangler = JSON.parse(wranglerRaw) as { vars?: Record<string, string> };
  assert.equal(wrangler.vars?.ZTERMINAL_NATIVE_AUTH_ENABLED, "1");

  const nextConfigRaw = await readFile("next.config.ts", "utf-8");
  assert.match(nextConfigRaw, /source:\s*["']\/api\/native\/auth\/authorize["']/);
  assert.match(nextConfigRaw, /form-action 'self' http:\/\/127\.0\.0\.1:\*/);

  const { nativeHtml } = await import("../src/lib/native-auth-http");
  const defaultHtml = nativeHtml("<p>test</p>");
  assert.match(defaultHtml.headers.get("content-security-policy") ?? "", /form-action 'self';/);
  const loopbackHtml = nativeHtml("<p>test</p>", "'self' http://127.0.0.1:51001");
  assert.match(
    loopbackHtml.headers.get("content-security-policy") ?? "",
    /form-action 'self' http:\/\/127\.0\.0\.1:51001;/,
  );

  const sql = await readFile("prisma/native-auth.postgresql.sql", "utf-8");
  const createTableMatches = sql.match(/CREATE TABLE\b/g) ?? [];
  const createTableIfNotExists = sql.match(/CREATE TABLE IF NOT EXISTS\b/g) ?? [];
  assert.equal(createTableMatches.length, 3);
  assert.equal(createTableIfNotExists.length, 3);
  const createIndexMatches = sql.match(/CREATE (?:UNIQUE )?INDEX\b/g) ?? [];
  const createIndexIfNotExists = sql.match(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS\b/g) ?? [];
  assert.equal(createIndexMatches.length, 6);
  assert.equal(createIndexIfNotExists.length, 6);
});
