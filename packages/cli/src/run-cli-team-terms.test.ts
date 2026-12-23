import { buildIndex } from "@tulis/pena";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openRepo } from "./repo-context.js";
import { runCli } from "./run-cli.js";
import { firstPage, capture, type Captured } from "./test-support.js";

/** Indexing a new repo takes longer than the default limit on a busy machine. */
const SLOW = { timeout: 30_000 };
const OLD_PAGE = "docs/guides/old-word.md";
const NEW_PAGE = "docs/guides/new-word.md";
const MENU_PAGE = "docs/guides/menu.md";
const TIME_PAGE = "docs/guides/time.md";

const OLD_TEXT =
  "# Set up\n\nWorkspaces hold your files.\n\nThen pick a workspace.\n";
const NEW_TEXT = "# Set up\n\nProjects hold your files.\n";

const PROJECT = `  - id: project
    kind: synonym
    variants: ["workspace", "project"]
`;
const CHOSEN = `${PROJECT}    preferred: "project"\n`;

function variants(...entries: string[]): string {
  return `version: 1\ngroups:\n${entries.join("")}`;
}

function setVariants(repo: TestRepo, ...entries: string[]): void {
  repo.writeFile(".tulis/variants.yaml", variants(...entries));
}

/** 20 docs; the first `projects` of them say "project", the rest "workspace". */
async function renameRepo(projects: number): Promise<TestRepo> {
  const repo = await createTestRepo();
  const files: Record<string, string> = {
    ".tulis/variants.yaml": variants(PROJECT),
  };
  for (let i = 0; i < 20; i += 1) {
    const word = i < projects ? "project" : "workspace";
    const name = String.fromCharCode(97 + i);
    files[`docs/guides/${name}.md`] =
      `# Guide\n\nOpen the ${word} before step ${name}.\n`;
  }
  await repo.commit({
    message: "docs",
    files,
    date: new Date("2026-01-01T12:00:00Z"),
  });
  await repo.createBranch("work");
  await repo.checkout("work");
  await repo.commit({
    message: "pages",
    files: {
      [OLD_PAGE]: OLD_TEXT,
      [NEW_PAGE]: NEW_TEXT,
      [MENU_PAGE]: "# Menu\n\nOpen the drop-down menu.\n",
      [TIME_PAGE]:
        "# Time\n\nWe show real time data.\n\nIt updates in real time.\n",
    },
    date: new Date("2026-01-02T12:00:00Z"),
  });
  return repo;
}

async function tulis(
  repo: TestRepo,
  ...args: string[]
): Promise<{ code: number; run: Captured }> {
  const run = capture(repo.dir);
  const code = await runCli(args, run.io);
  return { code, run };
}

interface Flag {
  readonly checkId: unknown;
  readonly found: unknown;
  readonly expected: unknown;
  readonly teamChoice: unknown;
  readonly level: unknown;
  readonly confidence: unknown;
  readonly line: unknown;
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null) {
    throw new Error("expected an object");
  }
  return Object.getOwnPropertyDescriptor(value, name)?.value;
}

/** The flags of one word group on a page. */
async function flags(
  repo: TestRepo,
  page: string,
  group: string,
): Promise<Flag[]> {
  const { code, run } = await tulis(repo, "check", page, "--format", "json");
  expect(code).toBe(0);
  const list = firstPage(run.stdout())["flags"];
  if (!Array.isArray(list)) throw new Error("expected a list");
  return list
    .map((entry: unknown) => ({
      checkId: field(entry, "checkId"),
      found: field(entry, "found"),
      expected: field(entry, "expected"),
      teamChoice: field(entry, "teamChoice"),
      level: field(entry, "level"),
      confidence: field(entry, "confidence"),
      line: field(field(field(entry, "range"), "start"), "line"),
    }))
    .filter(
      (flag) =>
        typeof flag.checkId === "string" &&
        (flag.checkId === `term.${group}` ||
          flag.checkId.startsWith(`term.${group}.`)),
    );
}

/** The old word on its two lines, flagged with the new one. */
const OLD_FLAGS = [3, 5].map((line) => ({
  checkId: "term.project",
  found: "workspace",
  expected: "project",
  teamChoice: "project",
  level: "strong",
  confidence: 1,
  line,
}));

