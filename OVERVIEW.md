# Memory Studio

Memory Studio provides cross-agent persistent memory, automatic session context injection, deterministic context guard alerts, two-mode session handoff relays, and a self-hosted web console for Paseo workspaces.

## Storage Modes

Memory Studio supports pluggable storage backends configured in plugin settings:

- **Local (`local`, default)**: Zero-configuration persistence inside the plugin data directory using Node's built-in SQLite runtime (`node:sqlite` in WAL mode) with automatic atomic JSON fallback (`memory-store.json`) if SQLite is unavailable.
- **Self-Hosted HTTP (`self-hosted`)**: Connects to a self-hosted [`mcp-memory-service`](https://github.com/doobidoo/mcp-memory-service) instance using your configured endpoint and API key/bearer credentials.
- **Cloud (`cloud`, reserved stub)**: Architectural placeholder in v1.0.0 with no outbound network requests or telemetry.

## Core Capabilities

- **Cross-Agent Launch Context Injection**: Automatically queries open workspace todos, canonical baseline decisions (`slot:<project>:master`), global user preferences, recent pitfall records, and recent updates when opening an agent session (`Claude Code`, `Codex`, `Antigravity`).
- **Workspace & Store Routing**: Maps folders cleanly to writable stores (`work`, `personal`, `global`, `default`, or custom lowercase stores defined in your local project registry JSON) so unrelated projects remain isolated.
- **Zero-Token Context Guard**: Monitors session context utilization, turn count, compaction count, and cumulative token thresholds locally without sending transcripts to external models.
- **Two-Mode Relay Handoff**:
  - **Fast Extract (0 Token)**: Parses local session logs, summarizes completed milestones, active decisions, and open next steps, redacts secret patterns, stores a structured handoff record, and launches a clean relay session.
  - **Clean Relay**: Generates a guided relay instruction for the running session so the agent records final state before starting a fresh window.
- **Memory Studio Web Console**: Serves a self-hosted visual workspace console (Mindmap Hub, Project Context Preview & Todo Management, Global Preferences & Structured Pitfalls, Consolidation Cleanup, Path Breaker Tester, and Redacted Audit Log).

## Privacy & Security Boundaries

- **Loopback-First Web Binding**: The Web Console binds exclusively to `127.0.0.1` by default (`webConsoleBindPrivateNet: false`). Binding to an additional private interface IP is strictly opt-in, and Memory Studio never listens on `0.0.0.0`. All state-changing HTTP requests enforce same-host verification and the `X-Memory-Studio: 1` CSRF guard header.
- **Sensitive Directory Breaker**: Blocks context injection and memory persistence in sensitive credential paths (such as `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.codex`, `~/.claude`, and `/secrets/`).
- **Secret Detection & Redaction**: Scans outgoing memory payloads, handoff summaries, drafts, and audit entries for common key/token/password patterns before writing.
- **Opt-In Integrations Only**: Reading local CLI tool configs (`allowToolCredentialProbe`) and reading Paseo Bots rosters (`enableBotsIntegration`, with credential fields stripped) are both disabled by default.

## Data & Permissions

- **Local Files Read/Written**: Plugin data files under your Paseo plugin data directory (`memory.sqlite` or `memory-store.json`, `project-registry.json`, `triage-drafts.json`, `audit.jsonl`, and archived handoff markdown files under `handoffs/`).
- **Network Access**: Strictly local (`127.0.0.1`) in `local` mode. Outbound HTTP requests occur only when you configure `self-hosted` storage with an explicit endpoint.
- **Language Support**: Available in English (`en`) and Simplified Chinese (`zh-CN`), switchable inside plugin settings and the Web Console header.
