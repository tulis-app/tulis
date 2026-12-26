// Packs the extension's starter file, the engine and Tulis's own pages into
// plain files that VS Code can load.
import { copyFile, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type BuildOptions, type Metafile } from "esbuild";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const PENA = join(REPO_ROOT, "packages", "pena");
const VSCODE = join(REPO_ROOT, "packages", "vscode");

// Some dependencies are CommonJS and ask for Node's built-ins with require(),
// which an ES module doesn't have unless it makes one.
const REQUIRE_BANNER = [
  'import { createRequire as createBundleRequire } from "node:module";',
  "const require = createBundleRequire(import.meta.url);",
].join("\n");

export interface BundleOptions {
  /** Folder that gets `bundle/` and `seeds/`. Default: the extension's `dist`. */
  readonly outDir?: string;
}

/** What esbuild reports about each build. Paths are relative to REPO_ROOT. */
export interface BundleResult {
  readonly extension: Metafile;
  readonly engine: Metafile;
  readonly panel: Metafile;
  readonly report: Metafile;
}

const SHARED: BuildOptions & { metafile: true } = {
  absWorkingDir: REPO_ROOT,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  minify: false,
  sourcemap: false,
  metafile: true,
  logLevel: "warning",
  // The engine is packed from its source, so a stale build can't slip in.
  alias: { "@tulis/pena": join(PENA, "src", "index.ts") },
};

export async function bundleExtension(
  options: BundleOptions = {},
): Promise<BundleResult> {
  // Absolute, because esbuild and Node read a relative path from different places.
  const outDir = resolve(options.outDir ?? join(VSCODE, "dist"));
  const bundleDir = join(outDir, "bundle");
  const seedsDir = join(outDir, "seeds");
  await rm(bundleDir, { recursive: true, force: true });
  await rm(seedsDir, { recursive: true, force: true });

  const extension = await build({
    ...SHARED,
    entryPoints: [join(VSCODE, "src", "extension.ts")],
    outfile: join(bundleDir, "extension.js"),
    external: ["vscode"],
  });

  // All in one folder: the engine finds its workers and its word list from
  // where its own file is.
  const source = join(PENA, "src");
  const engine = await build({
    ...SHARED,
    entryPoints: {
      index: join(source, "index.ts"),
      "prepare-worker": join(source, "prepare", "prepare-worker.ts"),
      "analysis-worker": join(source, "indexer", "analysis-worker.ts"),
      "spelling-worker": join(source, "discovery", "spelling-worker.ts"),
      // The extension's own worker, packed here so it shares the engine's code.
      "editor-worker": join(VSCODE, "src", "worker", "editor-worker.ts"),
    },
    outdir: join(bundleDir, "engine"),
    splitting: true,
    entryNames: "[name]",
    chunkNames: "[name]-[hash]",
    banner: { js: REQUIRE_BANNER },
  });

  // Tulis's own pages run in a browser inside VS Code, each as one plain
  // script with its style sheet.
  async function bundlePage(name: "panel" | "report") {
    const source = join(VSCODE, "src", name);
    const out = join(bundleDir, name);
    const built = await build({
      ...SHARED,
      entryPoints: [join(source, `${name}.ts`)],
      outfile: join(out, `${name}.js`),
      platform: "browser",
      format: "iife",
      target: "chrome132",
    });
    await copyFile(join(source, `${name}.css`), join(out, `${name}.css`));
    return built.metafile;
  }
  const panel = await bundlePage("panel");
  const report = await bundlePage("report");

  await mkdir(seedsDir, { recursive: true });
  await copyFile(
    join(PENA, "seeds", "variants.yaml"),
    join(seedsDir, "variants.yaml"),
  );

  return {
    extension: extension.metafile,
    engine: engine.metafile,
    panel,
    report,
  };
}
