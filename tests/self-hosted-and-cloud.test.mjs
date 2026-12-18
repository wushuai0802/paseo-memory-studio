import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { compilePluginTestModules } from "./helpers/compile-modules.mjs";

const compiled = compilePluginTestModules();
after(() => {
  compiled.cleanup();
});

const { resolveMemoryCredentials } = await compiled.importModule("server/credentials.ts");
const { SelfHostedMemoryStorageProvider } = await compiled.importModule(
  "server/storage/self-hosted-store.ts",
);
const { CloudMemoryStorageProvider } = await compiled.importModule("server/storage/cloud-store.ts");

describe("Self-hosted adapter, opt-in credential probe, and offline cloud stub", () => {
  it("disables external CLI config probing unless allowToolCredentialProbe is explicitly enabled", async () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "memory-studio-creds-"));
    try {
      mkdirSync(join(fakeHome, ".codex", "memory-service"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".codex", "memory-service", "config.json"),
        JSON.stringify({ endpoint: "http://127.0.0.1:9999", apiKey: "probe-key-123" }),
        "utf8",
      );

      // Default: disabled
      const disabledRes = await resolveMemoryCredentials({
        allowToolCredentialProbe: false,
        env: {},
        homeDir: fakeHome,
      });
      assert.equal(disabledRes, null);

      // Explicitly opted-in
      const enabledRes = await resolveMemoryCredentials({
        allowToolCredentialProbe: true,
        env: {},
        homeDir: fakeHome,
      });
      assert.ok(enabledRes);
      assert.equal(enabledRes.source, "codex-config");
      assert.equal(enabledRes.apiKey, "probe-key-123");

      // Env variables take priority over probe even if probe=false
      const envRes = await resolveMemoryCredentials({
        allowToolCredentialProbe: false,
        env: {
          MCP_MEMORY_API_KEY: "env-secret-key",
          MCP_MEMORY_ENDPOINT: "http://127.0.0.1:8123/",
        },
        homeDir: fakeHome,
      });
      assert.ok(envRes);
      assert.equal(envRes.source, "env");
      assert.equal(envRes.endpoint, "http://127.0.0.1:8123");
      assert.equal(envRes.apiKey, "env-secret-key");
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("communicates with self-hosted mcp-memory-service HTTP endpoints with X-API-Key auth", async () => {
    const seenApiKeys = [];
    const records = new Map();

    const server = createServer((req, res) => {
      seenApiKeys.push(req.headers["x-api-key"]);
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        const body = bodyText ? JSON.parse(bodyText) : {};

        res.setHeader("Content-Type", "application/json");
        if (url.pathname === "/api/health/detailed") {
          res.end(
            JSON.stringify({
              status: "healthy",
              version: "13.4.0",
              statistics: { total_memories: records.size, database_size_mb: 1.5 },
            }),
          );
          return;
        }
        if (url.pathname === "/api/consolidation/status") {
          res.end(JSON.stringify({ running: false, next_weekly: "2026-12-25T00:00:00Z" }));
          return;
        }
        if (req.method === "POST" && url.pathname === "/api/memories") {
          const hash = "mockhash0001";
          records.set(hash, {
            content_hash: hash,
            content: body.content,
            tags: body.tags ?? [],
            memory_type: body.memory_type ?? "decision",
            store: body.store ?? "work",
            created_at_iso: "2026-12-18T10:00:00Z",
            updated_at_iso: "2026-12-18T10:00:00Z",
          });
          res.end(JSON.stringify({ success: true, content_hash: hash, message: "Stored" }));
          return;
        }
        if (req.method === "POST" && url.pathname === "/api/search") {
          res.end(
            JSON.stringify({
              results: [...records.values()].map((m) => ({ memory: m, similarity_score: 0.91 })),
            }),
          );
          return;
        }
        if (req.method === "GET" && url.pathname.startsWith("/api/memories/")) {
          const hash = url.pathname.split("/").pop();
          const mem = records.get(hash);
          if (!mem) {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: "Not found" }));
            return;
          }
          res.end(JSON.stringify(mem));
          return;
        }
        if (req.method === "DELETE" && url.pathname.startsWith("/api/memories/")) {
          const hash = url.pathname.split("/").pop();
          records.delete(hash);
          res.end(JSON.stringify({ success: true, message: "Deleted" }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Not found" }));
      });
    });

    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");

    try {
      const provider = new SelfHostedMemoryStorageProvider(
        {
          endpoint: `http://127.0.0.1:${addr.port}`,
          apiKey: "test-selfhosted-token",
          source: "env",
        },
        3000,
      );

      const storeRes = await provider.storeMemory({
        content: "Self-hosted endpoint roundtrip verified.",
        store: "work",
        memoryType: "decision",
        tags: ["project:api"],
      });
      assert.equal(storeRes.ok, true);
      assert.equal(storeRes.contentHash, "mockhash0001");

      const health = await provider.getHealth();
      assert.equal(health.ok, true);
      assert.equal(health.storageMode, "self-hosted");
      assert.equal(health.version, "13.4.0");
      assert.equal(health.totalMemories, 1);

      const searchHits = await provider.searchSemantic({
        query: "roundtrip",
        store: "work",
        nResults: 5,
      });
      assert.equal(searchHits.length, 1);
      assert.equal(searchHits[0].contentHash, "mockhash0001");

      const delRes = await provider.archiveMemory({
        contentHash: "mockhash0001",
        store: "work",
      });
      assert.equal(delRes.ok, true);
      assert.ok(seenApiKeys.every((k) => k === "test-selfhosted-token"));
    } finally {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  });

  it("CloudMemoryStorageProvider acts as an offline zero-outbound stub in v1.0", async () => {
    const cloud = new CloudMemoryStorageProvider("https://example.invalid/cloud");
    const health = await cloud.getHealth();
    assert.equal(health.ok, false);
    assert.equal(health.storageMode, "cloud");
    assert.equal(health.status, "cloud-not-configured");

    const writeRes = await cloud.storeMemory();
    assert.equal(writeRes.ok, false);

    const archRes = await cloud.archiveMemory();
    assert.equal(archRes.ok, false);
  });
});
