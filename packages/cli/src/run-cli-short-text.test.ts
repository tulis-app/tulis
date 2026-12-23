/**
 * The short text of `tulis index`, `fix`, `dismiss`, `variants`, `discover` and
 * `stats` on a terminal: what is painted, and what never reaches the screen.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CliIo, CliPrompt } from "./cli-io.js";
import { discoverSummaryLines, historySkippedValue } from "./messages.js";
import { runCli } from "./run-cli.js";
import type { Style } from "./style.js";
import {
  checkPageText,
  COMMIT_DATE,
  FIX_PAGE,
  NOW,
  repoForFix,
  savePendingList,
} from "./test-support.js";

const T = { timeout: 60_000 };
const ESC = String.fromCodePoint(0x1b);
const BIDI = String.fromCodePoint(0x202e);
/** Clears the progress line; not part of the text. */
const ERASE = `${ESC}[K`;
const BOLD = `${ESC}[1m`;
const DIM = `${ESC}[2m`;
const CYAN = `${ESC}[36m`;
const GREEN = `${ESC}[32m`;
const RED = `${ESC}[31m`;

const PENDING = JSON.stringify({
  groups: [
    {
      id: "click-select",
      words: ["click", "select"],
      templates: {
        templatePairs: 2,
        docs: 3,
        examples: [{ first: "Click it.", second: "Select it." }],
      },
      history: null,
    },
  ],
  overLimit: 1,
});

interface Result {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface Mode {
  readonly terminal: boolean;
  readonly noColour?: boolean;
  readonly actions?: boolean;
}

async function run(
  cwd: string,
  args: readonly string[],
  mode: Mode,
  prompt?: CliPrompt,
): Promise<Result> {
  // Each of these changes colour, and the machine running the tests may set them.
  vi.stubEnv("NO_COLOR", undefined);
  vi.stubEnv("FORCE_COLOR", undefined);
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    cwd,
    env: {
      ...process.env,
      NO_COLOR: mode.noColour === true ? "1" : undefined,
      CI: undefined,
      TERM: undefined,
      GITHUB_ACTIONS: mode.actions === true ? "true" : undefined,
    },
    now: () => NOW,
    stdout: {
      isTTY: mode.terminal,
      write: (text) => {
        stdout += text;
      },
    },
    stderr: {
      isTTY: mode.terminal,
      write: (text) => {
        stderr += text;
      },
    },
    ...(prompt === undefined ? {} : { prompt }),
  };
  const code = await runCli(args, io);
  return { code, stdout, stderr: stderr.replaceAll(ERASE, "") };
}

/** The times taken differ from run to run. */
function steady(text: string): string {
  return text.replace(/\d+\.\d s/g, "0.0 s");
}

function answering(answer: string): CliPrompt {
  return {
    interactive: true,
    ask: () => Promise.resolve(answer),
    close: () => undefined,
  };
}

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("the short text on a terminal", () => {
  let repo: TestRepo;
  beforeAll(async () => {
    repo = await repoForFix();
    await repo.git(["config", "user.name", "Ada Writer"]);
    savePendingList(repo, PENDING);
    // Both runs below then find the same history and one dismissal more.
    expect((await run(repo.dir, ["index"], { terminal: false })).code).toBe(0);
    // A checked page gives `tulis stats` a table.
    const check = ["check", FIX_PAGE];
    expect((await run(repo.dir, check, { terminal: false })).code).toBe(0);
  }, 60_000);
  afterAll(() => {
    repo.cleanup();
  });

  it.each<[string, readonly string[], readonly string[]]>([
    ["index", ["index"], [`${BOLD}Indexed `, `${DIM}Commit`, `${DIM}Edits`]],
    [
      "fix",
      ["fix", FIX_PAGE],
      [
        `${BOLD}${FIX_PAGE}`,
        `${DIM}Line 5`,
        `${RED}- Then login again.`,
        `${GREEN}+ Then log in again.`,
        `${CYAN}tulis fix ${FIX_PAGE} --write`,
        `${DIM}  (1 flag needs a person)`,
      ],
    ],
    [
      "variants",
      ["variants"],
      [
        `${BOLD}1 suggested word pair`,
        `${DIM}Words`,
        `${DIM}---`,
        `${DIM}-${ESC}`,
        `${DIM}+ 1 weaker pair not shown`,
        `${CYAN}tulis variants review`,
      ],
    ],
    [
      "stats",
      ["stats"],
      [`${DIM}Used`, `${DIM}Check`, `${DIM}---`, `${DIM}Counts only`],
    ],
  ])(
    "paints tulis %s, and reads the same without colour",
    T,
    async (name, args, painted) => {
      // The variants list is rewritten by `tulis index`.
      savePendingList(repo, PENDING);
      const shown = await run(repo.dir, args, { terminal: true });
      savePendingList(repo, PENDING);
      const piped = await run(repo.dir, args, { terminal: false });
      savePendingList(repo, PENDING);
      const plain = await run(repo.dir, args, {
        terminal: true,
        noColour: true,
      });
      expect(shown.code).toBe(0);
      for (const part of painted) expect(shown.stdout, name).toContain(part);
      expect(piped.stdout).not.toContain(ESC);
      expect(plain.stdout).not.toContain(ESC);
      expect(steady(stripVTControlCharacters(shown.stdout))).toBe(
        steady(piped.stdout),
      );
      expect(steady(plain.stdout)).toBe(steady(piped.stdout));
    },
  );

  it("paints a dismissal", T, async () => {
    const shown = await run(repo.dir, ["dismiss", "term.sign-in"], {
      terminal: true,
    });
    expect(shown.stdout).toContain(`Dismissed ${BOLD}Wording: Sign in`);
    expect(shown.stdout).toContain(`${DIM}(term.sign-in)`);
    expect(shown.stdout).toContain(`${DIM}Team total`);
    expect(stripVTControlCharacters(shown.stdout)).toContain(
      "  Saved in    .tulis/decisions/ada-writer.yaml. Commit it to share.\n",
    );
    const plain = await run(repo.dir, ["dismiss", "term.sign-in"], {
      terminal: true,
      noColour: true,
    });
    expect(plain.stdout).not.toContain(ESC);
  });

  it("paints a review answer, but never the question", T, async () => {
    savePendingList(repo, PENDING);
    const questions: string[] = [];
    const shown = await run(
      repo.dir,
      ["variants", "review"],
      { terminal: true },
      {
        interactive: true,
        ask: (question) => {
          questions.push(question);
          return Promise.resolve("q");
        },
        close: () => undefined,
      },
    );
    expect(questions).toEqual([
      "One word group? (y, n, Enter = later, q = stop) ",
    ]);
    expect(shown.stdout).toContain(`1 of 1  ${BOLD}click, select`);
    expect(shown.stdout).toContain(`${DIM}"Click it.", "Select it."`);
    expect(stripVTControlCharacters(shown.stdout)).toBe(
      [
        "1 of 1  click, select",
        '  2 sentences, 3 pages: "Click it.", "Select it."',
        "",
        "0 added, 0 rejected, 1 left.",
        "",
      ].join("\n"),
    );
    const stopped = await run(
      repo.dir,
      ["variants", "review"],
      { terminal: false },
      answering("q"),
    );
    expect(stopped.stdout).not.toContain(ESC);
  });
});

