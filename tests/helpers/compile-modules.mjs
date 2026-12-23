import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const projectRoot = resolve(__dirname, "../..");

const require = createRequire(join(projectRoot, "package.json"));
const paseoPluginHref = pathToFileURL(require.resolve("@getpaseo/plugin")).href;
const paseoPluginServerHref = pathToFileURL(require.resolve("@getpaseo/plugin/server")).href;
const zodHref = pathToFileURL(require.resolve("zod")).href;

function collectTsFiles(dirPath, out = []) {
  if (!existsSync(dirPath)) return out;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.isFile() && /\.tsx?$/i.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Transpiles shared/ and server/ TypeScript modules to a temporary ESM directory
 * so Node's native test runner executes real plugin logic without polluting the repo.
 */
export function compilePluginTestModules() {
  const outRoot = mkdtempSync(join(tmpdir(), "memory-studio-test-"));
  const files = [
    join(projectRoot, "index.server.ts"),
    ...collectTsFiles(join(projectRoot, "shared")),
    ...collectTsFiles(join(projectRoot, "server")),
  ];

  for (const absPath of files) {
    const rel = relative(projectRoot, absPath).replace(/\\/g, "/");
    const dstPath = join(outRoot, rel.replace(/\.tsx?$/, ".mjs"));
    mkdirSync(dirname(dstPath), { recursive: true });

    let src = readFileSync(absPath, "utf8");
    src = src
      .replace(/(from\s+["']\.[^"']+)\.js(["'])/g, "$1.mjs$2")
      .replace(/(import\s*\(\s*["']\.[^"']+)\.js(["']\s*\))/g, "$1.mjs$2")
      .replace(/(from\s+["'])@getpaseo\/plugin\/server(["'])/g, `$1${paseoPluginServerHref}$2`)
      .replace(/(from\s+["'])@getpaseo\/plugin(["'])/g, `$1${paseoPluginHref}$2`)
      .replace(/(from\s+["'])zod(["'])/g, `$1${zodHref}$2`);

    const transpiled = ts.transpileModule(src, {
      fileName: absPath,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        esModuleInterop: true,
      },
    });

    writeFileSync(dstPath, transpiled.outputText, "utf8");
  }

  return {
    outRoot,
    async importModule(relTsOrJsPath) {
      const normalized = relTsOrJsPath.replace(/\\/g, "/").replace(/\.(ts|tsx|js)$/, ".mjs");
      return import(pathToFileURL(join(outRoot, normalized)).href);
    },
    cleanup() {
      rmSync(outRoot, { recursive: true, force: true });
    },
  };
}
