function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Minimal self-contained fallback HTML served only if `server/web-dist/index.html` is missing.
 */
export function renderWebConsoleHtml(input: {
  localUrl: string | null;
  privateNetUrl: string | null;
  storageMode: string;
  version: string;
}): string {
  const localHref = escapeHtml(input.localUrl ?? "http://127.0.0.1:6768/");
  const privateInfo = input.privateNetUrl
    ? `<p>Private network URL: <code>${escapeHtml(input.privateNetUrl)}</code></p>`
    : "<p>Listening on localhost (127.0.0.1) only.</p>";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Memory Studio v${escapeHtml(input.version)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #09090b; color: #f4f5f7; margin: 0; padding: 32px; line-height: 1.6; }
    .card { max-width: 640px; margin: 40px auto; background: #14151a; border: 1px solid #27272a; border-radius: 12px; padding: 24px; }
    code { background: #27272a; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
    h1 { margin-top: 0; font-size: 1.4rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Memory Studio (v${escapeHtml(input.version)})</h1>
    <p>Web console assets (<code>server/web-dist/index.html</code>) have not been built yet.</p>
    <p>Storage mode: <code>${escapeHtml(input.storageMode)}</code></p>
    <p>Local URL: <code>${localHref}</code></p>
    ${privateInfo}
    <p>Run <code>npm run build:web</code> in the plugin directory and reload the plugin to activate the full Memory Studio UI.</p>
  </div>
</body>
</html>`;
}
