import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // Use the packages' source so tests pass without a prior build.
      "@tulis/pena": fileURLToPath(
        new URL("./packages/pena/src/index.ts", import.meta.url),
      ),
      "@tulis/testkit": fileURLToPath(
        new URL("./packages/testkit/src/index.ts", import.meta.url),
      ),
      // VS Code provides "vscode" only inside its own window.
      vscode: fileURLToPath(
        new URL(
          "./packages/vscode/src/test-support/vscode.ts",
          import.meta.url,
        ),
      ),
    },
  },
  test: {
    // A busy machine or a slow CI runner can stretch a healthy test past the
    // 5 s default; 30 s still stops a hung test. Speed limits live in the
    // timing tests themselves, not here.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // A test that asserts nothing can't fail, so it fails here instead.
    expect: { requireAssertions: true },
    // Worker threads started by tests need this hook to load Pena's .ts source.
    execArgv: [
      // Pena's source uses parameter properties, which type stripping rejects.
      "--experimental-transform-types",
      "--disable-warning=ExperimentalWarning",
      "--import",
      new URL("./tests/setup/ts-source-hook.js", import.meta.url).href,
    ],
    include: [
      "packages/*/src/**/*.test.ts",
      "tests/**/*.test.ts",
      "scripts/**/*.test.ts",
    ],
  },
});
