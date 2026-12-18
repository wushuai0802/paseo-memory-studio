import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { projectRoot } from "./helpers/compile-modules.mjs";

const SKIP_DIRS = new Set(["node_modules", ".git", ".tmp"]);
const TEXT_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".yml",
  ".yaml",
  ".html",
  ".css",
  ".txt",
]);

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile() && TEXT_EXTS.has(extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

// Encoded forbidden personal identifiers so the test file itself stays scrubbed
const FORBIDDEN_B64 = [
  "MTAwLjk0Ljc2LjEwOQ==",
  "MTAwLjkzLjY0LjEwNA==",
  "d3MtbmFz",
  "V1MgTkFT",
  "V1Mg5pm66IO95Zui6Zif",
  "QUlXb3Jrc3BhY2U=",
  "QUlBcmNoaXZl",
  "Q3JlYXRpdmVXb3Jrc3BhY2U=",
  "d3VzaHVhaQ==",
  "dWduYXMuY2M=",
  "6ZSm57uj5bm05Y2O",
  "Y2hyb21lLWRhaWx5LWNoZWNraW4=",
  "5aSP5pmX",
  "6ZOd5Z6L5p2Q",
  "bXlmaW5kZXItYXRrLWJhdHRlcnk=",
];

describe("Privacy de-privatization & Paseo Plugin Registry compliance audit", () => {
  it("contains zero personal paths, IPs, private project slugs, or credentials across source and web-dist", () => {
    const terms = FORBIDDEN_B64.map((b) => Buffer.from(b, "base64").toString("utf8").toLowerCase());
    const files = walkFiles(projectRoot);
    const hits = [];

    for (const file of files) {
      if (statSync(file).size > 2 * 1024 * 1024) continue;
      const text = readFileSync(file, "utf8")
        .toLowerCase()
        .replace(/https?:\/\/github\.com\/[^/\s"']+\/paseo-memory-studio\b/gi, "");
      for (const term of terms) {
        if (text.includes(term)) {
          hits.push(`${relative(projectRoot, file)} matched [${term.length}ch term]`);
        }
      }
    }

    assert.deepEqual(hits, [], `Privacy leak detected:\n${hits.join("\n")}`);
  });

  it("keeps client/ and index.client.tsx strictly React Native only with zero DOM or node:* imports", () => {
    const clientTargets = [join(projectRoot, "index.client.tsx"), ...walkFiles(join(projectRoot, "client"))];
    const forbiddenClientPatterns = [
      /\bwindow\./,
      /\bdocument\./,
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /<(?:div|span|p|button|input|textarea|select|a|img|svg|h1|h2|h3|ul|li|form|table)\b/,
      /from\s+["']node:/,
      /from\s+["'](?:\.|\.\.)\/server\b/,
    ];

    const violations = [];
    for (const file of clientTargets) {
      const content = readFileSync(file, "utf8");
      for (const re of forbiddenClientPatterns) {
        if (re.test(content)) {
          violations.push(`${relative(projectRoot, file)} matched ${re}`);
        }
      }
    }
    assert.deepEqual(violations, [], `Client boundary violations:\n${violations.join("\n")}`);
  });

  it("ships valid manifest metadata, verified PNG icon/media assets, and store-compliant OVERVIEW files", () => {
    const manifest = JSON.parse(readFileSync(join(projectRoot, "paseo-plugin.json"), "utf8"));
    assert.equal(manifest.id, "memory-studio");
    assert.equal(typeof manifest.name, "string");
    assert.equal(typeof manifest.description, "string");
    assert.ok(manifest.requirements?.paseo);
    assert.equal(typeof manifest.icon, "string");
    assert.match(manifest.icon, /^assets\/[a-z0-9_.-]+\.png$/i);
    assert.ok(existsSync(join(projectRoot, manifest.icon)), "manifest.icon file missing");
    assert.ok(statSync(join(projectRoot, manifest.icon)).size > 1024, "manifest.icon too small");

    assert.ok(Array.isArray(manifest.media) && manifest.media.length >= 1);
    assert.ok(manifest.translations?.["zh-CN"]?.name);
    assert.ok(manifest.translations?.["zh-CN"]?.description);
    assert.ok(
      Array.isArray(manifest.translations?.["zh-CN"]?.media) &&
        manifest.translations["zh-CN"].media.length >= 1,
    );

    for (const relMedia of [...manifest.media, ...manifest.translations["zh-CN"].media]) {
      assert.match(relMedia, /^assets\/[a-z0-9_.-]+\.png$/i);
      assert.equal(relMedia.includes(".."), false);
      const absMedia = join(projectRoot, relMedia);
      assert.equal(existsSync(absMedia), true, `Missing media file: ${relMedia}`);
      assert.ok(statSync(absMedia).size > 1024, `Media file too small: ${relMedia}`);
    }

    const forbiddenOverview = [
      /\bpaseo\s+plugin\s+add\b/i,
      /\bnpm\s+install\b/i,
      /\bnpm\s+i\s+/i,
      /img\.shields\.io/i,
      /—/,
    ];
    for (const docName of ["OVERVIEW.md", "OVERVIEW.zh-CN.md"]) {
      const docPath = join(projectRoot, docName);
      assert.equal(existsSync(docPath), true, `${docName} missing`);
      const text = readFileSync(docPath, "utf8");
      for (const re of forbiddenOverview) {
        assert.equal(re.test(text), false, `${docName} contains forbidden pattern ${re}`);
      }
    }
  });

  it("bundles self-hosted server/web-dist/index.html with zero external HTTP/CDN links", () => {
    const distHtmlPath = join(projectRoot, "server", "web-dist", "index.html");
    assert.equal(existsSync(distHtmlPath), true, "server/web-dist/index.html missing");
    const htmlWithoutSvgNs = readFileSync(distHtmlPath, "utf8").replace(
      /xmlns=['"]http:\/\/www\.w3\.org\/2000\/svg['"]/gi,
      "",
    );
    assert.equal(/https?:\/\//i.test(htmlWithoutSvgNs), false, "Built web-dist/index.html must not link external URLs");
  });
});
