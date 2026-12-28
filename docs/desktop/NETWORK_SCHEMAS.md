# ZTerminal Desktop Network & Protocol Extraction Specification

**Document Version**: 1.0.0  
**Target Platform**: Linux Desktop (Ubuntu 22.04 / 24.04 LTS), Tauri v2 + Rust Core  
**Authoritative Scope**: REST APIs, Socket.IO Gateway, Streaming WebSockets, Heartbeats, Native PKCE Auth, and Rust IPC  

---

## Table of Contents
1. [Architectural Overview & Network Topology](#1-architectural-overview--network-topology)
2. [Next.js REST API Specification (25 Route Handlers)](#2-nextjs-rest-api-specification-25-route-handlers)
   - [2.1 Root Diagnostic Route (`/api`)](#21-root-diagnostic-route-api)
   - [2.2 Market Data & Historical Feeds (`/api/bars`, `/api/contracts`, `/api/markets`, `/api/providers`, `/api/market-data/health`)](#22-market-data--historical-feeds)
   - [2.3 Web Identity & Session Management (`/api/auth/config`, `/api/auth/[...nextauth]`)](#23-web-identity--session-management)
   - [2.4 Native Desktop Authentication — OAuth 2.0 PKCE (`/api/native/auth/*`)](#24-native-desktop-authentication--oauth-20-pkce)
   - [2.5 Cloud Workspaces & Sync (`/api/cloud/workspaces`)](#25-cloud-workspaces--sync)
   - [2.6 User Profile (`/api/user/profile`)](#26-user-profile)
   - [2.7 Institutional Connectors (`/api/connectors/rithmic`)](#27-institutional-connectors)
   - [2.8 Macroeconomic Calendar (`/api/economic-calendar`)](#28-macroeconomic-calendar)
   - [2.9 Quantitative Research Engine Proxy (`/api/research-data`, `/api/research-instrument`, `/api/research/[...path]`)](#29-quantitative-research-engine-proxy)
   - [2.10 Binary Releases Distribution (`/api/releases/helper`, `/api/releases/linux`, `/api/releases/windows`)](#210-binary-releases-distribution)
   - [2.11 Architectural Tombstones & Retired Routes (`/api/backtest`, `/api/strategy`)](#211-architectural-tombstones--retired-routes)
3. [Socket.IO Market Data Gateway (`mini-services/market-data`)](#3-socketio-market-data-gateway)
   - [3.1 Architecture, Transport, and CORS Policy](#31-architecture-transport-and-cors-policy)
   - [3.2 Inbound Client Events (`subscribe`, `unsubscribe`, `health`)](#32-inbound-client-events)
   - [3.3 Outbound Server Events (`state`, `contracts`, `health`, `subscribed`, `trade`, `quote`, `depth`, `derivatives`, `liquidation`)](#33-outbound-server-events)
4. [Exchange Streaming WebSocket Protocols](#4-exchange-streaming-websocket-protocols)
   - [4.1 Binance USDⓈ-M Futures WebSocket](#41-binance-usd-m-futures-websocket)
   - [4.2 Gate.io USDT Perpetual Futures WebSocket](#42-gateio-usdt-perpetual-futures-websocket)
   - [4.3 Bybit Linear Perpetual WebSocket](#43-bybit-linear-perpetual-websocket)
   - [4.4 OKX Public WebSocket (USDT Swaps)](#44-okx-public-websocket-usdt-swaps)
   - [4.5 Coinbase Advanced Trade WebSocket](#45-coinbase-advanced-trade-websocket)
   - [4.6 Precision, Tick Sizes, Multipliers & Contract Units Matrix](#46-precision-tick-sizes-multipliers--contract-units-matrix)
   - [4.7 Order Book Resynchronization State Machines](#47-order-book-resynchronization-state-machines)
5. [Heartbeat, Keep-Alive, & Timeout Deadman Matrix](#5-heartbeat-keep-alive--timeout-deadman-matrix)
6. [Native Desktop OAuth 2.0 PKCE Authentication Protocol](#6-native-desktop-oauth-20-pkce-authentication-protocol)
   - [6.1 Security Rationale & Threat Model](#61-security-rationale--threat-model)
   - [6.2 Loopback Flow Sequence](#62-loopback-flow-sequence)
   - [6.3 Token Rotation, Family Tracking & Instant Revocation](#63-token-rotation-family-tracking--instant-revocation)
7. [Native Linux Desktop Integration Design (Tauri v2 + Rust)](#7-native-linux-desktop-integration-design-tauri-v2--rust)
   - [7.1 WebKitGTK / Wry Bottleneck Analysis & CSP Enforcement](#71-webkitgtk--wry-bottleneck-analysis--csp-enforcement)
   - [7.2 Native Rust Tokio Ingestion Core](#72-native-rust-tokio-ingestion-core)
   - [7.3 Zero-Copy IPC Pipeline (`zt-protocol` & `zt-storage`)](#73-zero-copy-ipc-pipeline-zt-protocol--zt-storage)
   - [7.4 Throttling, 60 FPS Batching, and Tauri v2 IPC Channels](#74-throttling-60-fps-batching-and-tauri-v2-ipc-channels)
   - [7.5 Rust IPC Command Contract for Tauri v2](#75-rust-ipc-command-contract-for-tauri-v2)

---

## 1. Architectural Overview & Network Topology

ZTerminal utilizes a tiered network architecture designed to decouple high-frequency streaming market feeds, authenticated cloud synchronization, quantitative analysis jobs, and native desktop operations:

```
+---------------------------------------------------------------------------------------------------------+
|                                        ZTerminal Desktop Host                                           |
|                                                                                                         |
|  +-------------------------------------+                +--------------------------------------------+  |
|  |     WebKitGTK / Wry Frontend        |                |            Native Rust Core                |  |
|  |       (Next.js React 19 UI)         |                |              (Tauri v2)                    |  |
|  |                                     |                |                                            |  |
|  |  * Lightweight Charts (Canvas 2D)   |   Tauri IPC    |  * Native Window Controls & System Tray   |  |
|  |  * Dockview Multi-pane Layout       | <------------> |  * tokio-tungstenite WebSocket Workers     |  |
|  |  * Zustand Reactive State Stores    |   (Channels)   |  * zt-protocol Zero-Copy Structs           |  |
|  |  * CSP: connect-src ipc:            |                |  * zt-storage Immutable Segment Store      |  |
|  +-------------------------------------+                +--------------------------------------------+  |
+-------------------------------------------------------------------|-------------------------------------+
                                                                    | Direct Public WSS / REST
                                                                    v
+------------------------+  +------------------------+  +------------------------+  +---------------------+
|   Binance USD(S)-M     |  |     Gate.io Futures    |  |      Bybit Linear      |  |     OKX Swaps       |
| fstream.binance.com    |  |   fx-ws.gateio.ws      |  |   stream.bybit.com     |  |   ws.okx.com        |
+------------------------+  +------------------------+  +------------------------+  +---------------------+
                                            ^
                                            | Optional Socket.IO Bridge
+-------------------------------------------|-------------------------------------------------------------+
|                                    Next.js / Node.js Backend                                            |
|                                                                                                         |
|  +----------------------------------+                   +--------------------------------------------+  |
|  |      Next.js Route Handlers      |                   |       Market Data Gateway Proxy            |  |
|  |        (25 REST Endpoints)       |                   |       (mini-services/market-data)          |  |
|  |                                  |                   |                                            |  |
|  |  * /api/bars (15s cache)         |                   |  * Socket.IO Server (Port 3003)            |  |
|  |  * /api/cloud/workspaces         |                   |  * Contract Discovery & Normalization      |  |
|  |  * /api/native/auth/* (PKCE)     |                   |  * L2 Depth Rebuilding & Resync State Mach |  |
|  +----------------------------------+                   +--------------------------------------------+  |
|                    |                                                           |                        |
|                    v                                                           v                        |
|  +----------------------------------+                   +--------------------------------------------+  |
|  |       PostgreSQL (Prisma)        |                   |        Python Quant Research Engine        |  |
|  |  Users, Sessions, Workspaces     |                   |        FastAPI (Port 8000 / Secret Auth)   |  |
|  +----------------------------------+                   +--------------------------------------------+  |
+---------------------------------------------------------------------------------------------------------+
```

---

## 2. Next.js REST API Specification (25 Route Handlers)

Every endpoint in `src/app/api` adheres to strict runtime constraints (`export const runtime = "nodejs"`, `export const dynamic = "force-dynamic"`), explicit caching policies, and typed JSON responses.

---

### 2.1 Root Diagnostic Route (`/api`)
- **File**: `src/app/api/route.ts`
- **Method**: `GET`
- **Authentication**: None (Public)
- **Description**: Lightweight health and liveness probe for the Next.js API root.
- **Request Headers**: None
- **Response Schema (200 OK)**:
  ```json
  {
    "message": "Hello, world!"
  }
  ```

---

### 2.2 Market Data & Historical Feeds

#### 1. `GET /api/bars`
- **File**: `src/app/api/bars/route.ts`
- **Description**: Fetches historical OHLCV candlesticks for charting. Validates UTC boundaries, applies a 15-second in-memory LRU cache (max 200 keys), enforces instrument-provider mapping, and preserves volume provenance.
- **Query Parameters**:
  | Name | Type | Required | Default | Allowed Values / Constraints |
  |---|---|---|---|---|
  | `provider` | `string` | No | `"gateio"` | `"gateio"`, `"binance"`, `"bybit"`, `"okx"`, `"coinbase"`, `"mock"` |
  | `symbol` | `string` | Yes | — | e.g. `"BTCUSDT"`, `"BTC_USDT"`, `"BTC-USDT"` |
  | `tf` | `string` | No | `"5m"` | `"1m"`, `"5m"`, `"15m"`, `"30m"`, `"1h"`, `"4h"`, `"1d"` |
  | `bars` | `number` | No | `500` | Integer `1` to `1000` |
  | `to` | `number` | No | `Date.now()` | Safe integer epoch milliseconds (`<= Date.now()`) |
- **Headers**:
  - Request: `Accept: application/json`
  - Response: `Cache-Control: no-store`
- **Success Response (200 OK)**:
  ```json
  {
    "symbol": "BTCUSDT",
    "requestedSymbol": "BTCUSDT",
    "timeframe": "5m",
    "provider": "binance",
    "requestedProvider": "binance",
    "selectedProvider": "binance",
    "effectiveProvider": "binance",
    "nativeSymbol": "BTCUSDT",
    "canonicalSymbol": "BTCUSDT",
    "cache": "network",
    "retrievedAt": 1731078000000,
    "sourceTimestamp": 1731077700000,
    "integrity": "provider-ohlcv",
    "reason": "Historical OHLCV does not establish a live subscription",
    "requestedFrom": 1731000000000,
    "requestedTo": 1731078000000,
    "requestedCount": 500,
    "gapCount": 0,
    "hasOpenCandle": false,
    "volumeUnit": "base",
    "contract": {
      "root": "BTC",
      "symbol": "BTCUSDT",
      "exchange": "BINANCE",
      "product": "perpetual",
      "tickSize": 0.1,
      "tickValue": 0.1,
      "multiplier": 1,
      "currency": "USDT",
      "session": "crypto",
      "supportsDepth": true,
      "supportsMBO": false,
      "verified": true
    },
    "timestampUnit": "ms",
    "environment": "live",
    "dataStatus": "HISTORICAL",
    "from": 1731000000000,
    "to": 1731077700000,
    "bars": [
      {
        "t": 1731000000000,
        "o": 88000.5,
        "h": 88200.0,
        "l": 87950.0,
        "c": 88150.0,
        "v": 125.4
      }
    ]
  }
  ```
- **Error Responses**:
  - `400 Bad Request`: Unsupported timeframe parameter.
    ```json
    {
      "symbol": "BTCUSDT",
      "dataStatus": "UNAVAILABLE",
      "reason": "unsupported timeframe",
      "error": "unsupported timeframe"
    }
    ```
  - `422 Unprocessable Entity`: Future cutoff (`to > Date.now()`), unmapped spot/tokenized product, or unrepresentable instrument.
    ```json
    {
      "symbol": "BTCUSDT",
      "dataStatus": "UNAVAILABLE",
      "reason": "Invalid or future historical cutoff",
      "error": "Invalid or future historical cutoff"
    }
    ```
  - `503 Service Unavailable`: Upstream candle alignment violates UTC boundaries or exchange has no coverage.
    ```json
    {
      "symbol": "BTCUSDT",
      "dataStatus": "UNAVAILABLE",
      "reason": "Provider candle alignment does not match the UTC timeframe",
      "error": "Provider candle alignment does not match the UTC timeframe"
    }
    ```

#### 2. `GET /api/contracts`
- **File**: `src/app/api/contracts/route.ts`
- **Description**: Returns the verified perpetual futures contract catalog for the requested venue. Queries upstream Market Data Gateway (`MARKET_GATEWAY_URL/contracts`), falling back to static unverified definitions if unavailable.
- **Query Parameters**:
  - `provider` (optional, default `"gateio"`): `"gateio"`, `"binance"`, `"bybit"`, `"okx"`.
- **Success Response (200 OK)**:
  ```json
  {
    "provider": "binance",
    "environment": "live",
    "state": "connecting",
    "verified": true,
    "contracts": [
      {
        "root": "BTC",
        "symbol": "BTCUSDT",
        "description": "Binance USDⓈ-M BTC/USDT Perpetual",
        "exchange": "BINANCE",
        "product": "perpetual",
        "tickSize": 0.1,
        "tickValue": 0.1,
        "multiplier": 1,
        "currency": "USDT",
        "session": "crypto",
        "supportsDepth": true,
        "supportsMBO": false,
        "quantityStep": 0.001,
        "verified": true
      }
    ],
    "at": 1731078000000
  }
  ```
- **Fallback Response (200 OK, Unverified)**:
  ```json
  {
    "provider": "gateio",
    "state": "unavailable",
    "verified": false,
    "reason": "Selected provider catalogue unavailable on this gateway. Reference markets are unverified; selecting one requires valid provider metadata and history.",
    "contracts": [ /* contracts with verified: false */ ]
  }
  ```

#### 3. `GET /api/markets`
- **File**: `src/app/api/markets/route.ts`
- **Description**: Fetches a 24-hour ticker snapshot directly from Binance or Gate.io REST endpoints to populate the client live watchlist.
- **Query Parameters**:
  - `provider` (`"binance"` | `"gateio"`). Defaults to `process.env.MARKET_PROVIDER ?? "gateio"`.
- **Success Response (200 OK - Binance)**:
  ```json
  {
    "provider": "binance",
    "environment": "live",
    "dataStatus": "LIVE",
    "at": 1731078000000,
    "rows": [
      {
        "symbol": "BTCUSDT",
        "upstreamSymbol": "BTCUSDT",
        "description": "BTC / USDT Perpetual",
        "exchange": "BINANCE",
        "product": "perpetual",
        "price": 88500.0,
        "change": 1200.0,
        "changePct": 1.37,
        "dayHigh": 89200.0,
        "dayLow": 87100.0,
        "volume": 2450000000.0,
        "supportsDepth": true,
        "supportsMBO": false
      }
    ]
  }
  ```
- **Error Responses**:
  - `400 Bad Request`: `{"provider": "...", "dataStatus": "UNAVAILABLE", "error": "Unsupported market provider", "rows": []}`
  - `503 Service Unavailable`: Upstream exchange HTTP failure or invalid ticker payload.

#### 4. `GET /api/providers`
- **File**: `src/app/api/providers/route.ts`
- **Caching**: `export const dynamic = "force-static"`
- **Description**: Discloses static capability metadata for all market data venues. Does not open network connections.
- **Success Response (200 OK)**:
  ```json
  {
    "generatedAt": 1731078000000,
    "aggregationPolicy": "Only validated equivalent instruments may participate in an aggregated view; venue-specific depth, funding, open interest, and liquidations remain source-labelled.",
    "providers": {
      "binance": { "id": "binance", "name": "Binance USDⓈ-M", "environment": "live", "supportsDepth": true, "supportsMBO": false },
      "gateio": { "id": "gateio", "name": "Gate.io Futures", "environment": "live", "supportsDepth": true, "supportsMBO": false },
      "bybit": { "id": "bybit", "name": "Bybit Linear", "environment": "live", "supportsDepth": true, "supportsMBO": false },
      "okx": { "id": "okx", "name": "OKX Swaps", "environment": "live", "supportsDepth": true, "supportsMBO": false },
      "coinbase": { "id": "coinbase", "name": "Coinbase Advanced", "environment": "live", "supportsDepth": true, "supportsMBO": false },
      "mock": { "id": "mock", "name": "Simulation Fixture", "environment": "simulation", "supportsDepth": true, "supportsMBO": false }
    }
  }
  ```

#### 5. `GET /api/market-data/health`
- **File**: `src/app/api/market-data/health/route.ts`
- **Description**: Liveness and instrument-readiness probe targeting the upstream Market Data Gateway (`MARKET_GATEWAY_URL/healthz`). Enforces 64KB max body size and automatically downgrades stale `LIVE` states (>15s message silence) to `DEGRADED`.
- **Success Response (200 OK)**:
  ```json
  {
    "ok": true,
    "provider": "binance",
    "state": "live",
    "dataStatus": "LIVE",
    "initialized": true,
    "activeSymbols": ["BTCUSDT"],
    "feeds": [
      {
        "provider": "binance",
        "symbol": "BTCUSDT",
        "state": "LIVE",
        "updatedAt": 1731078000000,
        "lastMessageAt": 1731077999800,
        "lastDepthAt": 1731077999750,
        "depthReady": true
      }
    ],
    "at": 1731078000000
  }
  ```
- **Error Response (503 Service Unavailable)**:
  ```json
  {
    "ok": false,
    "state": "unavailable",
    "dataStatus": "UNAVAILABLE",
    "reason": "Market-data gateway health unavailable or invalid",
    "at": 1731078000000
  }
  ```

---

### 2.3 Web Identity & Session Management

#### 6. `GET /api/auth/config`
- **File**: `src/app/api/auth/config/route.ts`
- **Description**: Public identity capability disclosure. Discloses whether Google OAuth and database persistence are active without revealing configuration secrets.
- **Success Response (200 OK)**:
  ```json
  {
    "enabled": true,
    "provider": "google",
    "unavailableReason": null,
    "missing": []
  }
  ```
  *(If unconfigured: `{"enabled": false, "provider": null, "unavailableReason": "Cloud identity is not configured for this deployment.", "missing": ["GOOGLE_CLIENT_ID", "DATABASE_URL"]}`)*

#### 7. `GET | POST /api/auth/[...nextauth]`
- **File**: `src/app/api/auth/[...nextauth]/route.ts`
- **Description**: NextAuth.js v4 endpoint for standard browser Google OAuth session management (`session`, `signin`, `callback`, `csrf`).
- **Error Response (503 Service Unavailable)**: When unconfigured, returns `{ "code": "AUTH_UNAVAILABLE", "message": "Authentication is disabled until Google OAuth, a session secret, and PostgreSQL are configured." }`.

---

### 2.4 Native Desktop Authentication — OAuth 2.0 PKCE

The native authentication subsystem allows native desktop applications to securely authenticate against ZTerminal web accounts using OAuth 2.0 PKCE over an ephemeral loopback HTTP server (`http://127.0.0.1:<port>/native/callback`).

#### 8. `GET /api/native/auth`
- **File**: `src/app/api/native/auth/route.ts`
- **Description**: Probes whether native desktop authentication is enabled on the server.
- **Success Response (200 OK)**:
  ```json
  {
    "enabled": true,
    "protocol": 1
  }
  ```
- **Failure (503 Service Unavailable)**: If `ZTERMINAL_NATIVE_AUTH_ENABLED=0` or DB unavailable.

#### 9. `GET | POST /api/native/auth/authorize`
- **File**: `src/app/api/native/auth/authorize/route.ts`
- **Description**: User consent and authorization code grant endpoint.
- **GET Request**:
  - Parameters:
    - `client_id`: `"zterminal-windows"` or native client identifier.
    - `code_challenge_method`: Strict `"S256"`.
    - `code_challenge`: 43-character base64url SHA-256 hash.
    - `state`: 43-character base64url state string.
    - `redirect_uri`: `http://127.0.0.1:<port>/native/callback` (port `1024..65535`).
  - Behavior: If unauthenticated in browser, redirects 303 to `/native/sign-in?${query}`. If authenticated, renders HTML consent dialog with HMAC-signed `consent` token (5-minute expiry).
- **POST Request**:
  - Body: Form-encoded `consent=<hmac_token>&decision=approve|deny`.
  - Behavior:
    - On `approve`: Generates a single-use authorization code (60-second lifetime, max 5 pending per user) and redirects 303 to `${redirect_uri}?state=${state}&code=${code}`.
    - On `deny`: Redirects 303 to `${redirect_uri}?state=${state}&error=access_denied`.

#### 10. `POST /api/native/auth/token`
- **File**: `src/app/api/native/auth/token/route.ts`
- **Description**: Exchanges authorization code or refresh token for a short-lived access token and rotated refresh token.
- **Request Headers**: `Content-Type: application/json`
- **Grant Type 1: `authorization_code`**:
  ```json
  {
    "grant_type": "authorization_code",
    "client_id": "zterminal-windows",
    "code": "E9Melhoa2OwvFrGMTJguCH5DTW4KNfWDnIx5nWneBlU",
    "code_verifier": "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    "redirect_uri": "http://127.0.0.1:45123/native/callback"
  }
  ```
- **Grant Type 2: `refresh_token`**:
  ```json
  {
    "grant_type": "refresh_token",
    "client_id": "zterminal-windows",
    "refresh_token": "Vp4yWv87j_23nKlmnOpQrStUvWxYz0123456789-_AB"
  }
  ```
- **Success Response (200 OK)**:
  ```json
  {
    "token_type": "Bearer",
    "scope": "native:identity",
    "access_token": "a8B9cD0eF1gH2iJ3kL4mN5oP6qR7sT8uV9wX0yZ1a2B",
    "refresh_token": "c3D4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4yZ5a6B7cD",
    "access_expires_at": "2026-11-08T15:05:00.000Z",
    "expires_at": "2026-12-08T15:00:00.000Z",
    "session_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "user": {
      "id": "usr_9b1deb4d3b7d4bad",
      "name": "Alex Trader"
    }
  }
  ```
- **Error Responses**:
  - `400 Bad Request`: Code expired (>60s), code verifier mismatch, invalid redirect URI.
  - `401 Unauthorized`: Refresh token reused (revokes entire token family immediately).

#### 11. `GET /api/native/auth/session`
- **File**: `src/app/api/native/auth/session/route.ts`
- **Description**: Validates a native bearer access token and returns user identity.
- **Request Headers**: `Authorization: Bearer <43_char_access_token>`
- **Success Response (200 OK)**:
  ```json
  {
    "session_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "scope": "native:identity",
    "user": {
      "id": "usr_9b1deb4d3b7d4bad",
      "name": "Alex Trader"
    }
  }
  ```
- **Error (401 Unauthorized)**: Token expired (>300s), invalid, or revoked.

#### 12. `GET | POST /api/native/auth/devices`
- **File**: `src/app/api/native/auth/devices/route.ts`
- **Description**: Browser UI endpoint for inspecting and revoking active native desktop device sessions.
- **GET**: Renders HTML showing active sessions (`session.name`, `session.createdAt`).
- **POST**: Form submission `session_id=<uuid> | all` to revoke target or all device sessions.

#### 13. `POST /api/native/auth/revoke`
- **File**: `src/app/api/native/auth/revoke/route.ts`
- **Description**: Explicitly revokes a native session from the desktop app using its refresh token.
- **Request Body**:
  ```json
  {
    "refresh_token": "c3D4eF5gH6iJ7kL8mN9oP0qR1sT2uV3wX4yZ5a6B7cD"
  }
  ```
- **Success Response (200 OK)**:
  ```json
  {
    "revoked": true
  }
  ```

---

### 2.5 Cloud Workspaces & Sync

#### 14. `GET | POST | DELETE /api/cloud/workspaces`
- **File**: `src/app/api/cloud/workspaces/route.ts`
- **Description**: Synchronizes workspace layouts, chart configurations, and indicators with PostgreSQL. Features optimistic concurrency control via `expectedRevision`.
- **Payload Limits**: Max 8,000,000 bytes (8MB). Enforces `isSameOriginMutation` (blocks cross-site origins).

##### GET `/api/cloud/workspaces`
- **Query Parameters**:
  - `id` (optional): Fetch specific workspace by UUID.
  - `summary=1` (optional): Returns metadata-only summaries for fast workspace lists.
- **Success Response (200 OK - Summary)**:
  ```json
  {
    "workspaces": [
      {
        "id": "8f8b8981-d7d8-4f2e-9d29-c4e976db5712",
        "name": "Order Flow Execution",
        "starter": "chart",
        "symbol": "BTCUSDT",
        "timeframe": "5m",
        "marketProvider": "binance",
        "updatedAt": 1731078000000,
        "lastOpenedAt": 0,
        "ownerId": "usr_9b1deb4d3b7d4bad",
        "dirty": false
      }
    ]
  }
  ```

##### POST `/api/cloud/workspaces`
- **Headers**: `Content-Type: application/json`
- **Request Body**:
  ```json
  {
    "id": "8f8b8981-d7d8-4f2e-9d29-c4e976db5712",
    "name": "Order Flow Execution",
    "version": 3,
    "starter": "chart",
    "symbol": "BTCUSDT",
    "timeframe": "5m",
    "timezone": "UTC",
    "marketProvider": "binance",
    "chartDocuments": [],
    "expectedRevision": 4
  }
  ```
- **Success Response (200 OK / 201 Created)**:
  ```json
  {
    "workspace": {
      "id": "8f8b8981-d7d8-4f2e-9d29-c4e976db5712",
      "name": "Order Flow Execution",
      "updatedAt": "2026-11-08T15:00:00.000Z",
      "cloudState": {
        "revision": 5
      }
    }
  }
  ```
- **Error Codes**:
  - `401 Unauthorized`: `{ "code": "AUTH_REQUIRED" }`
  - `403 Forbidden`: `{ "code": "INVALID_ORIGIN" }`
  - `409 Conflict`: `{ "code": "REVISION_CONFLICT", "message": "Expected revision does not match" }`
  - `413 Payload Too Large`: `{ "code": "WORKSPACE_TOO_LARGE" }`

##### DELETE `/api/cloud/workspaces?id=<uuid>`
- **Success Response (200 OK)**:
  ```json
  {
    "success": true,
    "deletedId": "8f8b8981-d7d8-4f2e-9d29-c4e976db5712"
  }
  ```

---

### 2.6 User Profile

#### 15. `GET | PATCH /api/user/profile`
- **File**: `src/app/api/user/profile/route.ts`
- **Description**: Fetches or modifies user account information (display name, institutional avatar URL).

##### GET `/api/user/profile`
- **Success Response (200 OK)**:
  ```json
  {
    "profile": {
      "id": "usr_9b1deb4d3b7d4bad",
      "email": "trader@zterminal.com",
      "name": "Alex Trader",
      "image": "https://zterminal.com/avatars/trader.png",
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-11-08T12:00:00.000Z"
    }
  }
  ```

##### PATCH `/api/user/profile`
- **Body**: `{ "name"?: string, "image"?: string | null }` (max 500KB image URL/data URI).
- **Success Response (200 OK)**:
  ```json
  {
    "ok": true,
    "profile": {
      "id": "usr_9b1deb4d3b7d4bad",
      "email": "trader@zterminal.com",
      "name": "Alex Institutional",
      "image": "https://zterminal.com/avatars/trader.png",
      "updatedAt": "2026-11-08T15:10:00.000Z"
    }
  }
  ```

---

### 2.7 Institutional Connectors

#### 16. `POST /api/connectors/rithmic`
- **File**: `src/app/api/connectors/rithmic/route.ts`
- **Description**: Runtime validation boundary for Rithmic institutional credentials. Enforces strict rate limits (max 5 attempts/min per IP). Credentials are validated in memory and explicitly zeroed; never persisted, logged, or returned.
- **Request Body**:
  ```json
  {
    "userId": "trader@propfirm.com",
    "password": "SecretPassword123",
    "system": "Rithmic Paper Trading"
  }
  ```
- **Response (503 Service Unavailable)**:
  ```json
  {
    "ok": false,
    "state": "unavailable",
    "message": "Rithmic credentials were accepted for this request but were not stored. This deployment does not yet contain the official R | Protocol development kit and conformance-approved adapter required to connect.",
    "requires": [
      "Official Rithmic R | Protocol development kit",
      "Rithmic Test integration",
      "Conformance approval"
    ]
  }
  ```
- **Error (429 Too Many Requests)**: `{ "error": "Too many connection attempts. Please wait one minute." }`

---

### 2.8 Macroeconomic Calendar

#### 17. `GET /api/economic-calendar`
- **File**: `src/app/api/economic-calendar/route.ts`
- **Description**: Aggregates macroeconomic release schedules across BLS, BEA, FRED, and Finnhub with caching (`private, max-age=60, stale-while-revalidate=600`).
- **Query Parameters**:
  - `from`, `to`: ISO-8601 or `YYYY-MM-DD` (max 31-day window, within 1 year).
  - `currency`: Comma-separated list (e.g. `USD,EUR`).
  - `impact`: Comma-separated (`high`, `medium`, `low`).
  - `refresh=true`: Bypasses server-side cache.
- **Success Response (200 OK)**:
  ```json
  {
    "events": [
      {
        "id": "bls-cpi-2026-11",
        "title": "Consumer Price Index (MoM)",
        "currency": "USD",
        "impact": "high",
        "timestamp": 1731418200000,
        "actual": 0.2,
        "forecast": 0.3,
        "previous": 0.2,
        "source": "BLS"
      }
    ],
    "providers": [
      { "name": "BLS", "healthy": true },
      { "name": "BEA", "healthy": true },
      { "name": "FRED", "healthy": true }
    ]
  }
  ```

---

### 2.9 Quantitative Research Engine Proxy

#### 18. `GET /api/research-data`
- **File**: `src/app/api/research-data/route.ts`
- **Description**: Downloads verified historical datasets (2 to 20,000 candles) for local backtesting. Enforces strict boundary alignment and SHA-256 integrity hash verification.
- **Query Parameters**:
  - `provider`: `"binance"` | `"gateio"`.
  - `symbol`: e.g. `"BTCUSDT"`, `"BTC_USDT"`.
  - `timeframe`: `"1m"`, `"5m"`, `"15m"`, `"30m"`, `"1h"`, `"4h"`, `"1d"`.
  - `from`, `to`: Epoch milliseconds aligned to timeframe intervals.
- **Success Response (200 OK)**:
  ```json
  {
    "version": 1,
    "provider": "binance",
    "product": "perpetual",
    "symbol": "BTCUSDT",
    "timeframe": "1h",
    "from": 1704067200000,
    "to": 1704153600000,
    "bars": [
      { "t": 1704067200000, "o": 42000.0, "h": 42500.0, "l": 41900.0, "c": 42300.0, "v": 1200.5 }
    ],
    "hash": "7a35b0b2e84c988950c45155d376518177573d82a62886f76c965b83906a5996",
    "retrievedAt": 1731078000000
  }
  ```

#### 19. `GET /api/research-instrument`
- **File**: `src/app/api/research-instrument/route.ts`
- **Description**: Fetches official exchange trading rules (tick size, quantity step, contract multiplier, minimum notional) for backtesting simulations.
- **Query Parameters**: `provider` (`"binance"` | `"gateio"`), `symbol`.
- **Success Response (200 OK)**:
  ```json
  {
    "provider": "binance",
    "symbol": "BTCUSDT",
    "multiplier": 1.0,
    "quantityStep": 0.001,
    "tickSize": 0.1,
    "minimumQuantity": 0.001,
    "minimumNotional": 5.0,
    "verifiedAt": 1731078000000
  }
  ```

#### 20. `GET | POST /api/research/[...path]`
- **File**: `src/app/api/research/[...path]/route.ts`
- **Description**: Reverse proxy forwarding validation requests to the isolated Python Quant Engine (`RESEARCH_API_URL`).
- **Whitelisted Subpaths**: Only `POST /api/research/artifacts/validate` and `POST /api/research/pine/convert` are allowed.
- **Blocked Subpaths**: Calls to `/v1/jobs` or arbitrary paths are rejected with `503 Service Unavailable`:
  ```json
  {
    "code": "RESEARCH_JOBS_UNAVAILABLE",
    "error": "Cloud research jobs are unavailable until account ownership is enforced by the research service."
  }
  ```

---

### 2.10 Binary Releases Distribution

#### 21. `GET /api/releases/helper`
- **File**: `src/app/api/releases/helper/route.ts`
- **Description**: Returns download metadata for the Windows Research Helper background binary.
- **Success Response (200 OK)**:
  ```json
  {
    "available": true,
    "version": "1.2.0",
    "downloadUrl": "https://releases.zterminal.com/helper/zterminal-helper-setup.exe",
    "checksum": "sha256:d8b2...9f"
  }
  ```

#### 22. `GET /api/releases/windows`
- **File**: `src/app/api/releases/windows/route.ts`
- **Description**: Returns download metadata for the Windows native installer.
- **Success Response (200 OK)**:
  ```json
  {
    "available": true,
    "version": "1.4.2",
    "downloadUrl": "https://releases.zterminal.com/desktop/ZTerminal-Setup-1.4.2.exe",
    "checksum": "sha256:4a8c...1e"
  }
  ```

#### 22b. `GET /api/releases/linux`
- **File**: `src/app/api/releases/linux/route.ts`
- **Description**: Returns fail-closed download metadata for the Linux desktop preview package (`ZTERMINAL_LINUX_RELEASE_PUBLISH_ENABLED`, `ZTERMINAL_LINUX_RELEASE_MANIFEST_JSON`, `ZTERMINAL_LINUX_RELEASE_ALLOWED_HOSTS`).
- **Success Response (200 OK)**:
  ```json
  {
    "available": true,
    "platform": "linux",
    "architecture": "amd64",
    "channel": "preview",
    "format": "deb",
    "version": "0.2.1",
    "filename": "ZTerminal_0.2.1_amd64.deb",
    "download_url": "https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb",
    "checksum_url": "https://github.com/zephyriaa/zterminal/releases/download/desktop-v0.2.1/ZTerminal_0.2.1_amd64.deb.sha256",
    "release_notes_url": "https://github.com/zephyriaa/zterminal/releases/tag/desktop-v0.2.1",
    "sha256": "902b52d1cf4351f168d903a4eec23940a2fd2bc7b101d0a03d74d5f27e309712",
    "size_bytes": 21858234,
    "signed": false
  }
  ```
- **Unavailable Response (503 Service Unavailable)**:
  ```json
  {
    "available": false,
    "reason": "LINUX_RELEASE_PUBLISHING_DISABLED"
  }
  ```

---

### 2.11 Architectural Tombstones & Retired Routes

#### 23. `POST /api/backtest`
- **File**: `src/app/api/backtest/route.ts`
- **Status**: `410 Gone` (Always)
- **Response**:
  ```json
  {
    "error": "The legacy ZS backtest endpoint is retired. Validate Python source and queue a research job through the Python Research API.",
    "code": "ZS_BACKTEST_RETIRED",
    "dataStatus": "UNAVAILABLE"
  }
  ```

#### 24. `POST /api/strategy`
- **File**: `src/app/api/strategy/route.ts`
- **Status**: `410 Gone` (Always)
- **Response**:
  ```json
  {
    "error": "ZScript compilation is retired. Use /api/research/artifacts/validate for Python research artifacts.",
    "code": "ZS_COMPILATION_RETIRED"
  }
  ```

---

## 3. Socket.IO Market Data Gateway (`mini-services/market-data`)

The Market Data Gateway acts as a multiplexed streaming bridge between client interfaces and raw upstream exchange WebSockets.

### 3.1 Architecture, Transport, and CORS Policy
- **Runtime**: Node.js / Bun (`mini-services/market-data/index.ts`)
- **Port**: `process.env.MARKET_DATA_PORT` (Default: `3003`)
- **Transport**: Socket.IO v4 over WebSocket / HTTP long-polling fallback (`/socket.io`)
- **Heartbeat Config**:
  - `pingInterval`: 25,000 ms (25s)
  - `pingTimeout`: 20,000 ms (20s)
- **CORS Allowed Origins**: Verified against `resolveGatewayOrigins(NODE_ENV, ALLOWED_ORIGIN)` (Defaults to `http://localhost:3000`).
- **Subscription Capacity**: Max 8 active instrument subscriptions per client socket.

---

### 3.2 Inbound Client Events

#### 1. `subscribe`
- **Direction**: Client -> Gateway
- **Payload Schema**:
  ```json
  {
    "symbol": "BTCUSDT",
    "types": ["trade", "quote", "depth", "derivatives", "liquidation"],
    "provider": "binance"
  }
  ```
- **Acknowledgment Callback**:
  ```json
  {
    "ok": true,
    "symbol": "BTCUSDT",
    "provider": "binance"
  }
  ```
  *(Or `{ "ok": false, "error": "Selected venue is not served by this gateway" }`)*

#### 2. `unsubscribe`
- **Direction**: Client -> Gateway
- **Payload Schema**:
  ```json
  {
    "symbol": "BTCUSDT"
  }
  ```

#### 3. `health`
- **Direction**: Client -> Gateway
- **Payload**: `{ "symbol": "BTCUSDT" }`
- **Acknowledgment Callback**: Emits current `FeedHealth` status for the instrument.

---

### 3.3 Outbound Server Events

#### 1. `"state"`
Broadcasts overall provider gateway connectivity.
```json
{
  "state": "live",
  "provider": "binance",
  "environment": "live",
  "dataStatus": "LIVE",
  "reason": null,
  "at": 1731078000000
}
```

#### 2. `"contracts"`
Emitted upon socket connection; lists supported instruments for the active gateway venue.
```json
[
  {
    "root": "BTC",
    "symbol": "BTCUSDT",
    "description": "Binance USDⓈ-M BTC/USDT Perpetual",
    "exchange": "BINANCE",
    "product": "perpetual",
    "tickSize": 0.1,
    "tickValue": 0.1,
    "multiplier": 1,
    "currency": "USDT",
    "session": "crypto",
    "supportsDepth": true,
    "supportsMBO": false,
    "quantityStep": 0.001,
    "verified": true
  }
]
```

#### 3. `"trade"`
Normalized time & sales execution.
```json
{
  "type": "trade",
  "provider": "binance",
  "environment": "live",
  "symbol": "BTCUSDT",
  "exchange": "BINANCE",
  "timestamp": 1731078000150,
  "sequence": 482910482,
  "price": 88540.2,
  "quantity": 0.145,
  "quantityUnit": "base",
  "side": "buy",
  "conditions": ["raw-trade", "seller-maker"]
}
```

#### 4. `"quote"`
Top-of-book best bid/offer.
```json
{
  "type": "quote",
  "provider": "binance",
  "environment": "live",
  "symbol": "BTCUSDT",
  "exchange": "BINANCE",
  "timestamp": 1731078000120,
  "sequence": 9582014,
  "bid": 88540.1,
  "ask": 88540.2,
  "bidSize": 12.45,
  "askSize": 8.12
}
```

#### 5. `"depth"`
L2 aggregated order book levels (up to 500 levels).
```json
{
  "type": "depth",
  "provider": "binance",
  "environment": "live",
  "symbol": "BTCUSDT",
  "exchange": "BINANCE",
  "timestamp": 1731078000100,
  "sequence": 9582014,
  "levels": [
    { "price": 88540.1, "size": 12.45, "side": "buy" },
    { "price": 88540.2, "size": 8.12, "side": "sell" }
  ]
}
```

#### 6. `"derivatives"`
Mark price, index price, funding rates, and open interest.
```json
{
  "type": "derivatives",
  "provider": "binance",
  "environment": "live",
  "symbol": "BTCUSDT",
  "exchange": "BINANCE",
  "timestamp": 1731078000000,
  "markPrice": 88538.5,
  "indexPrice": 88535.1,
  "fundingRate": 0.0001,
  "nextFundingTime": 1731081600000,
  "openInterest": 78450.25,
  "openInterestTimestamp": 1731078000000,
  "openInterestStatus": "live"
}
```

#### 7. `"liquidation"`
Exchange-declared forced order closures.
```json
{
  "type": "liquidation",
  "provider": "binance",
  "environment": "live",
  "symbol": "BTCUSDT",
  "exchange": "BINANCE",
  "timestamp": 1731078000500,
  "sequence": 149204,
  "side": "sell",
  "orderType": "LIMIT",
  "status": "FILLED",
  "quantity": 2.5,
  "filledQuantity": 2.5,
  "averagePrice": 88100.0,
  "lastFilledPrice": 88100.0
}
```

---

## 4. Exchange Streaming WebSocket Protocols

ZTerminal supports both direct client-side ingestion and gateway proxying for 5 major crypto venues.

---

### 4.1 Binance USDⓈ-M Futures WebSocket
- **Endpoints**:
  - Combined stream: `wss://fstream.binance.com/public/stream`
  - Direct individual streams: `wss://fstream.binance.com/public/ws`
- **Subscription Payload**:
  ```json
  {
    "method": "SUBSCRIBE",
    "params": [
      "btcusdt@depth@100ms",
      "btcusdt@trade",
      "btcusdt@bookTicker",
      "btcusdt@markPrice@1s",
      "btcusdt@forceOrder"
    ],
    "id": 1
  }
  ```
- **Depth Packet Schema (`depthUpdate`)**:
  ```json
  {
    "e": "depthUpdate",
    "E": 1731078000100,
    "T": 1731078000095,
    "s": "BTCUSDT",
    "U": 4829101,
    "u": 4829150,
    "pu": 4829100,
    "b": [["88500.10", "1.250"], ["88500.00", "0.000"]],
    "a": [["88500.20", "2.100"]]
  }
  ```
- **Aggregated Trade Schema (`trade` / `aggTrade`)**:
  ```json
  {
    "e": "trade",
    "E": 1731078000150,
    "T": 1731078000148,
    "s": "BTCUSDT",
    "t": 9820194,
    "p": "88500.10",
    "q": "0.050",
    "m": false
  }
  ```
  *(Note: `m = true` indicates buyer is maker, hence aggressor side is `sell`).*

---

### 4.2 Gate.io USDT Perpetual Futures WebSocket
- **Endpoint**: `wss://fx-ws.gateio.ws/v4/ws/usdt`
- **Handshake Header**: `X-Gate-Size-Decimal: 1`
- **Subscription Payload**:
  ```json
  {
    "time": 1731078000,
    "channel": "futures.order_book_update",
    "event": "subscribe",
    "payload": ["BTC_USDT", "100ms", "100"]
  }
  ```
- **Additional Subscribed Channels**:
  - `futures.trades` (`payload: ["BTC_USDT"]`)
  - `futures.candlesticks` (`payload: ["1m", "BTC_USDT"]`)
  - `futures.book_ticker` (`payload: ["BTC_USDT"]`)
- **Heartbeat Frame**:
  ```json
  {
    "time": 1731078000,
    "channel": "futures.ping",
    "event": "",
    "payload": []
  }
  ```

---

### 4.3 Bybit Linear Perpetual WebSocket
- **Endpoint**: `wss://stream.bybit.com/v5/public/linear`
- **Subscription Payload**:
  ```json
  {
    "op": "subscribe",
    "req_id": "1001",
    "args": [
      "orderbook.50.BTCUSDT",
      "publicTrade.BTCUSDT",
      "tickers.BTCUSDT"
    ]
  }
  ```
- **Heartbeat Payload**:
  ```json
  {
    "op": "ping"
  }
  ```
- **Delta Update Schema**:
  ```json
  {
    "topic": "orderbook.50.BTCUSDT",
    "type": "delta",
    "ts": 1731078000200,
    "data": {
      "s": "BTCUSDT",
      "b": [["88500.10", "1.500"]],
      "a": [["88500.20", "0.000"]],
      "u": 982015,
      "seq": 48201951
    }
  }
  ```

---

### 4.4 OKX Public WebSocket (USDT Swaps)
- **Endpoint**: `wss://ws.okx.com/ws/v5/public`
- **Subscription Payload**:
  ```json
  {
    "op": "subscribe",
    "args": [
      { "channel": "books", "instId": "BTC-USDT-SWAP" },
      { "channel": "trades", "instId": "BTC-USDT-SWAP" },
      { "channel": "tickers", "instId": "BTC-USDT-SWAP" }
    ]
  }
  ```
- **Heartbeat Protocol**:
  - Client transmits raw text string: `"ping"`
  - OKX server responds with raw text string: `"pong"`

---

### 4.5 Coinbase Advanced Trade WebSocket
- **Endpoint**: `wss://advanced-trade-ws.coinbase.com`
- **Subscription Payload**:
  ```json
  {
    "type": "subscribe",
    "product_ids": ["BTC-USD"],
    "channel": "level2"
  }
  ```
  *(Also subscribed to `"ticker"` channel).*
- **L2 Batch Update Schema**:
  ```json
  {
    "channel": "l2_data",
    "client_id": "",
    "timestamp": "2026-11-08T15:00:00.123Z",
    "sequence_num": 149204,
    "events": [
      {
        "type": "update",
        "product_id": "BTC-USD",
        "updates": [
          { "side": "bid", "price_level": "88500.10", "new_quantity": "1.5" }
        ]
      }
    ]
  }
  ```

---

### 4.6 Precision, Tick Sizes, Multipliers & Contract Units Matrix

| Exchange / Venue | Root Symbol | Canonical Symbol | Native Symbol | Product Type | Tick Size | Multiplier | Quantity Step | Volume Unit |
|---|---|---|---|---|---|---|---|---|
| **Binance USDⓈ-M** | BTC | `BTCUSDT` | `BTCUSDT` | Perpetual | `0.1` | `1.0` | `0.001` | Base (BTC) |
| **Gate.io Futures** | BTC | `BTCUSDT` | `BTC_USDT` | Perpetual | `0.1` | `0.0001` | `1.0` | Contracts |
| **Bybit Linear** | BTC | `BTCUSDT` | `BTCUSDT` | Perpetual | `0.1` | `1.0` | `0.001` | Base (BTC) |
| **OKX Perpetual** | BTC | `BTCUSDT` | `BTC-USDT-SWAP` | Perpetual | `0.1` | `0.01` | `1.0` | Contracts |
| **Coinbase Adv** | BTC | `BTCUSD` | `BTC-USD` | Spot | `0.01` | `1.0` | `0.00000001` | Base (BTC) |

---

### 4.7 Order Book Resynchronization State Machines

Maintaining an L2 order book requires strict sequence validation and snapshot reconstitution.

#### Binance Futures Resync State Machine:
```
           +-----------------------+
           |     DISCONNECTED      |
           +-----------------------+
                       |
                       | WebSocket Connected
                       v
           +-----------------------+
           |      BUFFERING        | <-----+
           | Buffer depthUpdate    |       | Sequence gap
           | events in memory      |       | (pu != prev_u)
           +-----------------------+       |
                       |                   |
                       | Fetch REST Snapshot:
                       | GET /fapi/v1/depth?symbol=BTCUSDT&limit=500
                       v
           +-----------------------+       |
           |      RECONCILING      |       |
           | 1. Discard diffs with |       |
           |    u <= lastUpdateId  |       |
           | 2. Find first diff:   |       |
           |    U <= id+1 <= u     |-------+
           | 3. If missing, fail   |
           +-----------------------+
                       |
                       | Continuity Confirmed
                       v
           +-----------------------+
           |         LIVE          |
           | Apply incremental     |-------+
           | updates: pu == prev_u |       | Sequence break
           +-----------------------+       | or buffer reset
                       |                   |
                       +-------------------+
```

#### Exchange Sequence Integrity Rules:
1. **Binance**: Every incoming delta must satisfy `pu === previous_u`. If `pu !== previous_u`, trigger immediate book reset, set status to `stale`, and re-fetch REST depth snapshot.
2. **Gate.io**: Sequence updates arrive in `futures.order_book_update`. First packet contains full window; subsequent packets contain incremental changes. If update sequence skips, reset book and re-request `order_book_update`.
3. **Bybit**: First packet is `type: "snapshot"`. Deltas follow with `type: "delta"`. If `u === 1` inside a delta packet, Bybit has forced an internal reset; client must terminate socket and reconnect.
4. **OKX**: First packet has `action: "snapshot"` and `prevSeqId: -1`. Subsequent updates have `action: "update"`. If `prevSeqId !== previous.seqId`, stream is invalid; terminate socket.

---

## 5. Heartbeat, Keep-Alive, & Timeout Deadman Matrix

To avoid silent TCP stalls and zombie connections, every transport layer enforces precise ping/pong deadlines:

| Transport Layer / Venue | Heartbeat Mechanism | Transmission Interval | Deadman Silence Timeout | Unacked Req Timeout | Failure Action |
|---|---|---|---|---|---|
| **Socket.IO Gateway** | Engine.io Ping/Pong Frame | `25,000 ms` (25s) | `20,000 ms` (20s) | — | Server disconnects socket, purges subscriptions |
| **Binance (Gateway)** | WS Ping frame (`ws.ping()`) | `5,000 ms` (5s) | `30,000 ms` (30s) | — | `ws.terminate()`, exponential backoff reconnect |
| **Binance (Browser)** | Passive incoming frame watchdog | N/A (Server pushes) | `20,000 ms` (20s) | — | Reconnects WebSocket with random jitter |
| **Gate.io Futures** | WS Ping + App `futures.ping` | `5,000 ms` (5s) | `30,000 ms` (30s) | — | `ws.terminate()`, exponential backoff reconnect |
| **Bybit Linear** | App JSON: `{"op":"ping"}` | `20,000 ms` (20s) | `45,000 ms` (45s) | `10,000 ms` (10s) | `socket.terminate()`, retry delay (1s..30s) |
| **OKX Swaps** | Text string: `"ping"` | `20,000 ms` (20s) | `30,000 ms` (30s) | `10,000 ms` (10s) | `socket.terminate()`, retry delay (1s..30s) |
| **Coinbase Advanced** | Incoming frame watchdog | N/A (Server pushes) | `20,000 ms` (20s) | — | Closes socket, rebuilds level2 books |
| **Python Quant API** | HTTP `/ready` & `/health` | On demand / 10s | `5,000 ms` (5s) | — | Marks service `DEGRADED`, denies job submission |
| **Local Helper (47321)**| HTTP `/v1/capabilities` | On session connect | `15,000 ms` (15s) | — | Marks local research agent `UNAVAILABLE` |
| **Native PKCE Auth Code** | Database record | Single-use | `60,000 ms` (60s) | — | Code purged; exchange returns `NativeGrantError` |
| **Native Access Token** | Database hash | Header `Bearer ...`| `300,000 ms` (5m) | — | Returns `401 Unauthorized`; client must refresh |
| **Native Refresh Token**| Rotated Token Family | Token grant exchange| `30 days` absolute | — | Token rotation; reuse revokes entire family |

### Reconnection Backoff Algorithm
For all exchange WebSockets, reconnection employs exponential backoff with full jitter:
```
reconnectAttempt = min(reconnectAttempt + 1, 5)
cappedInterval   = min(30000, 1000 * 2^reconnectAttempt)
jitteredDelay    = round(cappedInterval * (0.75 + random() * 0.5))
```

---

## 6. Native Desktop OAuth 2.0 PKCE Authentication Protocol

### 6.1 Security Rationale & Threat Model
Embedded webviews (WebKitGTK / Wry) should never directly prompt for or store user passwords or Google session credentials. ZTerminal uses the RFC 7636 / RFC 8252 OAuth 2.0 PKCE Loopback pattern.

```
+----------------------------------------------------------------------------------------------------+
|                                    Native PKCE Authentication Flow                                 |
+----------------------------------------------------------------------------------------------------+

 Native Desktop App (Rust)               Default Linux Browser                      ZTerminal Server
        |                                        |                                         |
        | 1. Generate code_verifier (random)     |                                         |
        |    code_challenge = S256(verifier)     |                                         |
        |    Start HTTP Server on 127.0.0.1:PORT |                                         |
        |                                        |                                         |
        | 2. Open default browser via xdg-open:  |                                         |
        |    /api/native/auth/authorize?         |                                         |
        |    client_id=zterminal-windows&        |                                         |
        |    code_challenge=...&                 |                                         |
        |    redirect_uri=http://127.0.0.1:PORT/native/callback                            |
        |--------------------------------------->|                                         |
        |                                        | 3. GET /api/native/auth/authorize       |
        |                                        |---------------------------------------->|
        |                                        |                                         | User logs in /
        |                                        |                                         | confirms consent
        |                                        | 4. POST /api/native/auth/authorize      |
        |                                        |    (decision=approve)                   |
        |                                        |---------------------------------------->|
        |                                        |                                         |
        |                                        | 5. 303 Redirect to loopback:            |
        |                                        |    http://127.0.0.1:PORT/native/callback|
        |                                        |    ?code=AUTH_CODE&state=...            |
        |                                        |<----------------------------------------|
        |                                        |                                         |
        | 6. HTTP GET /native/callback           |                                         |
        |<---------------------------------------|                                         |
        |    Respond with HTML "Auth Successful" |                                         |
        |    Shutdown local loopback HTTP server |                                         |
        |                                                                                  |
        | 7. POST /api/native/auth/token                                                   |
        |    { grant_type: "authorization_code", code, code_verifier, redirect_uri }       |
        |--------------------------------------------------------------------------------->|
        |                                                                                  |
        | 8. 200 OK: { access_token (5m), refresh_token (30d), user, session_id }          |
        |<---------------------------------------------------------------------------------|
        |                                                                                  |
        | 9. Store tokens in OS Keyring (Secret Service / libsecret on Linux)             |
        v                                                                                  v
```

### 6.2 Token Rotation, Family Tracking & Instant Revocation
- **Access Token**: Valid for 300 seconds (5 minutes). Stored only in memory.
- **Refresh Token**: Valid for 30 days. When refreshed via `grant_type="refresh_token"`, the existing refresh token is invalidated, and a new rotated refresh token is issued.
- **Reuse Detection**: All refresh tokens belong to a `TokenFamily`. If a previously consumed refresh token is presented again (indicating token theft or replay), the database immediately revokes the **entire token family** and terminates the `NativeDeviceSession`.

---

## 7. Native Linux Desktop Integration Design (Tauri v2 + Rust)

### 7.1 WebKitGTK / Wry Bottleneck Analysis & CSP Enforcement
In Tauri v2 on Linux (Ubuntu 22.04 / 24.04), the presentation layer runs on WebKitGTK 4.1 (`wry`).
1. **CSP Constraint**:
   `src-tauri/tauri.conf.json` enforces:
   ```json
   "csp": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'self'; form-action 'none'"
   ```
   Direct browser WebSocket connections to external exchange IPs (`stream.binance.com`) are blocked by `connect-src ipc: http://ipc.localhost;`.
2. **Main Thread Saturation**:
   Streaming raw 100ms L2 depth diffs (500 levels) and thousands of trade ticks per second into the WebKitGTK JavaScript event loop causes micro-stuttering, canvas redraw latency, and memory bloat.

### 7.2 Native Rust Tokio Ingestion Core
To eliminate overhead and satisfy CSP, WebSocket ingestion must run natively in the Rust core:
1. `crates/zt-adapters`: Uses `tokio-tungstenite` to connect directly to public exchange endpoints (`wss://fstream.binance.com`, `wss://fx-ws.gateio.ws`).
2. `crates/zt-protocol`: Deserializes frames into zero-copy, compact binary structures (`TradeEvent`, `Bar`) with integer tick and quantity units:
   ```rust
   pub struct TradeEvent {
       pub header: EventHeader,
       pub symbol_id: u32,
       pub timestamp_ns: u64,
       pub price_ticks: i64,
       pub quantity: i64,
       pub aggressor_side: AggressorSide,
   }
   ```
3. `crates/zt-storage`: Persists contiguous trade slices into memory-mapped immutable segments (`SegmentStore`), providing instant offline historical replay without database access.

### 7.3 Throttling, 60 FPS Batching, and Tauri v2 IPC Channels
Rather than bombarding WebKitGTK with every individual trade tick:
1. **Batching**: The Rust background task buffers trades over a 16ms window (60 FPS refresh rate).
2. **Streaming Channels**: Feeds data into the frontend using Tauri v2 Channels (`tauri::ipc::Channel<T>`), which stream serialized batches across the IPC boundary with minimal latency.
3. **Depth Throttling**: The full 500-level order book is maintained in Rust; only the top 50 bid/ask levels are emitted to the Canvas renderer at 60 FPS.

### 7.4 Rust IPC Command Contract for Tauri v2
The native backend in `src-tauri/src/commands.rs` exposes these verified commands to the frontend:

```rust
// Linux Window Controls (Handling Client-Side Decorations / Frameless UI)
#[tauri::command]
pub async fn minimize_window(window: tauri::WebviewWindow) -> Result<(), String>;

#[tauri::command]
pub async fn maximize_window(window: tauri::WebviewWindow) -> Result<(), String>;

#[tauri::command]
pub async fn close_window(window: tauri::WebviewWindow) -> Result<(), String>;

#[tauri::command]
pub async fn resize_window(window: tauri::WebviewWindow, width: f64, height: f64) -> Result<(), String>;

// High-Throughput Market Data Feeds
#[tauri::command]
pub async fn stream_market_data(
    symbol: String,
    provider: String,
    on_event: tauri::ipc::Channel<NormalizedMarketEvent>,
) -> Result<(), String>;

// Local Workspaces & System Sync
#[tauri::command]
pub async fn fetch_dashboard_data() -> Result<DashboardData, String>;

#[tauri::command]
pub async fn trigger_sync(id: String) -> Result<SyncStatus, String>;
```

---

## 8. Verification and Invalidation Criteria

An implementation complies with this specification if and only if:
1. **REST Completeness**: All 25 routes in `src/app/api` respond with the exact schemas, header rules, and status codes documented in Section 2.
2. **WebSocket Robustness**: The market data gateway and exchange stream adapters pass ping/pong heartbeats within the deadlines defined in Section 5, reconnecting automatically upon silence.
3. **Order Book Integrity**: Out-of-order sequence IDs (`pu !== previous_u` on Binance, broken `seqId` on OKX) trigger immediate book rebuilds and never manufacture synthetic liquidity.
4. **Desktop Native Auth**: The OAuth 2.0 PKCE flow completes via loopback on `127.0.0.1:<port>/native/callback`, rotates refresh tokens on exchange, and instantly revokes reused tokens.
5. **Strict Desktop CSP**: The native Linux desktop runs with `connect-src ipc: http://ipc.localhost;`, receiving all high-throughput market data through native Rust Tokio streams over Tauri v2 IPC channels.
