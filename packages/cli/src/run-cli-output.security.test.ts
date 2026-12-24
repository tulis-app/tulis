/**
 * Every command, in every format, over one repo that holds hostile text in
 * every place a repo can hold it. Nothing it prints may carry a terminal code
 * or a text-direction character, and in GitHub Actions nothing may be read as
 * a command.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CliPrompt } from "./cli-io.js";
import { commandsIn, type Command } from "./github-rule-test-support.js";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE, savePendingList } from "./test-support.js";

const T = { timeout: 30_000 };
const onWindows = process.platform === "win32";

const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);
const CSI = String.fromCodePoint(0x9b);
const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);
const CODES = `${ESC}[31m${BEL}${CSI}${RLO}${LRI}`;
const OLD = "##[error]x";
const NEW = "::error::y";

// Windows can't hold colons, control characters or line breaks in a name.
const FOLDER = onWindows
  ? OLD
  : `${OLD}${ESC}[31m${RLO} \r${NEW}\n${NEW} \n${OLD}`;
const PROD_FOLDER = `docs/${FOLDER}`;
// Tulis refuses to check a page with control characters in its name, so the
// pages to check carry only the printable hostile text.
const PRINTABLE = onWindows ? OLD : `${NEW} ${OLD}`;
const NEW_PAGE = `docs/${PRINTABLE}/new.md`;
const COLON_PAGE = `${NEW}.md`;
const PAGES = onWindows ? [NEW_PAGE] : [NEW_PAGE, "--", COLON_PAGE];
// git allows these in a branch name, not spaces, colons or brackets.
const PROD_BRANCH = `p${RLO}##;x$(y)`;
const WORK_BRANCH = `w${LRI}##(z)`;
const WRITER = `Ada ${OLD}${ESC}[31m${RLO} ${NEW}`;

/** A YAML double-quoted string, with the codes written as YAML escapes. */
function quoted(text: string): string {
  return JSON.stringify(text);
}

function page(signIn: string, extra: readonly string[] = []): string {
  return [
    "---",
    `title: ${quoted(`${OLD}${CODES} title`)}`,
    `content_type: ${quoted(`${OLD}${ESC}`)}`,
    "---",
    "",
    `# Set up ${OLD}${CODES} heading`,
    "",
    `## ${NEW} next steps`,
    "",
    `${NEW} a line that starts like a command.`,
    "",
    `You ${signIn} to ##[add-mask]the portal${CODES} with the filename.`,
    "",
    `- ${NEW} item ${RLO}`,
    `- Click **${OLD}Save${ESC}**.`,
    "",
    `\`\`\`${OLD}${ESC}`,
    `${NEW} in code${CODES}`,
    "```",
    "",
    ...extra,
  ].join("\n");
}

const CONFIG = [
  "version: 1",
  `${quoted(`${OLD}key${ESC}${RLO}`)}: 1`,
  'include: ["docs/**/*.md", "**/*.md"]',
  `prodBranch: ${quoted(PROD_BRANCH)}`,
  "",
].join("\n");

const VARIANTS = [
  "version: 1",
  "groups:",
  "  - id: sign-in",
  "    kind: synonym",
  '    variants: ["log in", "login"]',
  "  - id: chosen",
  "    kind: synonym",
  `    variants: [${quoted(`${OLD}keys`)}, ${quoted(`${NEW} keys`)}]`,
  `    preferred: ${quoted(`${NEW} keys`)}`,
  "",
].join("\n");

/** A writer's file that Tulis warns about, with a name Tulis did not make. */
const OTHER_DECISIONS = onWindows ? `${OLD}.yaml` : `${OLD}${ESC}${RLO}.yaml`;
const BAD_DECISIONS = [
  "version: 1",
  `${quoted(`${OLD}k${ESC}`)}: 2`,
  "dismissals:",
  `  - check: ${quoted(`${OLD}${ESC}`)}`,
  "    count: 1",
  "",
].join("\n");

// A saved word with control characters is not shown at all.
const PAIR_WORDS = [`${NEW} word`, `${OLD}word`].sort();

function pendingList(commit: string): string {
  const [from = "", to = ""] = PAIR_WORDS;
  return JSON.stringify({
    groups: [
      {
        id: "hostile-pair",
        words: PAIR_WORDS,
        templates: {
          templatePairs: 1,
          docs: 2,
          examples: [{ first: `${NEW}${CODES}`, second: `${OLD}${CODES}` }],
        },
        history: {
          directions: [
            { from, to, swaps: 2, commits: 2, newestTime: 1_700_000_000 },
          ],
          commits: 2,
          examples: [{ commit, path: `${PROD_FOLDER}/guide-1.md`, line: 6 }],
        },
      },
    ],
    overLimit: 0,
  });
}

