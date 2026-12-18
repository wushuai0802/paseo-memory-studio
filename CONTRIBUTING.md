# Contributing to Memory Studio

Thank you for helping improve **Memory Studio**! Contributions, bug reports, translations, and storage/adapter improvements are very welcome.

## Development Rules

1. **Runtime isolation**:
   - `client/` and `index.client.tsx` run inside Paseo apps (desktop, browser, iOS, Android) and **must only use React Native primitives** (`View`, `Text`, `Pressable`, `ScrollView`, `TextInput`) plus `@getpaseo/plugin/client`, `@getpaseo/plugin/client/ui`, `@tanstack/react-query`, `react`, `react-native`, and `zod`. Never import `node:*`, `server/`, or DOM APIs in `client/`.
   - `server/` and `index.server.ts` run inside the Paseo daemon subprocess and must not import `client/`, React, or React Native.
   - `shared/` holds pure TypeScript/Zod contracts, helpers, and static dictionaries shared by both runtimes.
   - `web/` is the standalone Web Studio UI built into `server/web-dist/` with **zero external CDN links**.

2. **Security & Privacy**:
   - Never commit API keys, personal file paths, private IPs, or proprietary tokens.
   - Keep `127.0.0.1` as the default bind address for the Web Studio HTTP server; never listen on `0.0.0.0`.
   - Maintain secret detection/redaction and sensitive workspace path circuit-breaking on all write and audit paths.

3. **Verification before opening a PR**:
   - Run `npm run typecheck`
   - Run `npm --prefix web run typecheck`
   - Run `npm run build:web`
   - Run `npm test` (which includes boundary, privacy, and store compliance audits)

## License

By contributing to this repository, you agree that your contributions will be licensed under the Apache License 2.0 (`LICENSE`).
