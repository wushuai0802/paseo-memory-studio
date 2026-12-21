import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, describe, it } from "node:test";
import { compilePluginTestModules, projectRoot } from "./helpers/compile-modules.mjs";

const compiled = compilePluginTestModules();
after(() => {
  compiled.cleanup();
});

const { makeDefaultSettings } = await compiled.importModule("server/handlers.ts");
const {
  WEB_CONSOLE_TOKEN_FILENAME,
  WebAuthManager,
  generateAccessToken,
  loadOrCreateWebAccessToken,
  safeEqualSecret,
} = await compiled.importModule("server/web-auth.ts");
const {
  MemoryWebConsoleServer,
  findPrivateNetBindIp,
  findVerifiedTailscaleBind,
  isAllowedClientRemoteIp,
  isDualLoopbackConnection,
  isTrustedTailscaleInterfaceName,
} = await compiled.importModule("server/web-console.ts");
const { closeLocalStorageProviders } = await compiled.importModule("server/storage/index.ts");

function makeIface(address) {
  return [
    {
      address,
      netmask: "255.255.255.255",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: `${address}/32`,
    },
  ];
}

async function invokeConsole(server, reqOptions) {
  const method = reqOptions.method ?? "GET";
  const bodyBuf =
    reqOptions.body !== undefined
      ? Buffer.from(
          typeof reqOptions.body === "string" ? reqOptions.body : JSON.stringify(reqOptions.body),
          "utf8",
        )
      : Buffer.alloc(0);

  const req = Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []);
  req.method = method;
  req.url = reqOptions.path;
  req.headers = {
    host: reqOptions.host ?? "100.64.0.10:6768",
    ...(bodyBuf.length > 0 ? { "content-type": "application/json" } : {}),
    ...(reqOptions.headers ?? {}),
  };
  req.socket = {
    remoteAddress: reqOptions.remoteAddress,
    localAddress: reqOptions.localAddress,
  };

  let statusCode = 200;
  let headers = {};
  const chunks = [];

  const res = {
    writeHead(code, hdrs) {
      statusCode = code;
      headers = Object.fromEntries(
        Object.entries(hdrs ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      return res;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
    },
  };

  await server.handleRequest(req, res);
  const text = Buffer.concat(chunks).toString("utf8");
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { statusCode, headers, text, json };
}

describe("Web Console private-network security hardening (v1.0.1)", () => {
  it("never imports child_process and rejects unverified CGNAT interfaces including utunN", () => {
    const webConsoleSrc = readFileSync(join(projectRoot, "server", "web-console.ts"), "utf8");
    const webAuthSrc = readFileSync(join(projectRoot, "server", "web-auth.ts"), "utf8");
    const childProcImportRe = /(?:from|require\s*\(|import\s*\()\s*["'](?:node:)?child_process["']/i;
    assert.equal(childProcImportRe.test(webConsoleSrc), false);
    assert.equal(childProcImportRe.test(webAuthSrc), false);
    assert.equal(/child_process/.test(webConsoleSrc), false);
    assert.equal(/child_process/.test(webAuthSrc), false);

    for (const untrusted of ["rmnet0", "eth0", "wlan0", "utun3", "utun10", "wg0", "docker0", "carrier-cgnat"]) {
      assert.equal(isTrustedTailscaleInterfaceName(untrusted), false, `${untrusted} must be rejected`);
      const res = findVerifiedTailscaleBind({ [untrusted]: makeIface("100.64.0.10") });
      assert.equal(res.ip, null);
      assert.equal(res.interfaceName, null);
      assert.equal(res.unverifiedCgnatFound, true);
      assert.equal(findPrivateNetBindIp({ [untrusted]: makeIface("100.64.0.10") }), null);
    }

    for (const trusted of ["Tailscale", "tailscale0", "Tailscale 2", "Tailscale Tunnel"]) {
      assert.equal(isTrustedTailscaleInterfaceName(trusted), true, `${trusted} should be accepted`);
      const res = findVerifiedTailscaleBind({ [trusted]: makeIface("100.64.0.10") });
      assert.equal(res.ip, "100.64.0.10");
      assert.equal(res.interfaceName, trusted);
    }

    // Dual-check: remoteAddress allowed only when verified private IP is actually bound
    assert.equal(isAllowedClientRemoteIp("100.64.0.20", true, null), false);
    assert.equal(isAllowedClientRemoteIp("100.64.0.20", false, "100.64.0.10"), false);
    assert.equal(isAllowedClientRemoteIp("100.64.0.20", true, "100.64.0.10"), true);
    assert.equal(isAllowedClientRemoteIp("127.0.0.1", false, null), true);
  });

  it("enforces dual loopback checks and guards timingSafeEqual against length mismatches", () => {
    assert.equal(isDualLoopbackConnection("127.0.0.1", "127.0.0.1"), true);
    assert.equal(isDualLoopbackConnection("::1", "::1"), true);
    assert.equal(isDualLoopbackConnection("::ffff:127.0.0.1", "::ffff:127.0.0.1"), true);
    assert.equal(isDualLoopbackConnection("100.64.0.20", "127.0.0.1"), false);
    assert.equal(isDualLoopbackConnection("127.0.0.1", "100.64.0.10"), false);
    assert.equal(isDualLoopbackConnection(undefined, "127.0.0.1"), false);
    assert.equal(isDualLoopbackConnection("127.0.0.1", undefined), false);

    const token = generateAccessToken();
    assert.equal(token.length, 64);
    assert.equal(safeEqualSecret(token, token), true);
    assert.equal(safeEqualSecret("", token), false);
    assert.equal(safeEqualSecret("short", token), false);
    assert.equal(safeEqualSecret(`${token}extra`, token), false);
    // Same JS string length, different UTF-8 byte length must return false without RangeError
    assert.equal(safeEqualSecret("é".repeat(4), "a".repeat(4)), false);
  });

  it("persists token file with 0600 mode (POSIX) and falls back to loopback when only utun3 has CGNAT", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "memory-studio-sec-fallback-"));
    const dataDir = join(tmpDir, "data");
    mkdirSync(dataDir, { recursive: true });
    const settings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      webConsoleEnabled: true,
      webConsolePort: 0,
      webConsoleBindPrivateNet: true,
    };

    const server = new MemoryWebConsoleServer({
      getSettings: async () => settings,
      webDistDir: join(projectRoot, "server", "web-dist"),
      dataDir,
      registryPath: join(dataDir, "projects.json"),
      auditFilePath: join(dataDir, "audit.jsonl"),
      networkInterfacesProvider: () => ({ utun3: makeIface("100.64.0.10") }),
    });

    try {
      const info = await server.applySettings(settings);
      assert.equal(info.running, true);
      assert.deepEqual(info.bindAddresses, ["127.0.0.1"]);
      assert.equal(info.privateNetUrl, null);
      assert.equal(info.privateNetInterface, null);
      assert.match(info.lastError ?? "", /utunN|unverified 100\.64\.0\.0\/10/i);

      // Re-applying unchanged settings must preserve the fallback notice
      const infoAgain = await server.applySettings(settings);
      assert.deepEqual(infoAgain.bindAddresses, ["127.0.0.1"]);
      assert.match(infoAgain.lastError ?? "", /utunN|unverified 100\.64\.0\.0\/10/i);

      // Token persistence check
      const rec = loadOrCreateWebAccessToken(dataDir);
      const tokenPath = join(dataDir, WEB_CONSOLE_TOKEN_FILENAME);
      assert.equal(existsSync(tokenPath), true);
      assert.equal(rec.token.length, 64);
      if (process.platform !== "win32") {
        assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
      }
      const persisted = JSON.parse(readFileSync(tokenPath, "utf8"));
      assert.equal(persisted.token, rec.token);
    } finally {
      await server.stop();
      closeLocalStorageProviders();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces token/cookie auth, rejects ?token=, rotates sessions, and rate-limits failures on non-loopback requests", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "memory-studio-sec-auth-"));
    const dataDir = join(tmpDir, "data");
    mkdirSync(dataDir, { recursive: true });
    const botsPath = join(dataDir, "bots.json");
    writeFileSync(
      botsPath,
      JSON.stringify({
        values: {
          bots: [{ id: "bot-1", name: "Helper", title: "Helper", provider: "claude" }],
        },
      }),
      "utf8",
    );

    const settings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      webConsoleEnabled: true,
      webConsolePort: 6768,
      webConsoleBindPrivateNet: true,
      enableBotsIntegration: true,
      locale: "en",
    };

    const authManager = new WebAuthManager({
      maxFailedAttempts: 5,
      failureWindowMs: 60_000,
      blockDurationMs: 60_000,
    });

    const server = new MemoryWebConsoleServer({
      getSettings: async () => settings,
      webDistDir: join(projectRoot, "server", "web-dist"),
      botsConfigPath: botsPath,
      draftsFilePath: join(dataDir, "triage-drafts.json"),
      dataDir,
      registryPath: join(dataDir, "projects.json"),
      auditFilePath: join(dataDir, "audit.jsonl"),
      networkInterfacesProvider: () => ({ tailscale0: makeIface("100.64.0.10") }),
      listenHost: async (_srv, port) => (port === 0 ? 6768 : port),
      authManager,
    });

    try {
      const info = await server.applySettings(settings);
      assert.equal(info.running, true);
      assert.equal(info.privateNetUrl, "http://100.64.0.10:6768/");
      assert.equal(info.privateNetInterface, "tailscale0");
      assert.equal(info.privateNetAuthRequired, true);

      const initialTokenInfo = server.getAccessTokenInfo();
      const token1 = initialTokenInfo.token;
      assert.equal(token1.length, 64);
      assert.ok(initialTokenInfo.privateNetUnlockUrl?.includes("#token="));
      assert.equal(initialTokenInfo.privateNetUnlockUrl?.includes("?token="), false);

      // Seed a note over dual-loopback so unauthenticated non-loopback checks verify real data is hidden
      const seedNote = await invokeConsole(server, {
        method: "POST",
        path: "/api/notes",
        host: "127.0.0.1:6768",
        remoteAddress: "127.0.0.1",
        localAddress: "127.0.0.1",
        headers: { "x-memory-studio": "1" },
        body: { content: "Private seeded note content", store: "default" },
      });
      assert.equal(seedNote.statusCode, 200);

      // Non-loopback SPA shell and /api/auth/status are public and leak neither notes nor tokens
      const shellRes = await invokeConsole(server, {
        path: "/",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
      });
      assert.equal(shellRes.statusCode, 200);
      assert.equal(shellRes.text.includes("Private seeded note content"), false);
      assert.equal(shellRes.text.includes(token1), false);

      const authStatus = await invokeConsole(server, {
        path: "/api/auth/status",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
      });
      assert.equal(authStatus.statusCode, 200);
      assert.equal(authStatus.json.authenticated, false);
      assert.equal(authStatus.json.authRequired, true);
      assert.equal(authStatus.text.includes(token1), false);

      // Single-side loopback rejected (no passwordless bypass)
      const localLoopOnly = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "100.64.0.20",
        localAddress: "127.0.0.1",
      });
      assert.equal(localLoopOnly.statusCode, 403);

      const remoteLoopOnly = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "127.0.0.1",
        localAddress: "100.64.0.10",
      });
      assert.equal(remoteLoopOnly.statusCode, 401);

      // All non-auth /api/* endpoints fail with 401 when unauthenticated, including ?token= and Bots dispatch
      for (const reqCase of [
        { path: "/api/notes" },
        { path: "/api/status" },
        { path: `/api/notes?token=${token1}` },
        {
          method: "POST",
          path: "/api/bots/dispatch",
          headers: { "x-memory-studio": "1" },
          body: { text: "Unauthorized dispatch", mode: "direct" },
        },
        {
          path: "/api/notes",
          headers: { authorization: "Bearer short" },
        },
      ]) {
        const res = await invokeConsole(server, {
          ...reqCase,
          remoteAddress: "100.64.0.20",
          localAddress: "100.64.0.10",
        });
        assert.equal(res.statusCode, 401, `${reqCase.method ?? "GET"} ${reqCase.path} must return 401`);
      }

      // Valid Bearer token works
      const bearerOk = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { authorization: `Bearer ${token1}` },
      });
      assert.equal(bearerOk.statusCode, 200);
      assert.equal(bearerOk.json.items.length, 1);

      // Login issues HttpOnly; SameSite=Strict; Path=/ cookie
      const loginOk = await invokeConsole(server, {
        method: "POST",
        path: "/api/auth/login",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { "x-memory-studio": "1" },
        body: { token: token1 },
      });
      assert.equal(loginOk.statusCode, 200);
      const setCookie = String(loginOk.headers["set-cookie"] ?? "");
      assert.match(setCookie, /^ms_session=[^;]+; HttpOnly; SameSite=Strict; Path=\//);
      const cookiePair = setCookie.split(";")[0];

      const cookieNotes = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { cookie: cookiePair },
      });
      assert.equal(cookieNotes.statusCode, 200);

      // Token rotation revokes old cookie and invalidates old bearer token immediately
      const rotated = server.rotateAccessToken();
      assert.equal(rotated.sessionsRevoked, 1);
      assert.notEqual(rotated.token, token1);

      const oldCookieAfterRotate = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { cookie: cookiePair },
      });
      assert.equal(oldCookieAfterRotate.statusCode, 401);

      const oldBearerAfterRotate = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { authorization: `Bearer ${token1}` },
      });
      assert.equal(oldBearerAfterRotate.statusCode, 401);

      const newBearerOk = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { authorization: `Bearer ${rotated.token}` },
      });
      assert.equal(newBearerOk.statusCode, 200);

      // Logout clears and invalidates the session cookie
      const login2 = await invokeConsole(server, {
        method: "POST",
        path: "/api/auth/login",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { "x-memory-studio": "1" },
        body: { token: rotated.token },
      });
      const cookiePair2 = String(login2.headers["set-cookie"] ?? "").split(";")[0];
      const logoutRes = await invokeConsole(server, {
        method: "POST",
        path: "/api/auth/logout",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { "x-memory-studio": "1", cookie: cookiePair2 },
        body: {},
      });
      assert.equal(logoutRes.statusCode, 200);
      assert.match(String(logoutRes.headers["set-cookie"] ?? ""), /Max-Age=0/);
      const afterLogout = await invokeConsole(server, {
        path: "/api/notes",
        remoteAddress: "100.64.0.20",
        localAddress: "100.64.0.10",
        headers: { cookie: cookiePair2 },
      });
      assert.equal(afterLogout.statusCode, 401);

      // Repeated login failures trigger 429 rate limiting with Retry-After header
      const attackerIp = "100.64.0.99";
      for (let i = 0; i < 4; i += 1) {
        const failRes = await invokeConsole(server, {
          method: "POST",
          path: "/api/auth/login",
          remoteAddress: attackerIp,
          localAddress: "100.64.0.10",
          headers: { "x-memory-studio": "1" },
          body: { token: `wrong-attempt-${i}` },
        });
        assert.equal(failRes.statusCode, 401);
      }
      const rateLimited = await invokeConsole(server, {
        method: "POST",
        path: "/api/auth/login",
        remoteAddress: attackerIp,
        localAddress: "100.64.0.10",
        headers: { "x-memory-studio": "1" },
        body: { token: "wrong-attempt-final" },
      });
      assert.equal(rateLimited.statusCode, 429);
      assert.ok(Number(rateLimited.headers["retry-after"]) > 0);
      // Even valid token stays blocked during rate-limit window
      const blockedValid = await invokeConsole(server, {
        method: "POST",
        path: "/api/auth/login",
        remoteAddress: attackerIp,
        localAddress: "100.64.0.10",
        headers: { "x-memory-studio": "1" },
        body: { token: rotated.token },
      });
      assert.equal(blockedValid.statusCode, 429);
    } finally {
      await server.stop();
      closeLocalStorageProviders();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