describe("warnings after tulis index", () => {
  it("come after the summary, set off by a blank line", T, async () => {
    const repo = await createTestRepo();
    try {
      await repo.commit({
        message: "docs",
        files: {
          ".tulis/config.yaml": "version: 1\nmaxFileSize: 1024\n",
          "docs/a.md": "# A\n\nHello there.\n",
          "docs/big.md": `# Big\n\n${"word ".repeat(400)}\n`,
        },
        date: COMMIT_DATE,
      });
      const result = await run(repo.dir, ["index"], { terminal: false });
      expect(result.stdout).toContain("  Left out  1 too large\n");
      expect(result.stderr).toBe(
        "\nSkipped docs/big.md: 2 KB, over the 1 KB limit (maxFileSize in .tulis/config.yaml)\n",
      );
    } finally {
      repo.cleanup();
    }
  });
});

describe("the docs tulis index left out", () => {
  it("add up with the docs it read to the docs in the title", T, async () => {
    const broken = "# Broken\n\n<Unclosed\n";
    const repo = await createTestRepo();
    try {
      await repo.commit({
        message: "docs",
        files: {
          ".tulis/config.yaml": "version: 1\nmaxFileSize: 1024\n",
          "docs/a.md": "# A\n\nHello there.\n",
          "docs/a-copy.md": "# A\n\nHello there.\n",
          "docs/b.md": "# B\n\nHello again.\n",
          "docs/big.md": `# Big\n\n${"word ".repeat(400)}\n`,
          "docs/broken.mdx": broken,
          "docs/broken-copy.mdx": broken,
          "docs/french.md": "---\nlang: fr\n---\n\nBonjour.\n",
        },
        date: COMMIT_DATE,
      });
      const first = await run(repo.dir, ["index"], { terminal: false });
      expect(first.stdout).toMatch(/^Indexed 7 docs on /);
      const counts = [
        "  Read      2 docs",
        "  Left out  1 too large, 1 copy of another doc, 1 not English, 2 skipped",
      ].join("\n");
      expect(first.stdout).toContain(`${counts}\n`);
      // The second run takes its docs from the cache.
      const second = await run(repo.dir, ["index"], { terminal: false });
      expect(second.stdout).toContain(`${counts}\n`);
    } finally {
      repo.cleanup();
    }
  });
});

