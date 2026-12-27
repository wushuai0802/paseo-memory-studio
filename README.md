# Memory Studio for Paseo

Open-source, privacy-first shared memory, zero-token context guard, two-mode session relay handoff, and visual Memory Studio console plugin for [Paseo](https://paseo.sh).

## Architecture Overview

```text
+-------------------------------------------------------------------+
|  Paseo App / Agent Runtime                                        |
|  +- client/            React Native UI (Timeline, Pill, Panel)    |
|  +- index.client.tsx   Context Guard polling & Handoff triggers   |
+---------------------------------+---------------------------------+
                                  | Paseo RPC & Subscriptions
+---------------------------------v---------------------------------+
|  index.server.ts & server/                                        |
|  +- context-builder.ts      Scope detection & prompt injection    |
|  +- context-guard.ts        Zero-token threshold evaluation       |
|  +- handoff-orchestrator.ts Fast Extract (0-token) & Clean Relay  |
|  +- web-console.ts          Local HTTP UI (127.0.0.1 default)     |
|  +- storage/                                                      |
|     +- local-store.ts       Zero-config SQLite WAL + JSON fallback|
|     +- self-hosted-store.ts HTTP adapter for mcp-memory-service   |
|     +- cloud-store.ts       Reserved interface stub (offline v1)  |
+---------------------------------+---------------------------------+
                                  |
                        +---------v---------+
                        | server/web-dist/  |  Self-hosted React 19
                        | React Flow + RRP  |  + Tailwind v4 console
                        +-------------------+
```

## Features

- **Zero-Config Local Storage (`local`)**: Works immediately out of the box with Node's native `node:sqlite` WAL database inside `$PASEO_HOME/plugin-data/memory-studio/` and falls back automatically to atomic JSON (`memory-store.json`) if SQLite is unavailable.
- **Self-Hosted HTTP Backend (`self-hosted`)**: Connects seamlessly to your own [`mcp-memory-service`](https://github.com/doobidoo/mcp-memory-service) deployment via configurable endpoint, bearer token / API key, and timeout settings.
- **Extensible Cloud Interface (`cloud` stub)**: Clean `MemoryStorageProvider` contract in [`server/storage/types.ts`](server/storage/types.ts) ready for future managed cloud sync backends (`cloud-store.ts` performs zero network calls in v1.x).
- **Workspace & Store Routing**: Separates memories into `work`, `personal`, `global`, `default`, or any lowercase custom store registered in `project-registry.json`, with `slot:<project>:master` canonical baseline pointers.
- **Zero-Token Context Guard & Relay Handoff v2**: Monitors context fill ratio, compaction cycles, turns, and escalated critical tiers (`[80, 88, 93]%`); offers **Fast Extract** (0-token timeline extract + secret redaction + read-only `.git/HEAD` branch/worktree snapshot + archive + fresh session) and **Clean Relay** (summary quality gate with anchor supplement). Auto-detects pending user decisions (`standby` receipt card vs `continue`), preserves chain-level `originRequest`, deduplicated `pinnedConstraints`, pinned `anchorTitle`, and lossless multiline `roleCharter` (surviving `resetChain`), tracks multi-hop chain tips with cycle protection, falls back to provider defaults on model validation errors, defers archiving busy source sessions via background idle polling (re-archiving locked tabs if woken), emits Orbit-compatible `guard-alert` timeline fallback cards (hidden on desktop to prevent duplicates, with 3 scoped in-plugin RPC buttons and 72h `expiresAt` for Orbit v2.11+) with strict 3-segment `paseo://h/<serverId>/agent/<agentId>` deep links, native `link` buttons on handoff cards with deduplicated summaries (plus RPC feedback messages and `already_handed_off` deep links), and offers 3-mode auto-relay (`ask` default | `critical` | `auto`).
- **Native Agent Tools (`defineAgentTool`)**: Exposes `memory_studio_search`, `memory_studio_context`, `memory_studio_store`, and `memory_studio_guard_status` via `agent.open.before` (controlled by `agentToolsEnabled`, default `true`) so desktop and Orbit mobile sessions can proactively search/store memories and summon user-confirmed handoff action cards without client bundles. Disabled automatically in sensitive directories, omits `memory_studio_store` on locked sessions, respects `disabledTools`, and never runs handoffs or archives autonomously.
- **Self-Hosted Web Studio Console**: Interactive React Flow mindmap brain-dump router, workspace context preview & todo toggling, structured `Wrong -> Right` pitfall archive, consolidation cleanup (protecting `canonical`, `mistake-note`, `pending-note`, `user-preference`, and `slot:*` records while allowing TTL `slot:global:quota-radar` rotation), mobile-friendly Handoff Guard console (`?tab=handoff&agentId=<id>`, linked on timeline cards only when verified private-network access is enabled so `127.0.0.1` dead links are omitted, behind the same non-loopback 401 auth boundary), bilingual **TTL Quota & Reset Radar** modal (`GET/POST /api/radar`, `POST /api/radar/clear`), workspace path breaker testing, and redacted audit log inspection.
- **TTL Quota & Reset Radar**: Stores temporary expiring global advisories (`slot:global:quota-radar`) purely inside `local` or `self-hosted` storage (zero outbound scraping). Injects a single compact line on session launch while active, auto-archives superseded entries, fails closed after expiration, and exposes an opt-in Paseo Usage panel source (`enableQuotaRadarUsageSource`, default `false`).
- **Bilingual (`en` / `zh-CN`)**: English default UI, schema descriptions, glossary QA, and documentation with complete Simplified Chinese localization.

## Repository Layout

| Path | Role |
| --- | --- |
| `paseo-plugin.json` | Paseo plugin manifest (`id: "memory-studio"`, bilingual translations) |
| `OVERVIEW.md` / `OVERVIEW.zh-CN.md` | Paseo Plugin Registry descriptions (EN default + zh-CN) |
| `shared/` | Shared registry defaults, workspace path/secret guards, Zod contracts, i18n dictionary |
| `server/storage/` | Pluggable `MemoryStorageProvider` implementations (`local`, `self-hosted`, `cloud` stub) |
| `server/` | Context builder, context guard, handoff orchestrator, insights, glossary QA, HTTP server |
| `client/` | Strict React Native UI primitives (sidebar panel, timeline card, modal, footer pill, settings) |
| `web/` | Vite + React 19 + Tailwind v4 + React Flow source for the self-hosted Web Console |
| `server/web-dist/` | Prebuilt static assets served locally (zero external CDN requests) |
| `tests/` | Node test suite and privacy/store compliance audits |

## Development & Verification

Prerequisites: Node.js `>= 22.0.0` (Node `24+` recommended for built-in `node:sqlite`) and npm.

```bash
# Install root and web UI dependencies
npm install
npm --prefix web install

# Typecheck plugin server, shared modules, and React Native client
npm run typecheck

# Typecheck and build the self-hosted Web Console into server/web-dist/
npm --prefix web run typecheck
npm run build:web

# Run unit, integration, and privacy/store compliance tests
npm test
```

## Configuration Summary

Settings are exposed cleanly in Paseo's plugin settings panel (via `shared/contracts.ts`):

- **Storage & Routing**: `storageMode` (`local` default | `self-hosted` | `cloud`), `selfHostedEndpoint`, `allowToolCredentialProbe` (default `false`), `projectRegistryPath`, `cloudEndpoint`
- **Context Injection & Tools**: `injectOnOpen`, `agentToolsEnabled` (default `true`), per-harness toggles (`injectClaude`, `injectCodex`, `injectAntigravity`), `maxInjectChars` (`1800`), `injectTimeoutMs` (`2500`), `defaultStore` (`all`)
- **Context Guard & Handoff**: `handoffGuardEnabled`, `guardContextPctThreshold` (`45%`), `guardCriticalPct` (`80%`), `guardCriticalTiers` (`[80, 88, 93]`), `handoffAutoMode` (`ask` default | `critical` | `auto`), `handoffMaxAutoRelayRounds` (`12`), `handoffMinRelayIntervalSteps` (`3`), `handoffAutoStandbyOnSoftStop` (`false`), `handoffTimelineGuardAlerts` (`true`), `handoffNotifyOnWarning` (`false`), cooldown & escalation controls, `handoffArchiveSourceDefault` (`true`)
- **Web Console & Optional Integrations**: `webConsoleEnabled` (`true`), `webConsolePort` (`6768`), `webConsoleBindPrivateNet` (`false`), `enableBotsIntegration` (`false`), `enableQuotaRadarUsageSource` (`false`), `locale` (`en` | `zh-CN`)

## Security & Privacy Model

- **Verified Tailscale Binding & No `0.0.0.0`**: `MemoryWebConsoleServer` binds `127.0.0.1` by default and never listens on `0.0.0.0`. Opt-in private-network binding matches only explicitly verifiable Tailscale interface names via `node:os` (no `child_process` calls) and refuses to fall back to unrelated `100.64.0.0/10` carrier interfaces or generic `utunN` tunnels; when unverified, it stays strictly on `127.0.0.1` and reports the fallback reason in settings.
- **Mandatory Non-Loopback Auth**: Passwordless access requires both `req.socket.remoteAddress` and `req.socket.localAddress` to be loopback (`127.0.0.1` or `::1`). Non-loopback requests can access only the static shell, `GET /api/auth/status`, `POST /api/auth/login`, and `POST /api/auth/logout`; all other `/api/*` routes require either a 256-bit `Authorization: Bearer <token>` header or an `HttpOnly; SameSite=Strict; Path=/` session cookie (`web-console-token.json`, `0600` permissions, never accepted via `?token=`). One-click unlock links use URL fragment `#token=` (stripped immediately via `history.replaceState`), paired with byte-length-guarded `timingSafeEqual`, login rate limiting, token rotation (revoking active sessions), `Host` validation, and `X-Memory-Studio: 1` CSRF protection.
- **Credential & Path Isolation**: Directories matching credential patterns (`/.ssh/`, `/.aws/`, `/.gnupg/`, `/.codex/`, `/.claude/`, `/secrets/`, etc.) automatically trip the workspace breaker. Secret patterns (`sk-`, `Bearer`, `github_pat_`, private keys, password literals) are rejected or redacted across stored memories, drafts, handoffs, and audit logs.
- **No Unsolicited Reads**: Opt-in integrations (`allowToolCredentialProbe`, `enableBotsIntegration`) remain `false` until explicitly turned on by the user, and `bots-bridge.ts` strips nested `apps`/credential fields when enabled.

## Contributing & License

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for development expectations and our PR checklist.

Licensed under the [Apache-2.0 License](LICENSE).