let repo: TestRepo;
let tip: string;

function write(path: string, content: string): void {
  mkdirSync(dirname(join(repo.dir, path)), { recursive: true });
  writeFileSync(join(repo.dir, path), content);
}

/** Puts back every file a command may have changed. */
function reset(teamFiles: Readonly<Record<string, string>> = {}): void {
  rmSync(join(repo.dir, ".tulis"), { recursive: true, force: true });
  rmSync(join(repo.dir, "discovery-review.yaml"), { force: true });
  const files: Record<string, string> = {
    ".tulis/config.yaml": CONFIG,
    ".tulis/variants.yaml": VARIANTS,
    [`.tulis/decisions/${OTHER_DECISIONS}`]: BAD_DECISIONS,
    ...teamFiles,
  };
  for (const [path, content] of Object.entries(files)) {
    write(path, content);
  }
  write(
    NEW_PAGE,
    page("login", ["## A New Heading", "", "You login now.", ""]),
  );
  if (!onWindows) write(COLON_PAGE, page("login"));
  savePendingList(repo, pendingList(tip));
}

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.git(["config", "user.name", WRITER]);
  const files: Record<string, string> = {
    ".tulis/config.yaml": CONFIG,
    ".tulis/variants.yaml": VARIANTS,
  };
  for (let i = 1; i <= 8; i++) {
    files[`${PROD_FOLDER}/guide-${String(i)}.md`] = page("log in");
    files[`docs/${PRINTABLE}/guide-${String(i)}.md`] = page("log in");
    files[`docs/plain/guide-${String(i)}.md`] = page("log in", [
      "Name the file name here.",
      "",
    ]);
  }
  await repo.commit({
    message: `docs ${OLD}${CODES}\n\n${NEW}`,
    files,
    date: COMMIT_DATE,
  });
  tip = await repo.commit({
    message: `Revert "docs ${OLD}${ESC}"\n\n${NEW}`,
    files: { [`${PROD_FOLDER}/guide-1.md`]: page("log in", ["More.", ""]) },
    date: COMMIT_DATE,
  });
  await repo.createBranch(PROD_BRANCH);
  await repo.createBranch(WORK_BRANCH);
  await repo.checkout(WORK_BRANCH);
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

