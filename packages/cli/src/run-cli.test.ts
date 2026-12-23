import { stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { TestRepo } from "@tulis/testkit";
import { runCli } from "./run-cli.js";
import {
  capture,
  firstPage,
  FIX_PAGE,
  repoForFix,
  repoWithDocs,
} from "./test-support.js";

const repos: TestRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function makeRepo(
  count?: number,
  extra?: Readonly<Record<string, string>>,
): Promise<TestRepo> {
  const repo = await repoWithDocs(count, extra);
  repos.push(repo);
  return repo;
}

const SUMMARY_LINE = /^Indexed 7 docs on main in \d+\.\d s\n$/;

const REPORT_SUMMARY =
  /^\d+ conventions? from 7 docs on main, 3 days ago \([0-9a-f]{7}\)$/;

describe("tulis index", () => {
  it("prints what it read on stdout, with nothing on stderr", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir);
    expect(await runCli(["index"], run.io)).toBe(0);
    expect(run.stdout().split("\n")).toEqual([
      expect.stringMatching(/^Indexed 7 docs on main in \d+\.\d s$/),
      "",
      expect.stringMatching(/^ {2}Commit {2}[0-9a-f]{7}, 3 days ago$/),
      "  Read    7 docs",
      "  Edits   1 commit",
      "",
    ]);
    // A new cache is not worth a line, and there is no terminal for progress.
    expect(run.stderr()).toBe("");
  });

  it("shows progress only on a TTY, and clears it before the summary", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir, { tty: true });
    expect(await runCli(["index"], run.io)).toBe(0);
    const writes = run.stderrWrites();
    expect(run.stderr()).toContain("Reading docs: ");
    const progressWrites = writes.filter((text) => text.startsWith("\r"));
    expect(progressWrites[progressWrites.length - 1]).toBe("\r\u001b[K");
    const clearAt = writes.lastIndexOf("\r\u001b[K");
    expect(clearAt).toBeGreaterThan(0);
    expect(writes.slice(clearAt + 1).join("")).not.toContain("\r");
    expect(run.stdout().split(/(?<=\n)/)[0]).toMatch(SUMMARY_LINE);
  });

  it("works from a folder inside the repo", async () => {
    const repo = await makeRepo();
    const run = capture(`${repo.dir}/docs`);
    expect(await runCli(["index"], run.io)).toBe(0);
    expect(run.stdout().split(/(?<=\n)/)[0]).toMatch(SUMMARY_LINE);
  });
});

describe("tulis report", () => {
  it("prints the short text by default, with --format text the same", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir);
    expect(await runCli(["report"], run.io)).toBe(0);
    const out = run.stdout();
    expect(out).toMatch(/^House style on main, 3 days ago \([0-9a-f]{7}\)\n/);
    expect(out.endsWith("\n")).toBe(true);
    expect(out.endsWith("\n\n")).toBe(false);
    expect(run.stderr()).toBe("");
    const named = capture(repo.dir);
    expect(await runCli(["report", "--format", "text"], named.io)).toBe(0);
    expect(named.stdout()).toBe(out);
    expect(named.stderr()).toBe("");
  });

  it("prints Markdown with --format markdown and one summary line on stderr", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir);
    expect(await runCli(["report", "--format", "markdown"], run.io)).toBe(0);
    const out = run.stdout();
    expect(out.startsWith("# House style report")).toBe(true);
    expect(out.endsWith("\n")).toBe(true);
    expect(out.endsWith("\n\n")).toBe(false);
    const lines = run.stderr().trimEnd().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(REPORT_SUMMARY);
  });

  it("clears the progress line before the report summary", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir, { tty: true });
    expect(await runCli(["report", "--format", "markdown"], run.io)).toBe(0);
    const writes = run.stderrWrites();
    expect(run.stderr()).toContain("Reading docs: ");
    const clearAt = writes.lastIndexOf("\r\u001b[K");
    expect(clearAt).toBeGreaterThan(0);
    expect(writes.slice(clearAt + 1).join("")).not.toContain("\r");
    expect(writes[writes.length - 1]).toContain(" docs on main, ");
  });

  it("prints JSON with --format json and keeps stderr out of stdout", async () => {
    const repo = await makeRepo();
    const run = capture(repo.dir);
    expect(await runCli(["report", "--format", "json"], run.io)).toBe(0);
    const parsed: unknown = JSON.parse(run.stdout());
    expect(parsed).toMatchObject({ schemaVersion: 1 });
    expect(parsed).toHaveProperty("prodCommitDate");
    expect(run.stdout()).not.toContain("docs on main");
    expect(run.stdout().endsWith("\n")).toBe(true);
    expect(run.stdout().endsWith("\n\n")).toBe(false);
    expect(run.stderr().trimEnd()).toMatch(REPORT_SUMMARY);
  });

  it("colours the text on a terminal, unless NO_COLOR is set", async () => {
    const repo = await makeRepo();
    const esc = String.fromCodePoint(0x1b);
    const report = async (
      isTTY: boolean,
      settings: NodeJS.ProcessEnv,
    ): Promise<string> => {
      let written = "";
      const env = {
        ...process.env,
        // Each of these would turn colour off, whatever machine runs the test.
        NO_COLOR: undefined,
        CI: undefined,
        GITHUB_ACTIONS: undefined,
        TERM: undefined,
        ...settings,
      };
      const stdout = {
        isTTY,
        write: (text: string) => {
          written += text;
        },
      };
      const io = { ...capture(repo.dir).io, env, stdout };
      expect(await runCli(["report"], io)).toBe(0);
      return written;
    };
    const piped = await report(false, {});
    const painted = await report(true, {});
    expect(piped).not.toContain(esc);
    expect(painted).toContain(esc);
    expect(stripVTControlCharacters(painted)).toBe(piped);
    expect(await report(true, { NO_COLOR: "1" })).toBe(piped);
  });

  it("keeps a chosen term from reading as a command in GitHub Actions", async () => {
    const repo = await makeRepo(undefined, {
      ".tulis/variants.yaml":
        'version: 1\ngroups:\n  - id: zorp\n    kind: synonym\n    variants: ["::error::zorp", "zorpify"]\n    preferred: "::error::zorp"\n',
    });
    const report = async (actions: string): Promise<string> => {
      const env = { ...process.env, GITHUB_ACTIONS: actions };
      const run = capture(repo.dir, { env });
      expect(await runCli(["report"], run.io)).toBe(0);
      return run.stdout();
    };
    expect(await report("")).toContain("\n    ::error::zorp ");
    expect(await report("true")).toContain("\n    : :error::zorp ");
  });

  it("says nothing about what was read again or reused", async () => {
    const repo = await makeRepo();
    for (let i = 0; i < 2; i++) {
      const run = capture(repo.dir);
      expect(await runCli(["report"], run.io)).toBe(0);
      expect(run.stderr()).toBe("");
    }
  });
});

