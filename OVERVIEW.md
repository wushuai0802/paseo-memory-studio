# Memory Studio

Memory Studio provides cross-agent persistent memory, automatic session context injection, deterministic context guard alerts, two-mode session handoff relays, and a self-hosted web console for Paseo workspaces.

## Storage Modes

Memory Studio supports pluggable storage backends configured in plugin settings:

- **Local (`local`, default)**: Zero-configuration persistence inside the plugin data directory using Node's built-in SQLite runtime (`node:sqlite` in WAL mode) with automatic atomic JSON fallback (`memory-store.json`) if SQLite is unavailable.
- **Self-Hosted HTTP (`self-hosted`)**: Connects to a self-hosted [`mcp-memory-service`](https://github.com/doobidoo/mcp-memory-service) instance using your configured endpoint and API key/bearer credentials.
- **Cloud (`cloud`, reserved stub)**: Architectural placeholder in v1.x with no outbound network requests or telemetry.

## Core Capabilities

- **Cross-Agent Launch Context Injection**: Automatically queries open workspace todos, canonical baseline decisions (`slot:<project>:master`), global user preferences, recent pitfall records, and recent updates when opening an agent session (`Claude Code`, `Codex`, `Antigravity`).
- **Native Agent Tools (`defineAgentTool`, `agentToolsEnabled`)**: Registers 4 standard Paseo session tools (`memory_studio_search`, `memory_studio_context`, `memory_studio_store`, `memory_studio_guard_status`) via `agent.open.before` so both desktop and Orbit mobile clients can search/save memories or summon interactive handoff action cards (with user-confirmed native buttons) on demand. Automatically disabled in sensitive paths, switches to read-only (hiding `memory_studio_store`) on locked handed-off sessions, respects `disabledTools`, and never executes handoffs or archives without explicit user confirmation.
- **Workspace & Store Routing**: Maps folders cleanly to writable stores (`work`, `personal`, `global`, `default`, or custom lowercase stores defined in your local project registry JSON) so unrelated projects remain isolated.
- **Zero-Token Context Guard**: Monitors session context utilization, turn count, compaction count, cumulative token thresholds, and escalated critical tiers (default `[80, 88, 93]%`) locally without sending transcripts to external models.
- **Two-Mode Relay Handoff & Smart Start Modes**:
  - **Fast Extract (0 Token)**: Parses local session logs, summarizes completed milestones, active decisions, and open next steps, redacts secret patterns, attaches read-only Git branch/worktree context, stores a structured handoff record, and launches a clean relay session.
  - **Clean Relay**: Generates a guided relay instruction for the running session so the agent records final state before starting a fresh window, validated by a summary quality gate with timeline anchor fallback.
  - **Standby vs Continue, Role Charter & Chain Anchoring**: Automatically detects trailing user decisions (switching new tabs to compact `standby` receipt cards with verbatim options and no tool calls), preserves chain-level goals, deduplicated constraints, pinned identity titles (`anchorTitle`), and lossless multiline role charters (`roleCharter`, surviving `resetChain`), tracks the latest relay chain tip, falls back to provider defaults if a pinned model fails validation, and defers archiving still-running source sessions via background idle polling (re-archiving locked old tabs if woken).
  - **Optional Auto-Relay (3 Modes)**: Defaults to prompt-only (`ask`), with optional `critical` (auto-relay at 80% critical line while warning only at 45%) and `auto` (zero-token Fast Extract on idle completed turns) guarded by minimum relay step spacing, consecutive auto-relay cap (`12`, reset on standby or manual handoff), and soft-threshold empty-tab suppression.
  - **Mobile & Orbit Android Compatibility**: Writes deduplicated `guard-alert` timeline fallback cards (hidden automatically on desktop to avoid duplicates) and strict 3-segment `paseo://h/<serverId>/agent/<agentId>` deep links resolved dynamically at runtime, plus a mobile-friendly Web Studio Handoff Guard console (`?tab=handoff&agentId=<id>`, linked on timeline cards only when verified private-network access is enabled so loopback `127.0.0.1` dead links are omitted by default) with zero plaintext tokens embedded in timeline cards. For Orbit v2.11+, `guard-alert` cards expose 3 scoped in-plugin RPC action buttons (with 72-hour `expiresAt` protection) and handoff cards expose native `link` buttons with deduplicated summaries, while `guard.action` and `handoff.execute` (including duplicate-click protection) return localized status messages and direct session deep links.
- **Memory Studio Web Console**: Serves a self-hosted visual workspace console (Mindmap Hub, Project Context Preview & Todo Management, Global Preferences & Structured Pitfalls, Consolidation Cleanup, Mobile Handoff Guard, Path Breaker Tester, and Redacted Audit Log).

## Privacy & Security Boundaries

- **Verified Tailscale Binding & Loopback Fallback**: The Web Console binds exclusively to `127.0.0.1` by default (`webConsoleBindPrivateNet: false`) and never listens on `0.0.0.0`. When private-network access is enabled, Memory Studio checks only explicitly verifiable Tailscale interface names via `node:os` (no shell subprocesses) and never falls back to unrelated `100.64.0.0/10` carrier interfaces or generic tunnel names such as macOS `utunN`. If no verified Tailscale interface is found, it safely stays on `127.0.0.1` and reports the reason in plugin settings.
- **Mandatory Authentication for Non-Loopback Access**: Passwordless local access requires both socket `remoteAddress` and `localAddress` to be loopback (`127.0.0.1` or `::1`). Any non-loopback request can load only the empty SPA shell, static assets, `GET /api/auth/status`, `POST /api/auth/login`, and `POST /api/auth/logout`; every other `/api/*` endpoint (including `GET /api/notes` and Bots dispatch routes) returns `401 Unauthorized` unless authenticated with a 256-bit `Authorization: Bearer <token>` header or an `HttpOnly; SameSite=Strict; Path=/` session cookie obtained via `POST /api/auth/login` (URL `?token=` query parameters are rejected). Login uses constant-time comparison with byte-length checks, failed-attempt rate limiting, and one-click token rotation in settings. All mutating `/api/*` requests also enforce same-host verification and the `X-Memory-Studio: 1` CSRF guard header.
- **Sensitive Directory Breaker**: Blocks context injection and memory persistence in sensitive credential paths (such as `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.codex`, `~/.claude`, and `/secrets/`).
- **Secret Detection & Redaction**: Scans outgoing memory payloads, handoff summaries, drafts, and audit entries for common key/token/password patterns before writing.
- **Opt-In Integrations Only**: Reading local CLI tool configs (`allowToolCredentialProbe`) and reading Paseo Bots rosters (`enableBotsIntegration`, with credential fields stripped) are both disabled by default.

## Data & Permissions

- **Local Files Read/Written**: Plugin data files under your Paseo plugin data directory (`memory.sqlite` or `memory-store.json`, `project-registry.json`, `triage-drafts.json`, `web-console-token.json` with `0600` permissions, `audit.jsonl`, and archived handoff markdown files under `handoffs/`).
- **Network Access**: Strictly local (`127.0.0.1`) in `local` mode. Outbound HTTP requests occur only when you configure `self-hosted` storage with an explicit endpoint.
- **Language Support**: Available in English (`en`) and Simplified Chinese (`zh-CN`), switchable inside plugin settings and the Web Console header.
