import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createGitRunner } from "../corpora/fetch-corpus.ts";
import {
  failIfTimedOut,
  makeCorpusSnapshot,
  writePages,
} from "./make-snapshot.ts";
import type { SnapshotCorpus } from "./snapshot-types.ts";

const PLANTED = "Zebra crossings need patient drivers";

function doc(heading: string): string {
  return `# Guide\n\nThis page explains one topic.\n\n## ${heading}\n\nText about ${PLANTED.toLowerCase()}.\n`;
}

const FILES: Record<string, string> = {
  "docs/one.md": doc("Getting started"),
  "docs/two.md": doc("Basic setup"),
  "docs/three.md": doc("Daily usage"),
  "docs/four.md": doc("Common problems"),
  "docs/five.md": doc("Further reading"),
  "docs/six.md": doc("Release notes"),
  "docs/odd.md": doc("Getting Started With Everything"),
  "readme.md": "# Not a doc page\n",
};

// Other test files make corpus copies in the shared temp folder at the same
// time, and tempCopies() below counts them, so this file points the temp
// folder at its own private one. Each Vitest worker has its own environment.
const TEMP_VARIABLES = ["TMPDIR", "TEMP", "TMP"] as const;
const savedTemp = TEMP_VARIABLES.map((name) => process.env[name]);
let privateTemp = "";

beforeAll(() => {
  privateTemp = mkdtempSync(join(tmpdir(), "tulis-snapshot-test-"));
  for (const name of TEMP_VARIABLES) {
    process.env[name] = privateTemp;
  }
});

afterAll(() => {
  for (const [index, name] of TEMP_VARIABLES.entries()) {
    const saved = savedTemp[index];
    if (saved === undefined) {
      Reflect.deleteProperty(process.env, name);
    } else {
      process.env[name] = saved;
    }
  }
  rmSync(privateTemp, { recursive: true, force: true });
});

const repos: TestRepo[] = [];

afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
});

async function fakeCorpus(): Promise<{
  corpus: SnapshotCorpus;
  corporaDir: string;
  commit: string;
}> {
  const repo = await createTestRepo();
  repos.push(repo);
  const commit = await repo.commit({ message: "docs", files: FILES });
  // createTestRepo always names its folder "repo", so that is the corpus name.
  const corpus: SnapshotCorpus = {
    name: basename(repo.dir),
    docsPath: "docs",
    configYaml: 'version: 1\ninclude:\n  - "docs/**/*.md"\n',
  };
  return { corpus, corporaDir: dirname(repo.dir), commit };
}

function tempCopies(): string[] {
  return readdirSync(tmpdir()).filter((name) =>
    name.startsWith("tulis-bench-"),
  );
}

describe("makeCorpusSnapshot", () => {
  it("records the commit, a scrubbed report and sorted checks", async () => {
    const { corpus, corporaDir, commit } = await fakeCorpus();
    const logs: string[] = [];
    const before = tempCopies();
    const snapshot = await makeCorpusSnapshot({
      corpus,
      corporaDir,
      pages: 5,
      log: (line) => logs.push(line),
    });

    expect(snapshot.formatVersion).toBe(1);
    expect(snapshot.corpus).toBe(corpus.name);
    expect(snapshot.commit).toBe(commit);
    expect(snapshot.report).toMatchObject({ kind: "house-style-report" });
    const files = snapshot.checks.map((check) => check.file);
    expect(files).toHaveLength(5);
    expect(files).toEqual([...files].sort());
    expect(files.every((file) => file.startsWith("docs/"))).toBe(true);
    const text = JSON.stringify(snapshot);
    expect(text).not.toContain("Zebra");
    expect(text).not.toContain("patient");
    expect(text).not.toContain("tulisVersion");
    expect(logs.some((line) => line.includes("indexed in"))).toBe(true);
    expect(logs.some((line) => line.includes("checked 5 pages"))).toBe(true);
    expect(tempCopies()).toEqual(before);
  });

  it("flags the odd page", async () => {
    const { corpus, corporaDir } = await fakeCorpus();
    const snapshot = await makeCorpusSnapshot({ corpus, corporaDir });
    const odd = snapshot.checks.find((check) => check.file === "docs/odd.md");
    expect(odd).toBeDefined();
    const result = odd?.result as { pages: { flags: unknown[] }[] };
    expect(result.pages[0]?.flags.length).toBeGreaterThan(0);
  });

  it("gives equal snapshots on two runs", async () => {
    const { corpus, corporaDir } = await fakeCorpus();
    const first = await makeCorpusSnapshot({ corpus, corporaDir });
    const second = await makeCorpusSnapshot({ corpus, corporaDir });
    expect(second).toEqual(first);
  });

  it("throws when the corpus folder is missing", async () => {
    const { corpus, corporaDir } = await fakeCorpus();
    await expect(
      makeCorpusSnapshot({
        corpus: { ...corpus, name: "missing-corpus" },
        corporaDir,
      }),
    ).rejects.toThrow("Run pnpm corpora first.");
  });

  it("removes the copy and names the command when index fails", async () => {
    const { corpus, corporaDir } = await fakeCorpus();
    const before = tempCopies();
    await expect(
      makeCorpusSnapshot({
        corpus: { ...corpus, configYaml: "version: [unclosed\n" },
        corporaDir,
      }),
    ).rejects.toThrow(/tulis index exited with code \d+/);
    expect(tempCopies()).toEqual(before);
  });
});

describe("the CLI time-limit message", () => {
  it("still contains the phrase the snapshot maker looks for", () => {
    const messages = fileURLToPath(
      new URL("../../packages/cli/src/messages.ts", import.meta.url),
    );
    expect(existsSync(messages)).toBe(true);
    expect(readFileSync(messages, "utf8")).toContain("took too long to read");
  });
});

describe("failIfTimedOut", () => {
  it("throws the machine-speed message when stderr has the phrase", () => {
    expect(() => {
      failIfTimedOut("gitlab", {
        stderr: "docs/a.md took too long to read and was skipped.\n",
      });
    }).toThrow(
      "gitlab: a doc hit Tulis's time limit, so the results would depend on machine speed. Rerun on a quieter machine.",
    );
  });

  it("does nothing for the normal first-run message", () => {
    expect(() => {
      failIfTimedOut("gitlab", { stderr: "Tulis had nothing saved yet.\n" });
    }).not.toThrow();
  });
});

describe("writePages", () => {
  it("writes a page byte for byte (BOM, CRLF, trailing blank lines)", async () => {
    const repo = await createTestRepo();
    repos.push(repo);
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("# Title\r\n\r\nText.\r\n\r\n\r\n", "utf8"),
    ]);
    await repo.commit({ message: "crlf", files: { "docs/crlf.md": bytes } });
    rmSync(join(repo.dir, "docs"), { recursive: true });
    await writePages(createGitRunner(), repo.dir, ["docs/crlf.md"]);
    const written = readFileSync(join(repo.dir, "docs", "crlf.md"));
    expect(written.equals(bytes)).toBe(true);
  });
});
