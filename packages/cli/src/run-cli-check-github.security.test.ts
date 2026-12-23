import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, type Captured } from "./test-support.js";

const T = { timeout: 30_000 };
const onWindows = process.platform === "win32";

/** A folder name that is also the doc type, so it reaches the note messages. */
const TYPE = "##[warning]100%";
const PAGE = `docs/${TYPE}/##[group]a,b%.md`;
const OTHER = `docs/${TYPE}/other.md`;
/** Names Windows can't hold: each starts a line with two colons. */
const COLON_DOC = "::error::/guide.md";
const COLON_PAGE = "::add-mask::,x.md";

interface Command {
  readonly name: string;
  readonly properties: Readonly<Record<string, string>>;
}

function unescapeProperty(text: string): string {
  return text
    .replaceAll("%0D", "\r")
    .replaceAll("%0A", "\n")
    .replaceAll("%3A", ":")
    .replaceAll("%2C", ",")
    .replaceAll("%25", "%");
}

/**
 * The commands GitHub's runner would find in a step's output: `::name ...::`
 * at the start of a line after white space, else `##[name]` anywhere in it.
 * Stricter than the runner, which only acts on the names it knows.
 */
function commandsIn(output: string): Command[] {
  const found: Command[] = [];
  for (const line of output.split(/\r\n|\r|\n/)) {
    const start = line.replace(/^[\s\u0085]+/, "");
    const end = start.indexOf("::", 2);
    if (start.startsWith("::") && end >= 0) {
      const head = start.slice(2, end);
      const space = head.indexOf(" ");
      const properties: Record<string, string> = {};
      const listed = space < 0 ? [] : head.slice(space + 1).split(",");
      for (const entry of listed) {
        const at = entry.indexOf("=");
        properties[entry.slice(0, at)] = unescapeProperty(entry.slice(at + 1));
      }
      const name = space < 0 ? head : head.slice(0, space);
      found.push({ name, properties });
    } else if (line.includes("##[")) {
      found.push({ name: `old form in: ${line}`, properties: {} });
    }
  }
  return found;
}

let repo: TestRepo;

function doc(signIn: string, extra: readonly string[] = []): string {
  return [
    "# Set up ##[error]heading",
    "",
    "## Next steps",
    "",
    `You ${signIn} to ##[add-mask]the portal.`,
    "",
    ...extra,
  ].join("\n");
}

