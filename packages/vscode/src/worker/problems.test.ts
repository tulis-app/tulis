// Real repos for what the worker says when a folder or page can't be checked,
// and for what it says besides about one it could.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cloneTestRepo, createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { allTurnsDone, makeTurns } from "../test-support/turns.js";
import { createFolderIndexer } from "./folder-indexer.js";
import { parseReply, type CheckOutcome } from "./messages.js";
import { createPageChecker } from "./page-checker.js";

const SLOW = { timeout: 30_000 };
const setup = { gitPath: undefined };
const repos: TestRepo[] = [];

afterEach(async () => {
  await allTurnsDone();
  for (const repo of repos.splice(0).reverse()) repo.cleanup();
});

function docs(count: number): Record<string, string> {
  const files: Record<string, string> = {};
  for (let number = 1; number <= count; number += 1) {
    files[`docs/${String(number)}.md`] = "# A page\n\nOpen the window.\n";
  }
  return files;
}

async function newRepo(branch = "main", count = 1): Promise<TestRepo> {
  const repo = await createTestRepo({ branch });
  repos.push(repo);
  if (count > 0) {
    await repo.commit({ message: "docs", files: docs(count) });
  }
  return repo;
}

/** The answers for learning the folder and for checking a page in it. */
async function answers(folder: string, text = "# New page\n") {
  const indexed = await createFolderIndexer(setup).index(folder);
  const checked = await createPageChecker(setup, makeTurns()).check({
    folder,
    file: join(folder, "new.md"),
    text,
    count: false,
    whole: false,
  });
  return { indexed, checked };
}

/** Both answers are this failure, and the extension accepts it. */
async function expectFailure(folder: string, facts: object): Promise<void> {
  const expected = { kind: "failed", errorName: undefined, ...facts };
  try {
    // A page that is not on disk would be refused before anything else.
    writeFileSync(join(folder, "new.md"), "# Saved\n");
  } catch {
    // There is no folder to write it in.
  }
  const { indexed, checked } = await answers(folder);
  expect(indexed).toStrictEqual(expected);
  expect(checked).toStrictEqual(expected);
  const reply = { kind: "check-reply", id: 1, outcome: checked };
  expect(parseReply(reply)).toStrictEqual(reply);
}

/** A check of a new page that is on disk. */
async function checkPage(repo: TestRepo, text: string): Promise<CheckOutcome> {
  repo.writeFile("new.md", "# Saved\n");
  const { checked } = await answers(repo.dir, text);
  return checked;
}

async function notesFor(repo: TestRepo, text: string) {
  const outcome = await checkPage(repo, text);
  const reply = { kind: "check-reply", id: 1, outcome };
  expect(parseReply(reply)).toStrictEqual(reply);
  return outcome.kind === "checked" ? outcome.notes : outcome;
}

describe("why a folder can't be checked", SLOW, () => {
  it("says the folder is gone", async () => {
    const repo = await newRepo();
    await expectFailure(join(repo.dir, "deleted"), { problem: "folder-gone" });
  });

  it("says the same when a file is where the folder was", async () => {
    const repo = await newRepo();
    await expectFailure(join(repo.dir, "docs", "1.md"), {
      problem: "folder-gone",
    });
  });

  it("says a repo has no branches", async () => {
    const repo = await newRepo("main", 0);
    await expectFailure(repo.dir, { problem: "no-branches" });
  });

  it("names the main branch it looked for", async () => {
    const repo = await newRepo("trunk");
    await expectFailure(repo.dir, {
      problem: "no-prod-branch",
      branch: "main",
    });
  });

  it("names the file and line of a config error", async () => {
    const repo = await newRepo();
    repo.writeFile(
      ".tulis/config.yaml",
      "version: 1\n# one\n# two\nminDocs: many\n",
    );
    await expectFailure(repo.dir, {
      problem: "team-file",
      file: ".tulis/config.yaml",
      path: join(repo.dir, ".tulis", "config.yaml"),
      line: 4,
    });
  });

  it("names the word groups file", async () => {
    const repo = await newRepo();
    repo.writeFile(".tulis/variants.yaml", "version: 1\ngroups: 3\n");
    await expectFailure(repo.dir, {
      problem: "team-file",
      file: ".tulis/variants.yaml",
      path: join(repo.dir, ".tulis", "variants.yaml"),
      line: 2,
    });
  });

  it("leaves out the line of an error that has none", async () => {
    const repo = await newRepo();
    repo.writeFile(".tulis/config.yaml", `# ${"x".repeat(70_000)}\n`);
    await expectFailure(repo.dir, {
      problem: "team-file",
      file: ".tulis/config.yaml",
      path: join(repo.dir, ".tulis", "config.yaml"),
    });
  });

  it.each(["--output=x", "[x](command:y)"])(
    "never passes on the branch name %s from config",
    async (name) => {
      const repo = await newRepo();
      repo.writeFile(
        ".tulis/config.yaml",
        `version: 1\nprodBranch: "${name}"\n`,
      );
      await expectFailure(repo.dir, {
        problem: "team-file",
        file: ".tulis/config.yaml",
        path: join(repo.dir, ".tulis", "config.yaml"),
        line: 2,
      });
    },
  );
});

