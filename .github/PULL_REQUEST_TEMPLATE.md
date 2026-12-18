## Summary

Describe what this PR changes and why.

## Checklist

- [ ] `npm run typecheck` passes
- [ ] `npm --prefix web run typecheck` passes
- [ ] `npm run build:web` succeeds and `server/web-dist/` contains zero external CDN references
- [ ] `npm test` passes (including `tests/privacy-and-store-audit.test.mjs`)
- [ ] No personal paths, private IPs, credentials, or tokens added
- [ ] English default text and `zh-CN` translations updated if UI strings changed
