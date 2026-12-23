import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import type { CliIo, CliPrompt } from "./cli-io.js";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE, savePendingList } from "./test-support.js";

const repos: TestRepo[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) {
    repo.cleanup();
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const A = "ab".repeat(20);

interface FakePrompt extends CliPrompt {
  readonly questions: string[];
  closed: number;
}

/** Answers from a list; undefined (or running out) means the input ended. */
function fakePrompt(
  answers: readonly (string | undefined)[],
  interactive = true,
): FakePrompt {
  let next = 0;
  const prompt: FakePrompt = {
    interactive,
    questions: [],
    closed: 0,
    ask(question) {
      prompt.questions.push(question);
      const answer = answers[next];
      next += 1;
      return Promise.resolve(answer);
    },
    close() {
      prompt.closed += 1;
    },
  };
  return prompt;
}

function withPrompt(io: CliIo, prompt: CliPrompt): CliIo {
  return { ...io, prompt };
}

async function newRepo(files: Record<string, string> = {}): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({
    message: "docs",
    files: { "docs/a.md": "# A\n\nHello there.\n", ...files },
    date: COMMIT_DATE,
  });
  return repo;
}

interface Pair {
  readonly id: string;
  readonly words: readonly [string, string];
  readonly templates?: boolean;
  readonly commits?: number;
}

function pendingText(pairs: readonly Pair[]): string {
  return JSON.stringify({
    groups: pairs.map((pair) => ({
      id: pair.id,
      words: pair.words,
      templates:
        pair.templates === true
          ? {
              templatePairs: 3,
              docs: 4,
              examples: [
                { first: "Click the {UI} button.", second: "Select it." },
              ],
            }
          : null,
      history:
        pair.commits === undefined
          ? null
          : {
              directions: [
                {
                  from: pair.words[0],
                  to: pair.words[1],
                  swaps: pair.commits,
                  commits: pair.commits,
                  newestTime: 5,
                },
              ],
              commits: pair.commits,
              examples: [{ commit: A, path: "docs/a.md", line: 12 }],
            },
    })),
    overLimit: 0,
  });
}

function savePending(repo: TestRepo, text: string): void {
  savePendingList(repo, text);
}

function variantsFile(repo: TestRepo): string {
  return readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8");
}

const THREE: readonly Pair[] = [
  {
    id: "click-select",
    words: ["click", "select"],
    templates: true,
    commits: 2,
  },
  { id: "tap-touch", words: ["tap", "touch"], commits: 3 },
  { id: "open-view", words: ["open", "view"], templates: true },
];

const QUESTION = "One word group? (y, n, Enter = later, q = stop) ";

describe("tulis variants review without a terminal", () => {
  it("needs a prompt, and never opens the repo", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-review-"));
    folders.push(folder);
    const none = capture(folder);
    expect(await runCli(["variants", "review"], none.io)).toBe(2);
    expect(none.stdout()).toBe("");
    const message =
      "tulis variants review needs a terminal. In a script, use accept or reject with an ID.\n";
    expect(none.stderr()).toBe(message);

    const prompt = fakePrompt(["y"], false);
    const quiet = capture(folder);
    expect(
      await runCli(["variants", "review"], withPrompt(quiet.io, prompt)),
    ).toBe(2);
    expect(quiet.stderr()).toBe(message);
    expect(prompt.questions).toEqual([]);
    expect(prompt.closed).toBe(1);
  });

  it("writes nothing in a repo", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText(THREE));
    const run = capture(repo.dir);
    expect(await runCli(["variants", "review"], run.io)).toBe(2);
    expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
  });
});