/** Every character that can steer a terminal or reorder text, but not "\n". */
function isUnsafe(code: number): boolean {
  return (
    (code <= 0x1f && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** The lines that hold an unsafe character, written so they can be read. */
function unsafeLines(output: string): string[] {
  return output
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) =>
      Array.from(line).some((char) => isUnsafe(char.charCodeAt(0))),
    )
    .map((line) => JSON.stringify(line));
}

const OWN_PROPERTIES = new Set([
  "file",
  "line",
  "col",
  "endLine",
  "endColumn",
  "title",
]);

/** A note `check --format github` means to print. */
function isOurNote({ name, properties }: Command): boolean {
  return (
    ["notice", "warning", "error"].includes(name) &&
    Object.keys(properties).every((key) => OWN_PROPERTIES.has(key)) &&
    (properties["title"]?.startsWith("Tulis: ") ?? false)
  );
}

type Format = "text" | "markdown" | "github" | "json";

interface Case {
  readonly args: readonly string[];
  readonly format?: Format;
  readonly exit?: number;
  /** Team files that replace or add to the usual ones. */
  readonly files?: Readonly<Record<string, string>>;
  /** Answers for a command that asks questions. */
  readonly answers?: readonly string[];
  /** Runs without any team files. */
  readonly bare?: boolean;
}

async function run(of: Case, actions: "true" | "") {
  reset(of.files);
  if (of.bare === true) {
    rmSync(join(repo.dir, ".tulis"), { recursive: true, force: true });
  }
  const captured = capture(repo.dir, {
    env: { ...process.env, GITHUB_ACTIONS: actions, NO_COLOR: "1" },
  });
  const questions: string[] = [];
  const answers = [...(of.answers ?? [])];
  const prompt: CliPrompt = {
    interactive: true,
    ask(question) {
      questions.push(question);
      return Promise.resolve(answers.shift());
    },
    close() {
      // Nothing is held open.
    },
  };
  const format = of.format === undefined ? [] : ["--format", of.format];
  const [command = "", ...rest] = of.args;
  const code = await runCli([command, ...format, ...rest], {
    ...captured.io,
    prompt,
  });
  return {
    code,
    stdout: captured.stdout(),
    stderr: captured.stderr(),
    asked: questions.join("\n"),
  };
}

const CHECK = ["check", "--scope", "file", ...PAGES];
const FIX = ["fix", "--scope", "file", NEW_PAGE];

const BROKEN_YAML = `version: 1\n${quoted(`${NEW}${ESC}`)}: ["${OLD}\n`;
const WRONG_VALUES = [
  "version: 1",
  `prodBranch: ${quoted(`${OLD}${ESC}[`)}`,
  `include: ${quoted(`${NEW}${RLO}`)}`,
  `maxFileSize: ${quoted(`${OLD}${CSI}`)}`,
  "",
].join("\n");
const MISSING_BRANCH = `version: 1\nprodBranch: ${quoted(`gone${RLO}##;$(x)`)}\n`;
const BAD_VARIANTS = [
  "version: 1",
  "groups:",
  `  - id: ${quoted(`${OLD}${ESC}`)}`,
  `    ${quoted(`${NEW}${RLO}`)}: 1`,
  "",
].join("\n");

/** The writer's own decisions file, as `dismiss` names it, with errors in it. */
function ownBadDecisions(): Record<string, string> {
  return { [`.tulis/decisions/${writerFile}`]: BAD_DECISIONS };
}
let writerFile = "";

const CASES: readonly (readonly [string, Case])[] = [
  ["index", { args: ["index"] }],
  ["index json", { args: ["index"], format: "json" }],
  ["report", { args: ["report"] }],
  ["report markdown", { args: ["report"], format: "markdown" }],
  ["report json", { args: ["report"], format: "json" }],
  ["check", { args: CHECK }],
  ["check github", { args: CHECK, format: "github" }],
  ["check json", { args: CHECK, format: "json" }],
  [
    // On Windows the name is plain text, so the page is checked as usual.
    "check, a name with codes in it",
    { args: ["check", `${PROD_FOLDER}/guide-1.md`], exit: onWindows ? 0 : 2 },
  ],
  [
    "check, a path that is missing",
    { args: ["check", `${FOLDER}${CODES}.md`], exit: 2 },
  ],
  ["fix", { args: FIX }],
  ["fix json", { args: FIX, format: "json" }],
  ["fix --write", { args: [...FIX, "--write"] }],
  ["dismiss", { args: ["dismiss", "term.sign-in"] }],
  ["dismiss json", { args: ["dismiss", "term.sign-in"], format: "json" }],
  ["dismiss a chosen term", { args: ["dismiss", "term.chosen"], exit: 2 }],
  [
    "dismiss an unknown name",
    { args: ["dismiss", `${OLD}${CODES}\n${NEW}`], exit: 2 },
  ],
  ["discover", { args: ["discover", "docs"] }],
  ["discover json", { args: ["discover", "docs"], format: "json" }],
  ["variants", { args: ["variants"] }],
  ["variants json", { args: ["variants"], format: "json" }],
  [
    "variants review",
    { args: ["variants", "review"], answers: ["?", "s", "q"] },
  ],
  ["variants accept", { args: ["variants", "accept", "hostile-pair"] }],
  [
    "variants accept json",
    { args: ["variants", "accept", "hostile-pair"], format: "json" },
  ],
  [
    "variants reject json",
    { args: ["variants", "reject", "hostile-pair"], format: "json" },
  ],
  ["variants reject", { args: ["variants", "reject", "hostile-pair"] }],
  [
    "variants reject an unknown ID",
    { args: ["variants", "reject", `${OLD}${CODES}\n${NEW}`], exit: 2 },
  ],
  ["stats", { args: ["stats"] }],
  ["stats json", { args: ["stats"], format: "json" }],
  ["init", { args: ["init"], bare: true }],
  ["init json", { args: ["init"], format: "json", bare: true }],
  ["clean", { args: ["clean"] }],
  ["clean json", { args: ["clean", "--all"], format: "json" }],
];

/** What a script could pass on from a pull request, such as a branch name. */
const TYPED = `${OLD}${CODES}\n${NEW}`;

// Each is refused with a message that repeats what was typed.
const TYPED_CASES: readonly (readonly [string, Case])[] = [
  ["check --base", { args: ["check", "--base", TYPED, NEW_PAGE] }],
  [
    "check --base json",
    { args: ["check", "--base", TYPED, NEW_PAGE], format: "json" },
  ],
  ["check --scope", { args: ["check", "--scope", TYPED, NEW_PAGE] }],
  ["check --fail-on", { args: ["check", "--fail-on", TYPED, NEW_PAGE] }],
  [
    "discover --out",
    { args: ["discover", "docs", "--out", `${TYPED}/x.yaml`] },
  ],
  ["discover, a folder that is missing", { args: ["discover", TYPED] }],
  ["an unknown command", { args: [TYPED] }],
  ["an unknown option", { args: ["index", `--${TYPED}`] }],
];

const BAD_REVIEW = `${quoted(`${NEW}${ESC}`)}: ["${OLD}${CSI}\n`;

const BROKEN: readonly (readonly [string, Record<string, string>])[] = [
  ["a config that is not YAML", { ".tulis/config.yaml": BROKEN_YAML }],
  ["wrong values in the config", { ".tulis/config.yaml": WRONG_VALUES }],
  ["a missing prod branch", { ".tulis/config.yaml": MISSING_BRANCH }],
  ["a broken variants file", { ".tulis/variants.yaml": BAD_VARIANTS }],
];

async function expectSafe(of: Case): Promise<void> {
  for (const actions of ["", "true"] as const) {
    const result = await run(of, actions);
    const where = actions === "" ? "outside Actions" : "in Actions";
    expect(result.code, `${where}: ${result.stderr}`).toBe(of.exit ?? 0);
    if (of.format === "json") {
      const parsed: unknown = JSON.parse(result.stdout);
      expect(Object.prototype.toString.call(parsed)).toBe("[object Object]");
    } else {
      expect(unsafeLines(result.stdout), `${where}, stdout`).toEqual([]);
    }
    expect(unsafeLines(result.stderr), `${where}, stderr`).toEqual([]);
    expect(unsafeLines(result.asked), `${where}, questions`).toEqual([]);
    if (actions === "true") {
      const found = commandsIn(result.stdout);
      expect(
        of.format === "github" ? found.filter((c) => !isOurNote(c)) : found,
        `${where}, stdout`,
      ).toEqual([]);
      expect(commandsIn(result.stderr), `${where}, stderr`).toEqual([]);
      expect(commandsIn(result.asked), `${where}, questions`).toEqual([]);
    }
  }
}

describe("hostile text from the repo, through every command", () => {
  it.each(CASES)("stays text in %s", T, async (_name, of) => {
    await expectSafe(of);
  });

  it.each(TYPED_CASES)("stays text when typed in %s", T, async (_name, of) => {
    await expectSafe({ ...of, exit: 2 });
  });

  it("stays text when a save is refused", T, async () => {
    const saved = await run(
      { args: ["dismiss", "term.sign-in"], format: "json" },
      "",
    );
    const parsed: unknown = JSON.parse(saved.stdout);
    writerFile =
      typeof parsed === "object" && parsed !== null && "file" in parsed
        ? String(parsed.file).replace(/^.*\//, "")
        : "";
    expect(writerFile).toMatch(/\.yaml$/);
    await expectSafe({
      args: ["dismiss", "term.sign-in"],
      files: ownBadDecisions(),
      exit: 2,
    });
  });

  it("stays text with a review file that is not YAML", T, async () => {
    await expectSafe({
      args: ["discover", "docs"],
      files: { "discovery-review.yaml": BAD_REVIEW },
      exit: 2,
    });
  });

  it.each([`gone${RLO}##;$(x)`, "gone;$(x)"])(
    "gives no command that holds the missing prod branch %j",
    T,
    async (branch) => {
      const config = `version: 1\nprodBranch: ${quoted(branch)}\n`;
      const result = await run(
        {
          args: ["check", NEW_PAGE],
          files: { ".tulis/config.yaml": config },
          exit: 2,
        },
        "",
      );
      expect(result.stderr).toContain(
        "Run git fetch origin <branch>, or set prodBranch",
      );
    },
  );

  it.each(BROKEN)("stays text with %s", T, async (_name, files) => {
    for (const args of [["check", NEW_PAGE], ["report"], ["index"]]) {
      await expectSafe({ args, files, exit: 2 });
    }
  });
});