describe("a rename with most docs on the old term", () => {
  let repo: TestRepo;
  beforeAll(async () => {
    repo = await renameRepo(3);
    await tulis(repo, "index");
  }, 60_000);
  afterAll(() => {
    repo.cleanup();
  });

  it("flags the new term while no term is chosen", SLOW, async () => {
    setVariants(repo, PROJECT);
    expect(await flags(repo, NEW_PAGE, "project")).toMatchObject([
      { found: "project", expected: "workspace", teamChoice: null },
    ]);
    expect(await flags(repo, OLD_PAGE, "project")).toEqual([]);
  });

  it("flags the old term once the team chose the new one", SLOW, async () => {
    setVariants(repo, CHOSEN);
    expect(await flags(repo, OLD_PAGE, "project")).toEqual(OLD_FLAGS);
    expect(await flags(repo, NEW_PAGE, "project")).toEqual([]);
    const { run } = await tulis(repo, "check", OLD_PAGE);
    expect(run.stdout()).toMatch(/^ {2}Line \d+ .+ {2}Strong {2}term\./m);
    expect(run.stdout()).toContain(
      '    House style  "project", chosen by your team\n',
    );
    expect(run.stdout()).not.toContain("Used in");
  });

  it("fixes the old term, keeping capital and plural", SLOW, async () => {
    setVariants(repo, CHOSEN);
    try {
      const fix = await tulis(repo, "fix", OLD_PAGE, "--write");
      expect(fix.code).toBe(0);
      expect(readFileSync(join(repo.dir, OLD_PAGE), "utf8")).toBe(
        "# Set up\n\nProjects hold your files.\n\nThen pick a project.\n",
      );
      expect(await flags(repo, OLD_PAGE, "project")).toEqual([]);
    } finally {
      repo.writeFile(OLD_PAGE, OLD_TEXT);
    }
  });

  it("lists the term in the report with its counts", SLOW, async () => {
    setVariants(repo, CHOSEN);
    const { code, run } = await tulis(repo, "report", "--format", "markdown");
    expect(code).toBe(0);
    expect(run.stdout()).toContain(
      "Terms your team chose:\n\n- project: used in 3 of the 20 docs where this comes up.\n",
    );
    expect(run.stdout()).not.toContain("You can remove");
  });

  it("applies a short form to a built-in group", SLOW, async () => {
    setVariants(repo, CHOSEN, '  - id: dropdown\n    preferred: "dropdown"\n');
    expect(await flags(repo, MENU_PAGE, "dropdown")).toMatchObject([
      { found: "drop-down", expected: "dropdown", teamChoice: "dropdown" },
    ]);
  });

  it("applies a hyphenated choice only before a noun", SLOW, async () => {
    setVariants(repo, CHOSEN, '  - id: realtime\n    preferred: "real-time"\n');
    expect(await flags(repo, TIME_PAGE, "realtime")).toMatchObject([
      {
        checkId: "term.realtime.before-noun",
        found: "real time",
        expected: "real-time",
        line: 3,
      },
    ]);
  });

  it("is not hidden by dismissals, and refuses new ones", SLOW, async () => {
    // The second entry only draws a note, which the refusal should keep.
    setVariants(repo, CHOSEN, '  - id: no-such-group\n    preferred: "x"\n');
    const folder = join(repo.dir, ".tulis", "decisions");
    mkdirSync(folder, { recursive: true });
    const saved =
      'version: 1\ndismissals:\n  - check: term.project\n    count: 5\n    last: "2026-01-01"\n';
    writeFileSync(join(folder, "ada.yaml"), saved);
    // With a name set, only the chosen term stops a dismissal being saved.
    await repo.git(["config", "user.name", "Ben Writer"]);
    expect(await flags(repo, OLD_PAGE, "project")).toEqual(OLD_FLAGS);

    const { code, run } = await tulis(repo, "dismiss", "term.project");
    expect(code).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toContain('Not dismissed: your team chose "project"');
    expect(run.stderr()).toContain('picks a term for "no-such-group"');
    expect(readdirSync(folder)).toEqual(["ada.yaml"]);
    expect(readFileSync(join(folder, "ada.yaml"), "utf8")).toBe(saved);
  });
});

describe("a rename with most docs on the new term", () => {
  let repo: TestRepo;
  beforeAll(async () => {
    repo = await renameRepo(17);
  }, 60_000);
  afterAll(() => {
    repo.cleanup();
  });

  it(
    "says the line can go, and still flags the old term without it",
    SLOW,
    async () => {
      setVariants(repo, CHOSEN);
      const { run } = await tulis(repo, "report", "--format", "markdown");
      expect(run.stdout()).toContain(
        '- project: your docs follow this now. You can remove its "preferred" line from .tulis/variants.yaml.',
      );
      setVariants(repo, PROJECT);
      expect(await flags(repo, OLD_PAGE, "project")).toMatchObject([
        { found: "workspace", expected: "project", teamChoice: null },
        { found: "workspace", expected: "project", teamChoice: null },
      ]);
    },
  );
});

describe("adding a preferred line", () => {
  let repo: TestRepo;
  beforeAll(async () => {
    repo = await renameRepo(3);
  }, 60_000);
  afterAll(() => {
    repo.cleanup();
  });

  it("does not start a new cache", SLOW, async () => {
    const rebuilt = async (): Promise<boolean> => {
      const opened = await openRepo(capture(repo.dir).io);
      const index = await buildIndex({
        runner: opened.runner,
        config: opened.config,
        groups: opened.groups,
        refresh: "full",
      });
      return index.cacheRebuilt;
    };
    expect(await rebuilt()).toBe(true);
    setVariants(repo, CHOSEN);
    expect(await rebuilt()).toBe(false);
  });
});
