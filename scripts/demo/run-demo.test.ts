import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_PAGE_PATH } from "./demo-repo.ts";
import {
  DEMO_USAGE,
  parseDemoArgs,
  runDemo,
  summaryLines,
} from "./run-demo.ts";
import {
  PLAIN_PAGE_TEXT,
  REWRITE_PAGE_TEXT,
  createStandInCorpus,
} from "./test-support.ts";

const repos: TestRepo[] = [];
const roots: string[] = [];

interface Output {
  stdout: string;
  stderr: string;
}

async function demo(
  format: "text" | "json",
  pageText: string,
): Promise<{ code: number; out: Output; dir: string }> {
  const { repo } = await createStandInCorpus();
  repos.push(repo);
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "tulis-demo-run-")),
  );
  roots.push(root);
  const out: Output = { stdout: "", stderr: "" };
  const code = await runDemo({
    repoRoot: root,
    format,
    corpusDir: repo.dir,
    pageText,
    io: {
      stdout: {
        write: (text) => {
          out.stdout += text;
        },
      },
      stderr: {
        write: (text) => {
          out.stderr += text;
        },
      },
    },
  });
  return { code, out, dir: join(root, ".cache", "demo", "gitlab") };
}

afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("runDemo, text format", () => {
  it("prints the command, the CLI text, the summary and the repo location", async () => {
    const { code, out, dir } = await demo("text", REWRITE_PAGE_TEXT);
    expect(code).toBe(0);
    expect(out.stdout.startsWith(`$ tulis check ${DEMO_PAGE_PATH}\n\n`)).toBe(
      true,
    );
    expect(out.stdout).toContain("Check name: template.rewrite");
    expect(out.stdout).toContain(
      "Demo check passed: 2 places flagged, 1 rewrite suggestion, each with counts and examples from the docs.\n",
    );
    const lines = out.stdout.trimEnd().split(/\r?\n/);
    expect(lines.at(-1)).toContain(dir);
    expect(lines.at(-1)).toContain(`tulis check ${DEMO_PAGE_PATH}`);
  }, 30_000);

  it("reports a failed self-check with exit code 1", async () => {
    const { code, out } = await demo("text", PLAIN_PAGE_TEXT);
    expect(code).toBe(1);
    expect(out.stdout).toContain("Demo check failed:\n");
    expect(out.stdout).toContain("- No place was flagged on the demo page.");
  }, 30_000);
});

describe("runDemo, json format", () => {
  it("prints only the CLI's JSON on stdout and the summary on stderr", async () => {
    const { code, out } = await demo("json", REWRITE_PAGE_TEXT);
    expect(code).toBe(0);
    const parsed = JSON.parse(out.stdout) as {
      pages: { flags: { checkId: string }[] }[];
    };
    expect(parsed.pages[0]?.flags.map((flag) => flag.checkId)).toContain(
      "template.rewrite",
    );
    expect(out.stdout).not.toContain("Demo check");
    expect(out.stdout).not.toContain("$ tulis");
    expect(out.stderr).toContain("Demo check passed:");
  }, 30_000);

  it("returns 1 when the self-check fails", async () => {
    const { code, out } = await demo("json", PLAIN_PAGE_TEXT);
    expect(code).toBe(1);
    expect(out.stderr).toContain("Demo check failed:");
  }, 30_000);
});

describe("runDemo, errors", () => {
  it("returns 2 and says to run pnpm corpora when the corpus is missing", async () => {
    const root = realpathSync.native(
      mkdtempSync(join(tmpdir(), "tulis-demo-run-")),
    );
    roots.push(root);
    const out: Output = { stdout: "", stderr: "" };
    const code = await runDemo({
      repoRoot: root,
      format: "text",
      pageText: PLAIN_PAGE_TEXT,
      io: {
        stdout: {
          write: (text) => {
            out.stdout += text;
          },
        },
        stderr: {
          write: (text) => {
            out.stderr += text;
          },
        },
      },
    });
    expect(code).toBe(2);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain("GitLab corpus not found at");
    expect(out.stderr).toContain("Run pnpm corpora first.");
  });
});

describe("parseDemoArgs", () => {
  it("accepts no arguments and --format json", () => {
    expect(parseDemoArgs([])).toEqual({ format: "text" });
    expect(parseDemoArgs(["--format", "json"])).toEqual({ format: "json" });
  });

  it("gives the usage line for anything else", () => {
    for (const args of [
      ["--format"],
      ["--format", "text"],
      ["json"],
      ["--format", "json", "extra"],
    ]) {
      expect(parseDemoArgs(args)).toEqual({ usage: DEMO_USAGE });
    }
  });
});

describe("summaryLines", () => {
  it("uses the singular for one place and one rewrite suggestion", () => {
    const result = { passed: true, flags: 1, rewrites: 1, problems: [] };
    expect(summaryLines(result)).toEqual([
      "Demo check passed: 1 place flagged, 1 rewrite suggestion, each with counts and examples from the docs.",
    ]);
  });

  it("uses the plural for other counts", () => {
    const result = { passed: true, flags: 10, rewrites: 4, problems: [] };
    expect(summaryLines(result)[0]).toContain(
      "10 places flagged, 4 rewrite suggestions,",
    );
  });
});