beforeAll(async () => {
  repo = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml":
      'version: 1\ngroups:\n  - id: sign-in\n    kind: synonym\n    variants: ["log in", "login"]\n',
    // The folder under docs/ is then the doc type's name.
    ".tulis/config.yaml":
      'version: 1\n"##[error]key": 1\ninclude: ["docs/**/*.md", "**/*.md"]\n',
  };
  for (let i = 1; i <= 8; i++) {
    files[`docs/${TYPE}/guide-${String(i)}.md`] = doc("log in");
    if (!onWindows) {
      files[COLON_DOC.replace("guide", `guide-${String(i)}`)] = doc("log in");
    }
  }
  await repo.commit({ message: "prod docs", files });
  await repo.createBranch("work");
  await repo.checkout("work");
  const ignore = ["<!-- tulis-ignore-end -->", ""];
  repo.writeFile(PAGE, doc("login", ignore));
  repo.writeFile(OTHER, doc("log in"));
  repo.writeFile("##[debug]notes.txt", "x\n");
  if (!onWindows) {
    repo.writeFile(COLON_PAGE, doc("login", ignore));
  }
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

async function tulis(
  args: readonly string[],
  actions = "true",
): Promise<{ code: number; run: Captured }> {
  const run = capture(repo.dir, {
    env: { ...process.env, GITHUB_ACTIONS: actions },
  });
  const code = await runCli(args, run.io);
  // Commands are broken one write at a time, so each must end its line.
  for (const text of run.stderrWrites()) {
    expect(text.endsWith("\n")).toBe(true);
  }
  return { code, run };
}

/** Everything both streams would make GitHub do. */
function commandsOf(run: Captured): Command[] {
  return [...commandsIn(run.stdout()), ...commandsIn(run.stderr())];
}

const PAGES = onWindows
  ? [PAGE, OTHER, "##[debug]notes.txt"]
  : [PAGE, OTHER, "##[debug]notes.txt", "--", COLON_PAGE];

function checkArgs(format: string): string[] {
  return ["check", "--format", format, "--scope", "file", ...PAGES];
}

describe("text from the repo in GitHub Actions logs", () => {
  it("can't run a command from text output or its warnings", T, async () => {
    const plain = await tulis(checkArgs("text"), "");
    // The control: without the protection the crafted text is there to read.
    expect(commandsOf(plain.run).length).toBeGreaterThan(0);
    expect(commandsIn(plain.run.stdout()).length).toBeGreaterThan(0);
    expect(commandsIn(plain.run.stderr()).length).toBeGreaterThan(0);

    const safe = await tulis(checkArgs("text"));
    expect(safe.code).toBe(0);
    expect(commandsOf(safe.run)).toEqual([]);
    expect(safe.run.stdout()).toContain("## [add-mask]the portal");
    if (!onWindows) {
      expect(safe.run.stdout()).toMatch(/^ +: :error::\/guide-\d\.md:5 {2}"/m);
      expect(safe.run.stderr()).toMatch(/^: :add-mask::,x\.md: Line 7:/m);
    }
  });

  it("can't run a command from JSON, which keeps its value", T, async () => {
    const plain = await tulis(checkArgs("json"), "");
    expect(commandsIn(plain.run.stdout()).length).toBeGreaterThan(0);

    const safe = await tulis(checkArgs("json"));
    expect(commandsOf(safe.run)).toEqual([]);
    expect(safe.run.stdout()).not.toContain("##[");
    const timeless = (json: string): unknown =>
      JSON.parse(json.replace(/"elapsedMs": \d+/, '"elapsedMs": 0'));
    expect(timeless(safe.run.stdout())).toEqual(timeless(plain.run.stdout()));
  });

  it("runs only Tulis's own notes in github format", T, async () => {
    const { run, code } = await tulis(checkArgs("github"));
    expect(code).toBe(0);
    const note = (name: string, file: string): Command => ({
      name,
      properties: {
        file,
        line: "5",
        col: "5",
        endLine: "5",
        endColumn: "10",
        title: "Tulis: Wording: Sign in (term.sign-in)",
      },
    });
    expect(commandsOf(run)).toEqual(
      onWindows
        ? [note("notice", PAGE)]
        : [note("warning", COLON_PAGE), note("notice", PAGE)],
    );
    expect(run.stdout()).toContain('"## [warning]100%25" docs)');
    expect(run.stderr()).toContain("## [error]key");
    expect(run.stderr()).toContain("## [debug]notes.txt");
    if (!onWindows) {
      expect(run.stdout()).toContain("file=%3A%3Aadd-mask%3A%3A%2Cx.md,");
    }
    // Outside Actions the note shows the text as it is.
    const plain = await tulis(checkArgs("github"), "");
    expect(plain.run.stdout()).toContain('"##[warning]100%25" docs)');
  });

  it(
    "can't run a command from the path of a page fix can't check",
    T,
    async () => {
      const args = ["fix", "##[debug]notes.txt"];
      const plain = await tulis(args, "");
      expect(commandsIn(plain.run.stdout()).length).toBeGreaterThan(0);
      const safe = await tulis(args);
      expect(commandsOf(safe.run)).toEqual([]);
      expect(safe.run.stdout()).toBe(
        "## [debug]notes.txt\nNot checked: not a Markdown page.\n",
      );
    },
  );

  it("can't run a command from an error outside any command", async () => {
    const run = capture(repo.dir, { env: { GITHUB_ACTIONS: "true" } });
    const stdout = {
      write: () => {
        throw new Error("##[error]broken stream");
      },
    };
    expect(await runCli(["--help"], { ...run.io, stdout })).toBe(2);
    expect(run.stderr()).toContain("## [error]broken stream");
    expect(commandsIn(run.stderr())).toEqual([]);
  });

  it.each([
    [["check", "##[error]gone.md"]],
    [["check", PAGE, "--base", "##[error]x"]],
    [["check", PAGE, "--base", "##[error]missing"]],
    [["check", PAGE, "--format", "##[error]x"]],
    [["check", PAGE, "--##[error]x"]],
    [["##[add-mask]command"]],
    [["fix", "##[error]gone.md"]],
    [["dismiss", "##[error]check"]],
  ])("can't run a command from a typed argument: %j", T, async (args) => {
    const plain = await tulis(args, "");
    expect(plain.code).toBe(2);
    expect(commandsOf(plain.run).length).toBeGreaterThan(0);
    const safe = await tulis(args);
    expect(safe.code).toBe(2);
    expect(commandsOf(safe.run)).toEqual([]);
    expect(safe.run.stderr()).toContain("## [");
  });

  it.skipIf(onWindows)(
    "can't run a command from a typed name that starts an error line",
    T,
    async () => {
      const args = ["check", "::error::x/../../outside.md"];
      // Removed with the rest of the test repo, whose folder holds it.
      writeFileSync(join(repo.dir, "..", "outside.md"), "x\n");
      const folder = "::error::folder.md";
      repo.writeFile(`${folder}/a.md`, "x\n");
      for (const typed of [args, ["check", "--", folder]]) {
        const plain = await tulis(typed, "");
        expect(commandsOf(plain.run).length).toBeGreaterThan(0);
        const safe = await tulis(typed);
        expect(safe.code).toBe(2);
        expect(commandsOf(safe.run)).toEqual([]);
        expect(safe.run.stderr()).toMatch(/^: :error::/);
      }
    },
  );
});