describe("tulis report --format json", () => {
  it(
    "names a check as check does and carries the notes as warnings",
    { timeout: 30_000 },
    async () => {
      const repo = await repoForFix();
      repos.push(repo);
      const reported = capture(repo.dir);
      expect(await runCli(["report", "--format", "json"], reported.io)).toBe(0);
      const checked = capture(repo.dir);
      await runCli(["check", FIX_PAGE, "--format", "json"], checked.io);
      const output = JSON.parse(reported.stdout()) as {
        command: string;
        elapsedMs: number;
        warnings: string[];
        repo: {
          dimensions: {
            dimension: string;
            name: string;
            values: { value: string; text: string }[];
          }[];
        };
      };
      expect(Object.keys(output).slice(-3)).toEqual([
        "command",
        "elapsedMs",
        "warnings",
      ]);
      expect(output.command).toBe("report");
      expect(Number.isInteger(output.elapsedMs)).toBe(true);
      expect(output.warnings).toEqual([]);
      const flags = firstPage(checked.stdout())["flags"] as {
        checkId: string;
        name: string;
      }[];
      for (const flag of flags) {
        const dimension = output.repo.dimensions.find(
          (entry) => entry.dimension === flag.checkId,
        );
        expect(dimension?.name).toBe(flag.name);
      }
      const term = output.repo.dimensions.find(
        (entry) => entry.dimension === "term.sign-in",
      );
      expect(term?.name).toBe("Wording: Sign in");
      expect(term?.values[0]).toMatchObject({
        value: "log in",
        text: "log in",
      });
    },
  );

  it(
    "carries a config problem and a doc too large to read in warnings",
    { timeout: 30_000 },
    async () => {
      const repo = await repoWithDocs(7, {
        ".tulis/config.yaml": "nonsense: true\nmaxFileSize: 1KB\n",
        "docs/big.md": `# Big\n\n${"Run the tool. ".repeat(200)}\n`,
      });
      repos.push(repo);
      const run = capture(repo.dir);
      expect(await runCli(["report", "--format", "json"], run.io)).toBe(0);
      const { warnings } = JSON.parse(run.stdout()) as { warnings: string[] };
      // The same lines as on stderr, where the summary comes last.
      expect(run.stderr().trimEnd().split("\n").slice(0, -1)).toEqual(warnings);
      expect(warnings.some((line) => line.includes("nonsense"))).toBe(true);
      expect(warnings.some((line) => line.includes("docs/big.md"))).toBe(true);
    },
  );

  it(
    "prints nothing GitHub Actions could read as a command",
    { timeout: 30_000 },
    async () => {
      const page = "docs/##[error]x/a.md";
      const repo = await repoWithDocs(7, {
        [page]: "# A page\n\nRun the tool.\n",
      });
      repos.push(repo);
      const report = async (actions: string | undefined): Promise<string> => {
        const env = { ...process.env, GITHUB_ACTIONS: actions };
        const run = capture(repo.dir, { env });
        expect(await runCli(["report", "--format", "json"], run.io)).toBe(0);
        return run.stdout().replace(/"elapsedMs": \d+/, '"elapsedMs": 0');
      };
      const plain = await report(undefined);
      const safe = await report("true");
      // Control: outside Actions the folder name is there as it is.
      expect(plain).toContain("##[error]");
      expect(safe).not.toContain("##[");
      expect(JSON.parse(safe)).toEqual(JSON.parse(plain));
    },
  );
});