describe("what learning found", SLOW, () => {
  it("says the docs are too few", async () => {
    const repo = await newRepo("main", 3);
    const { indexed } = await answers(repo.dir);
    expect(indexed).toMatchObject({
      tooFewDocs: { found: 3, needed: 5 },
      shallow: false,
    });
  });

  it("says nothing of it with enough docs", async () => {
    const repo = await newRepo("main", 5);
    const { indexed } = await answers(repo.dir);
    expect(indexed).toMatchObject({ tooFewDocs: undefined, shallow: false });
  });

  it("says a clone is shallow", async () => {
    const source = await newRepo();
    await source.commit({ message: "more", files: docs(2) });
    const clone = await cloneTestRepo(source, { depth: 1, branch: "main" });
    repos.push(clone);
    const { indexed } = await answers(clone.dir);
    expect(indexed).toMatchObject({ shallow: true });
  });
});

describe("the notes on a checked page", SLOW, () => {
  it("has none for a page with nothing to warn about", async () => {
    const repo = await newRepo();
    expect(await notesFor(repo, "# New page\n")).toEqual([]);
  });

  it("warns of an ignore comment without an end", async () => {
    const repo = await newRepo();
    const text = "# New page\n\n<!-- tulis-ignore-start -->\n\nOpen it.\n";
    expect(await notesFor(repo, text)).toEqual([
      "Line 3: tulis-ignore-start has no end, so the rest of the page is ignored.",
    ]);
  });

  it("warns of a wrong check name", async () => {
    const repo = await newRepo();
    const text = "# New page\n\n<!-- tulis-ignore Sign_In -->\n\nOpen it.\n";
    expect(await notesFor(repo, text)).toEqual([
      "Line 3: wrong check name in the ignore comment, no effect. Names look like term.sign-in.",
    ]);
  });

  it("puts the page's problems before the team files' notes", async () => {
    const repo = await newRepo();
    repo.writeFile(".tulis/config.yaml", "version: 1\nthreshhold: 0.9\n");
    repo.writeFile(
      ".tulis/variants.yaml",
      "version: 1\ngroups:\n  - id: nope\n    enabled: false\n  - id: gone\n    preferred: x\n",
    );
    repo.writeFile(".tulis/decisions/sam.yaml", "version: [\n");
    const text = "# New page\n\n<!-- tulis-ignore-end -->\n";
    const notes = await notesFor(repo, text);
    expect(notes).toEqual([
      "Line 3: tulis-ignore-end has no start, no effect.",
      expect.stringMatching(/^\.tulis\/config\.yaml line 2: .*threshhold/),
      'Note: .tulis/variants.yaml turns off "nope", but there is no built-in group with that name.',
      'Note: .tulis/variants.yaml picks a term for "gone", but no built-in group with that name is in use.',
      expect.stringContaining("sam.yaml"),
    ]);
  });

  it("keeps 19 and says how many more there are", async () => {
    const repo = await newRepo();
    const text = `# New page\n${"\n<!-- tulis-ignore-end -->\n".repeat(25)}`;
    const notes = await notesFor(repo, text);
    expect(notes).toHaveLength(20);
    expect(notes).toHaveProperty("19", "+ 6 more warnings");
  });
});

describe("a folder with no docs folder of its own", SLOW, () => {
  it("is not said to be gone", async () => {
    const repo = await newRepo();
    const plain = join(dirname(repo.dir), "plain");
    mkdirSync(plain);
    await expectFailure(plain, { problem: "not-a-repo" });
  });
});
