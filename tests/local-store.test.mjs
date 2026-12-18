import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { compilePluginTestModules } from "./helpers/compile-modules.mjs";

const compiled = compilePluginTestModules();
after(() => {
  compiled.cleanup();
});

const { LocalMemoryStorageProvider } = await compiled.importModule("server/storage/local-store.ts");

for (const mode of [
  { name: "SQLite WAL backend", preferJsonFallback: false },
  { name: "Atomic JSON fallback backend", preferJsonFallback: true },
]) {
  describe(`LocalMemoryStorageProvider (${mode.name})`, () => {
    it("supports full CRUD, bilingual EN/zh-CN search, secret blocking, protected tags, and candidate pagination", async () => {
      const dataDir = mkdtempSync(join(tmpdir(), "memory-studio-local-"));
      const provider = new LocalMemoryStorageProvider({
        dataDir,
        preferJsonFallback: mode.preferJsonFallback,
      });

      try {
        const healthEmpty = await provider.getHealth();
        assert.equal(healthEmpty.ok, true);
        assert.equal(healthEmpty.storageMode, "local");
        assert.equal(healthEmpty.totalMemories, 0);

        // Secret detection blocks credential leaks
        const secretBlocked = await provider.storeMemory({
          content: "API key sk-testsecret1234567890abcdefghij should never persist",
          store: "work",
          memoryType: "decision",
          tags: ["decision"],
        });
        assert.equal(secretBlocked.ok, false);
        assert.ok(secretBlocked.secretLabel);

        // Store English & Chinese records across multiple stores (including custom 'ops')
        const plain = await provider.storeMemory({
          content: "Configured Vitest test runner in web-api repository",
          store: "work",
          memoryType: "observation",
          tags: ["project:web-api", "web-api"],
        });
        assert.equal(plain.ok, true);
        assert.ok(plain.contentHash);

        const bilingual = await provider.storeMemory({
          content: "使用本地 SQLite WAL 存储引擎确保跨会话中文语义检索精准命中。",
          store: "personal",
          memoryType: "decision",
          tags: ["project:journal"],
        });
        assert.equal(bilingual.ok, true);

        const customStoreWrite = await provider.storeMemory({
          content: "Canonical nginx reverse proxy port invariant 8443",
          store: "ops",
          memoryType: "service_baseline",
          tags: ["canonical", "slot:proxy:master", "project:proxy"],
        });
        assert.equal(customStoreWrite.ok, true);

        const prefWrite = await provider.storeMemory({
          content: "Always keep diffs reversible and run tests after editing.",
          store: "global",
          memoryType: "user_preference",
          tags: ["user-preference", "global"],
        });
        assert.equal(prefWrite.ok, true);

        // Semantic / substring + CJK search
        const enHits = await provider.searchSemantic({
          query: "Vitest runner",
          store: "work",
          nResults: 5,
        });
        assert.equal(enHits.length, 1);
        assert.equal(enHits[0].contentHash, plain.contentHash);

        const zhHits = await provider.searchSemantic({
          query: "中文语义检索",
          store: "all",
          nResults: 5,
        });
        assert.equal(zhHits.length, 1);
        assert.equal(zhHits[0].store, "personal");

        // Tag search
        const customTagHits = await provider.searchByTags({
          tags: ["canonical", "slot:proxy:master"],
          matchAll: true,
          store: "ops",
          limit: 5,
        });
        assert.equal(customTagHits.length, 1);

        // Update record tags & content
        const upd = await provider.updateMemory({
          contentHash: plain.contentHash,
          content: "Configured Vitest and ESLint in web-api repository",
          store: "work",
          tags: ["project:web-api", "web-api", "verified"],
        });
        assert.equal(upd.ok, true);
        const fetched = await provider.getMemoryByHash({
          contentHash: plain.contentHash,
          store: "work",
        });
        assert.ok(fetched);
        assert.match(fetched.content, /ESLint/);
        assert.ok(fetched.tags.includes("verified"));

        // Protected memories (canonical / slot: / user-preference) must reject archiving
        const archProtected1 = await provider.archiveMemory({
          contentHash: customStoreWrite.contentHash,
          store: "ops",
        });
        assert.equal(archProtected1.ok, false);
        assert.match(archProtected1.message, /protected/i);

        const archProtected2 = await provider.archiveMemory({
          contentHash: prefWrite.contentHash,
          store: "global",
        });
        assert.equal(archProtected2.ok, false);

        // Candidate listing skips protected items and surfaces ordinary ones
        const candsWork = await provider.listConsolidationCandidates({
          store: "work",
          minAgeDays: 0,
          limit: 10,
          batch: 1,
          order: "oldest",
        });
        assert.equal(candsWork.total, 1);
        assert.equal(candsWork.items[0].contentHash, plain.contentHash);

        const candsOps = await provider.listConsolidationCandidates({
          store: "ops",
          minAgeDays: 0,
          limit: 10,
          batch: 1,
        });
        assert.equal(candsOps.items.length, 0);
        assert.equal(candsOps.protectedSkipped, 1);

        // Unprotected item archives cleanly and disappears from active search
        const archPlain = await provider.archiveMemory({
          contentHash: plain.contentHash,
          store: "work",
        });
        assert.equal(archPlain.ok, true);

        const afterArchive = await provider.getMemoryByHash({
          contentHash: plain.contentHash,
          store: "work",
        });
        assert.equal(afterArchive, null);

        const finalHealth = await provider.getHealth();
        assert.equal(finalHealth.totalMemories, 3);
      } finally {
        provider.close();
        rmSync(dataDir, { recursive: true, force: true });
      }
    });
  });
}
