import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { loadTeamSetup, prepareDoc } from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckOutcome } from "./messages.js";
import { createFolderTurns } from "./folder-turns.js";
import { createPageChecker, type PageChecker } from "./page-checker.js";

const control = vi.hoisted((): { openError: Error | undefined } => ({
  openError: undefined,
}));

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    openPageCheckSession: (
      ...args: Parameters<typeof pena.openPageCheckSession>
    ): ReturnType<typeof pena.openPageCheckSession> =>
      control.openError === undefined
        ? pena.openPageCheckSession(...args)
        : Promise.reject(control.openError),
  };
});

// Each check reads a repo through git.
const SLOW = { timeout: 30_000 };

const SECRET = "Zebrafish";
const TEAM_WORDS = `version: 1
groups:
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
    preferred: widget
`;

const repos: TestRepo[] = [];
const checkers: { checker: PageChecker; folder: string }[] = [];

afterEach(async () => {
  control.openError = undefined;
  // A check waits for the counting before it, so nothing writes during cleanup.
  for (const { checker, folder } of checkers.splice(0)) {
    const file = join(folder, "gone.md");
    await checker.check({ folder, file, text: "", count: true, whole: false });
  }
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function repoWith(
  files: Readonly<Record<string, string>> = {},
): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  await repo.commit({
    message: "docs",
    files: {
      ".tulis/variants.yaml": TEAM_WORDS,
      "docs/a.md": "# First page\n\nOpen the widget.\n",
      ...files,
    },
  });
  return repo;
}

function check(
  repo: TestRepo,
  file: string,
  text: string,
): Promise<CheckOutcome> {
  const checker = createPageChecker(
    { gitPath: undefined },
    createFolderTurns({ settled: () => Promise.resolve() }),
  );
  checkers.push({ checker, folder: repo.dir });
  return checker.check({
    folder: repo.dir,
    file,
    text,
    count: true,
    whole: false,
  });
}

const notChecked = (reason: object): object => ({
  kind: "not-checked",
  reason,
});

describe("a page over the size limit", SLOW, () => {
  it("is answered before it is parsed", async () => {
    const repo = await repoWith({
      ".tulis/config.yaml": "version: 1\nmaxFileSize: 10KB\n",
    });
    repo.writeFile("docs/bad.mdx", "x");
    const file = join(repo.dir, "docs", "bad.mdx");
    const broken = "# A\n\n<Open\n";
    // Control: within the limit, the parser is what refuses this text.
    expect(await check(repo, file, broken)).toEqual(
      notChecked({ kind: "invalid-mdx", line: 4 }),
    );
    const long = `${broken}${"x".repeat(20_000)}`;
    expect(await check(repo, file, long)).toMatchObject(
      notChecked({ kind: "too-large", size: long.length }),
    );
  });
});

describe("a path that leaves the repo", SLOW, () => {
  async function outside(): Promise<{ repo: TestRepo; secret: string }> {
    const repo = await repoWith();
    const secret = join(dirname(repo.dir), "secret.md");
    writeFileSync(secret, SECRET);
    return { repo, secret };
  }

  it("is refused outside the repo, also through ..", async () => {
    const { repo, secret } = await outside();
    const dotted = `${repo.dir}${sep}docs${sep}..${sep}..${sep}secret.md`;
    for (const file of [secret, dotted]) {
      // Control: plain fs reads it.
      expect(readFileSync(file, "utf8")).toBe(SECRET);
      expect(await check(repo, file, "x")).toEqual(
        notChecked({ kind: "outside-repo" }),
      );
    }
  });

  it("is refused through a link to a folder", async () => {
    const { repo } = await outside();
    symlinkSync(dirname(repo.dir), join(repo.dir, "up"), "junction");
    const file = join(repo.dir, "up", "secret.md");
    expect(readFileSync(file, "utf8")).toBe(SECRET);
    expect(await check(repo, file, "x")).toEqual(notChecked({ kind: "link" }));
  });

  // Windows needs a special right to make a link to a file.
  it.skipIf(process.platform === "win32")(
    "is refused through a link to a file",
    async () => {
      const { repo, secret } = await outside();
      const file = join(repo.dir, "docs", "b.md");
      symlinkSync(secret, file);
      expect(readFileSync(file, "utf8")).toBe(SECRET);
      expect(await check(repo, file, "x")).toEqual(
        notChecked({ kind: "link" }),
      );
    },
  );
});

describe("a page path that looks like an option", SLOW, () => {
  it("is read as a path", async () => {
    const name = "--output=pwned.md";
    const repo = await repoWith({
      [name]: "# Page\n\nOpen the widget.\n",
      "-x.md": "# Page\n",
    });
    // Control: given to git with no "--", the name is taken as an option.
    repo.writeFile("docs/a.md", "# Changed\n");
    await repo.git(["diff", "HEAD", name]);
    expect(existsSync(join(repo.dir, "pwned.md"))).toBe(true);
    const other = await repoWith({ [name]: "# Page\n" });

    const file = join(other.dir, name);
    expect(
      await check(other, file, "# Page\n\nOpen the gizmo.\n"),
    ).toMatchObject({
      kind: "checked",
      lines: "changed",
      flags: [{ level: "strong" }],
    });
    expect(existsSync(join(other.dir, "pwned.md"))).toBe(false);
    expect(
      await check(repo, join(repo.dir, "-x.md"), "# Page\n"),
    ).toMatchObject({ kind: "checked", lines: "changed", flags: [] });
  });
});

describe("the answer", SLOW, () => {
  it("holds nothing from a hostile team file", async () => {
    const repo = await repoWith();
    const lists = Array.from(
      { length: 20 },
      (_, n) =>
        `a${String(n + 1)}: &a${String(n + 1)} [*a${String(n)}, *a${String(n)}]`,
    );
    repo.writeFile(
      ".tulis/config.yaml",
      `version: 1\n${SECRET}: true\na0: &a0 [${SECRET}]\n${lists.join("\n")}\n`,
    );
    // Control: the engine's own error can quote the file.
    await expect(loadTeamSetup(repo.dir)).rejects.toThrow();
    const outcome = await check(repo, join(repo.dir, "docs", "a.md"), "x");
    expect(outcome).toStrictEqual({
      kind: "failed",
      problem: "team-file",
      errorName: undefined,
      file: ".tulis/config.yaml",
      path: join(repo.dir, ".tulis", "config.yaml"),
    });
  });

  it("holds no text from an MDX error that quotes the page", async () => {
    const repo = await repoWith();
    repo.writeFile("docs/b.mdx", "x");
    const text = `# A\n\n<${SECRET}>\n\ntext\n`;
    // Control: the parser's message names the word from the page.
    const prepared = prepareDoc(text, "mdx");
    expect(prepared.kind === "skipped" && prepared.message).toContain(SECRET);
    const outcome = await check(repo, join(repo.dir, "docs", "b.mdx"), text);
    expect(outcome).toMatchObject(notChecked({ kind: "invalid-mdx" }));
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });

  it("holds only an error's class name", async () => {
    const repo = await repoWith();
    control.openError = new TypeError(`${SECRET} in ${repo.dir}`);
    expect(
      await check(repo, join(repo.dir, "docs", "a.md"), "x"),
    ).toStrictEqual({
      kind: "failed",
      problem: "other",
      errorName: "TypeError",
    });
  });

  it("holds only the flagged words of a page, not the rest of it", async () => {
    const repo = await repoWith();
    const text = `# ${SECRET}\n\nOpen the gizmo ${SECRET}.\n`;
    const outcome = await check(repo, join(repo.dir, "docs", "a.md"), text);
    const answer = JSON.stringify(outcome);
    expect(answer).toContain('"level":"strong"');
    // The flagged word and its fix are shown to the writer; nothing else is.
    expect(answer).toContain('"before":"gizmo","after":"widget"');
    for (const word of [SECRET, "Open", "First page"]) {
      expect(answer).not.toContain(word);
    }
  });
});

/** Every file under `folder` with its bytes, except Tulis's own folder. */
function snapshot(folder: string, root = folder): Map<string, string> {
  const files = new Map<string, string>();
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const shown = relative(root, path).split(sep).join("/");
    if (shown === ".git/tulis") continue;
    if (lstatSync(path).isDirectory()) {
      for (const [key, value] of snapshot(path, root)) files.set(key, value);
    } else {
      files.set(shown, readFileSync(path, "base64"));
    }
  }
  return files;
}

describe("the repo", SLOW, () => {
  it("is written to only under .git/tulis", async () => {
    const repo = await repoWith();
    const before = snapshot(repo.dir);
    const file = join(repo.dir, "docs", "a.md");
    const text = "# First page\n\nOpen the gizmo.\n";
    expect(await check(repo, file, text)).toMatchObject({ kind: "checked" });
    // A second check comes after the first one's counting.
    await checkers[0]?.checker.check({
      folder: repo.dir,
      file: join(repo.dir, "gone.md"),
      text: "",
      count: true,
      whole: false,
    });
    expect(existsSync(join(repo.dir, ".git", "tulis", "stats.json"))).toBe(
      true,
    );
    expect(snapshot(repo.dir)).toEqual(before);
  });
});