describe("repo text in the short output", () => {
  const PAGE = `docs/##[group]a${BIDI}b.md`;
  const BRANCH = `##warning-a${BIDI}b`;
  let repo: TestRepo;
  let parent: string;

  beforeAll(async () => {
    repo = await repoForFix();
    await repo.commit({
      message: "awkward page",
      files: { [PAGE]: checkPageText("login", []) },
      date: new Date("2026-01-03T12:00:00Z"),
    });
    await repo.git(["branch", BRANCH, "main"]);
    repo.writeFile(".tulis/config.yaml", `prodBranch: "${BRANCH}"\n`);
    parent = mkdtempSync(join(tmpdir(), "tulis-awkward-"));
  }, 60_000);
  afterAll(() => {
    repo.cleanup();
    rmSync(parent, { recursive: true, force: true });
  });

  function expectSafe(result: Result, actions: boolean): void {
    expect(result.code).toBe(0);
    const text = stripVTControlCharacters(result.stdout + result.stderr);
    expect(result.stdout + result.stderr).not.toContain(BIDI);
    expect(text).not.toContain(ESC);
    if (actions) {
      expect(text).not.toContain("##[");
    }
  }

  it.each([false, true])(
    "keeps a branch name and a page name safe, in Actions: %s",
    T,
    async (actions) => {
      const mode = { terminal: true, actions };
      expectSafe(await run(repo.dir, ["index"], mode), actions);
      const fix = await run(repo.dir, ["fix", PAGE], mode);
      expectSafe(fix, actions);
      // The page name is there, broken up in Actions only.
      expect(stripVTControlCharacters(fix.stdout)).toContain(
        actions ? "docs/## [group]a?b.md" : "docs/##[group]a?b.md",
      );
    },
  );

  it.each([false, true])(
    "keeps a page name safe once its fixes are saved, in Actions: %s",
    T,
    async (actions) => {
      const mode = { terminal: true, actions };
      const shown = actions ? "docs/## [group]a?b.md" : "docs/##[group]a?b.md";
      const saved = await run(repo.dir, ["fix", PAGE, "--write"], mode);
      expectSafe(saved, actions);
      const text = stripVTControlCharacters(saved.stdout);
      expect(text).toContain(`${shown}\n1 fix saved.`);
      const nothing = await run(repo.dir, ["fix", PAGE], mode);
      expectSafe(nothing, actions);
      expect(stripVTControlCharacters(nothing.stdout)).toContain(
        `${shown}\nNothing to fix.`,
      );
      repo.writeFile(PAGE, checkPageText("login", []));
    },
  );

  it.each([false, true])(
    "keeps the words of a suggested pair safe, in Actions: %s",
    T,
    async (actions) => {
      const mode = { terminal: true, actions };
      const pair = (id: string, first: string, second: string) => ({
        id,
        words: [first, second],
        templates: {
          templatePairs: 1,
          docs: 1,
          examples: [{ first: "##[error]One.", second: "Two." }],
        },
        history: null,
      });
      const groups = [
        pair("pair-a", "##[error]a", "b"),
        pair("pair-c", "##[error]c", "d"),
      ];
      savePendingList(repo, JSON.stringify({ groups, overLimit: 0 }));
      const word = actions ? "## [error]" : "##[error]";
      const results = [
        await run(repo.dir, ["variants"], mode),
        await run(repo.dir, ["variants", "review"], mode, answering("q")),
        await run(repo.dir, ["variants", "accept", "pair-a"], mode),
        await run(repo.dir, ["variants", "reject", "pair-c"], mode),
      ];
      for (const result of results) {
        expectSafe(result, actions);
        expect(stripVTControlCharacters(result.stdout)).toContain(word);
      }
      rmSync(join(repo.dir, ".tulis", "variants.yaml"));
    },
  );

  it.skipIf(process.platform === "win32").each([false, true])(
    "keeps a repo folder name safe, in Actions: %s",
    T,
    async (actions) => {
      const name = `x${ESC}[31m##[error]y${actions ? "1" : "2"}`;
      await repo.git(["clone", "--quiet", "--", repo.dir, join(parent, name)]);
      await repo.git([
        "-C",
        join(parent, name),
        "branch",
        "main",
        "origin/main",
      ]);
      const found = await run(parent, ["discover", name], {
        terminal: true,
        actions,
      });
      expectSafe(found, actions);
      expect(stripVTControlCharacters(found.stdout)).toContain(
        actions ? "x?[31m## [error]y" : "x?[31m##[error]y",
      );
    },
  );
});

describe("parts with a colour of their own", () => {
  const tag =
    (name: string) =>
    (text: string): string =>
      `<${name}>${text}</${name}>`;
  const style: Style = {
    bold: tag("b"),
    dim: tag("d"),
    accent: tag("a"),
    added: tag("+"),
    removed: tag("-"),
  };

  it("paints the command that reads a shallow clone's edits", () => {
    const value = historySkippedValue("shallow-clone", style);
    expect(value.paint?.(value.text)).toBe(
      "not read, this is a shallow clone. To include them: <a>git fetch --unshallow</a>",
    );
  });

  it("paints the title and labels of tulis discover", () => {
    const lines = discoverSummaryLines(
      {
        groups: 1,
        repos: [{ name: "docs", docs: 2, skipped: 0 }],
        path: "r.yaml",
        kept: 0,
        notFound: 0,
        undecided: false,
      },
      style,
    );
    expect(lines[0]).toBe(
      "<b>1 word group spelled more than one way, in 1 repo</b>",
    );
    expect(lines[2]).toContain("<d>Read</d>");
    expect(lines[3]).toContain("<d>Saved in</d>  r.yaml");
  });
});