describe("tulis variants review", () => {
  it("says so when no list is saved, or nothing is left", async () => {
    const repo = await newRepo();
    const prompt = fakePrompt([]);
    const none = capture(repo.dir);
    expect(
      await runCli(["variants", "review"], withPrompt(none.io, prompt)),
    ).toBe(0);
    expect(none.stdout()).toBe("No word pairs yet. Run tulis index first.\n");
    savePending(repo, JSON.stringify({ groups: [], overLimit: 0 }));
    const empty = capture(repo.dir);
    expect(
      await runCli(["variants", "review"], withPrompt(empty.io, prompt)),
    ).toBe(0);
    expect(empty.stdout()).toBe("No word pairs to suggest.\n");
    expect(prompt.questions).toEqual([]);
    expect(prompt.closed).toBe(2);
  });

  it("adds on y, rejects on n, leaves a pair on Enter, then sums up", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText(THREE));
    const prompt = fakePrompt(["y", "n", ""]);
    const run = capture(repo.dir);
    expect(
      await runCli(["variants", "review"], withPrompt(run.io, prompt)),
    ).toBe(0);
    expect(run.stdout()).toBe(
      [
        "1 of 3  click, select",
        '  3 sentences, 4 pages: "Click the {UI} button.", "Select it."',
        "  2 edits: docs/a.md:12 (abababa)",
        "  Added",
        "",
        "2 of 3  tap, touch",
        "  3 edits: docs/a.md:12 (abababa)",
        "  Rejected",
        "",
        "3 of 3  open, view",
        '  3 sentences, 4 pages: "Click the {UI} button.", "Select it."',
        "  Later",
        "",
        "1 added, 1 rejected, 1 left.",
        "Commit .tulis/variants.yaml to share. The next run reads every doc again.",
        "",
      ].join("\n"),
    );
    expect(prompt.questions).toEqual([QUESTION, QUESTION, QUESTION]);
    expect(prompt.closed).toBe(1);
    const file = variantsFile(repo);
    expect(file).toContain("  - id: click-select");
    expect(file).toContain("source: discovered");
    expect(file).toContain('  - variants: ["tap", "touch"]');
    expect(file).not.toContain("open");
  });

  it("keeps the answers given when the writer stops with q", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText(THREE));
    const prompt = fakePrompt(["Yes", " Q "]);
    const run = capture(repo.dir);
    expect(
      await runCli(["variants", "review"], withPrompt(run.io, prompt)),
    ).toBe(0);
    const lines = run.stdout().trimEnd().split("\n");
    expect(lines.slice(-2)).toEqual([
      "1 added, 0 rejected, 2 left.",
      "Commit .tulis/variants.yaml to share. The next run reads every doc again.",
    ]);
    expect(variantsFile(repo)).toContain("  - id: click-select");
    expect(prompt.closed).toBe(1);
  });

  it("stops when the input ends at the first question", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText(THREE));
    const prompt = fakePrompt([undefined]);
    const run = capture(repo.dir);
    expect(
      await runCli(["variants", "review"], withPrompt(run.io, prompt)),
    ).toBe(0);
    const out = run.stdout();
    expect(out.endsWith("\n0 added, 0 rejected, 3 left.\n")).toBe(true);
    expect(out).not.toContain("Commit .tulis");
    expect(out).not.toContain("next run");
    expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
    expect(prompt.closed).toBe(1);
  });

  it("asks again after an unclear answer", async () => {
    const repo = await newRepo();
    savePending(repo, pendingText([THREE[0] as Pair]));
    const prompt = fakePrompt(["maybe", "Y"]);
    const run = capture(repo.dir);
    expect(
      await runCli(["variants", "review"], withPrompt(run.io, prompt)),
    ).toBe(0);
    const lines = run.stdout().split("\n");
    const unclear = lines.indexOf("Type y, n, q or Enter.");
    expect(unclear).toBeGreaterThan(0);
    expect(lines[unclear + 1]).toBe("  Added");
    expect(prompt.questions).toHaveLength(2);
    expect(run.stdout()).not.toContain("maybe");
    expect(run.stdout()).toContain("1 added, 0 rejected, 0 left.");
  });

  it("names only the shipped groups each accept switches off itself", async () => {
    const repo = await newRepo();
    savePending(
      repo,
      pendingText([
        { id: "enter-login", words: ["enter", "login"], commits: 2 },
        { id: "login-open", words: ["login", "open"], commits: 2 },
        { id: "access-sign-in", words: ["access", "sign in"], commits: 2 },
      ]),
    );
    const prompt = fakePrompt(["y", "y", "y"]);
    const run = capture(repo.dir);
    expect(
      await runCli(["variants", "review"], withPrompt(run.io, prompt)),
    ).toBe(0);
    const switches = run
      .stdout()
      .split("\n")
      .filter((line) => line.startsWith("  This switches off"));
    expect(switches).toHaveLength(2);
    expect(switches[0]).toContain('"login" (login, log in)');
    expect(switches[1]).toContain('"signin" (sign-in, sign in)');
    expect(run.stdout()).toContain("3 added, 0 rejected, 0 left.");
  });

  it.skipIf(process.platform === "win32")(
    "stops with the refused line and exit 2 when a write is refused",
    async () => {
      const repo = await newRepo();
      const outside = join(repo.dir, "elsewhere.yaml");
      writeFileSync(outside, "version: 1\n");
      mkdirSync(join(repo.dir, ".tulis"));
      symlinkSync(outside, join(repo.dir, ".tulis", "variants.yaml"));
      savePending(repo, pendingText(THREE));
      const prompt = fakePrompt(["y", "y", "y"]);
      const run = capture(repo.dir);
      expect(
        await runCli(["variants", "review"], withPrompt(run.io, prompt)),
      ).toBe(2);
      expect(run.stderr()).toBe(
        "Not saved: can't change .tulis/variants.yaml (The file is not a regular file).\n",
      );
      expect(run.stdout()).toContain("0 added, 0 rejected, 3 left.\n");
      expect(prompt.questions).toHaveLength(1);
      expect(prompt.closed).toBe(1);
      expect(readFileSync(outside, "utf8")).toBe("version: 1\n");
    },
  );

  it("closes the prompt when the repo can't be opened", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tulis-review-"));
    folders.push(folder);
    const prompt = fakePrompt(["y"]);
    const run = capture(folder);
    expect(
      await runCli(["variants", "review"], withPrompt(run.io, prompt)),
    ).toBe(2);
    expect(prompt.closed).toBe(1);
  });
});

describe("tulis variants with a pair the file can't hold", () => {
  it("never lists it and treats its ID as unknown", async () => {
    const repo = await newRepo();
    const long = "a".repeat(101);
    savePending(
      repo,
      pendingText([
        { id: "long-word", words: [long, "bravo"], commits: 2 },
        { id: "tap-touch", words: ["tap", "touch"], commits: 2 },
      ]),
    );
    const list = capture(repo.dir);
    expect(await runCli(["variants"], list.io)).toBe(0);
    expect(list.stdout()).toContain("1 suggested word pair\n");
    expect(list.stdout()).not.toContain("long-word");
    expect(list.stdout()).not.toContain(long);
    const accept = capture(repo.dir);
    expect(await runCli(["variants", "accept", "long-word"], accept.io)).toBe(
      2,
    );
    expect(accept.stderr()).toBe(
      'No pair with the ID "long-word". See the list: tulis variants\n',
    );
    expect(existsSync(join(repo.dir, ".tulis"))).toBe(false);
  });
});
