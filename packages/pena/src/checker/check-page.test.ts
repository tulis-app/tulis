import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import type { CheckFlag } from "./check-model.js";
import { checkPage, type PageCheck } from "./check-page.js";

// The tests index a real repo through a worker thread; give each 60 seconds.
const T = 60_000;

const CONFIG: TulisConfig = { ...DEFAULT_CONFIG };
const GROUPS: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["log in", "login"],
    source: "team",
  },
];

/** A page with sentence case h2 headings, a mention of Acme and a sign-in word. */
function page(title: string, signIn: "log in" | "login"): string {
  return [
    `# ${title}`,
    "",
    "## Next steps",
    "",
    "Open Acme now.",
    "",
    `You ${signIn} first.`,
    "",
  ].join("\n");
}

function files(
  folder: string,
  count: number,
  title: (n: number) => string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (let n = 0; n < count; n += 1) {
    // Half the docs of each folder say "log in", the other half "login".
    result[`${folder}/doc${String(n)}.md`] = page(
      title(n),
      n % 2 === 0 ? "log in" : "login",
    );
  }
  return result;
}

const SENTENCE_TITLES = [
  "Install the agent",
  "Upgrade the agent",
  "Remove the agent",
  "Configure the agent",
  "Monitor the agent",
  "Back up the agent",
];
const TITLE_TITLES = [
  "Command Line Tools",
  "Config File Format",
  "Error Code List",
  "Rate Limit Table",
  "Plugin Hook Names",
  "Release Channel Names",
];

const FILES: Readonly<Record<string, string>> = {
  ...files("guides", 6, (n) => SENTENCE_TITLES[n] ?? "Fallback title here"),
  ...files("reference", 6, (n) => TITLE_TITLES[n] ?? "Fallback Title Here"),
  ...files("faq", 2, (n) => SENTENCE_TITLES[n] ?? "Fallback title here"),
};

let repo: TestRepo;
let index: BuiltIndex;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: FILES });
  index = await buildIndex({
    runner: createGitRunner(await findGit(), repo.dir),
    config: CONFIG,
    groups: GROUPS,
    workers: 1,
  });
}, T);

afterAll(() => {
  repo.cleanup();
});

function check(path: string, text: string, config = CONFIG): PageCheck {
  return checkPage({
    index,
    config,
    groups: GROUPS,
    path,
    text,
    syntax: path.endsWith(".mdx") ? "mdx" : "markdown",
  });
}

function checked(result: PageCheck) {
  if (result.kind !== "checked") {
    throw new Error("expected a checked page, got " + result.kind);
  }
  return result;
}

function flagFor(result: PageCheck, dimension: string): CheckFlag | undefined {
  return checked(result).outcome.flags.find(
    (flag) => flag.observation.dimension === dimension,
  );
}

describe("checkPage", () => {
  it("indexes the fixture as designed", () => {
    expect(index.docs).toHaveLength(14);
    expect(index.properNouns.has("acme")).toBe(true);
  });

  it(
    "flags a title heading against the doc type's sentence case winner",
    { timeout: T },
    () => {
      const flag = flagFor(
        check("guides/new.md", page("Command Line Tools", "log in")),
        "heading.case.h1",
      );
      expect(flag?.winner).toBe("sentence");
      expect(flag?.observation.value).toBe("title");
      expect(flag?.verdict.scope).toEqual({
        kind: "doc-type",
        docType: "guides",
      });
    },
  );

  it("does not flag the same heading in the folder that uses title case", () => {
    const result = check(
      "reference/new.md",
      page("Command Line Tools", "log in"),
    );
    expect(flagFor(result, "heading.case.h1")).toBeUndefined();
  });

  it("reports a split convention as undecided, not as a flag", () => {
    const outcome = checked(
      check("guides/new.md", page("Install the agent", "login")),
    ).outcome;
    const undecided = outcome.noClearConvention.find(
      (entry) => entry.verdict.dimension === "term.sign-in",
    );
    expect(undecided?.observations.map((o) => o.value)).toEqual(["login"]);
    expect(
      outcome.flags.some(
        (flag) => flag.observation.dimension === "term.sign-in",
      ),
    ).toBe(false);
  });

  it.each([
    ["the doc type has too few docs", "faq/new.md", "too-few-docs-in-doc-type"],
    ["the doc type is not in prod", "tutorials/new.md", "doc-type-not-in-prod"],
  ] as const)("falls back to repo counts when %s", (_name, path, reason) => {
    const flag = flagFor(
      check(path, "# Install the agent\n\n## Rate Limit Table\n\nText.\n"),
      "heading.case.h2plus",
    );
    expect(flag?.winner).toBe("sentence");
    expect(flag?.verdict.scope).toEqual({ kind: "repo", reason });
  });

  it("falls back to repo counts for a page at the docs root", () => {
    const result = check(
      "notes.md",
      "# Install the agent\n\n## Rate Limit Table\n\nText.\n",
    );
    expect(checked(result).docType).toEqual({ from: "none" });
    const flag = flagFor(result, "heading.case.h2plus");
    expect(flag?.winner).toBe("sentence");
    expect(flag?.verdict.scope).toEqual({
      kind: "repo",
      reason: "no-doc-type",
    });
  });

  it("counts a learned proper noun as sentence case", () => {
    const withNoun = check("guides/new.md", "# Install Acme\n\nText.\n");
    expect(flagFor(withNoun, "heading.case.h1")).toBeUndefined();
    // Control: a name nobody uses in prod still makes the heading title case.
    const control = check("guides/new.md", "# Install Zorp\n\nText.\n");
    expect(flagFor(control, "heading.case.h1")?.observation.value).toBe(
      "title",
    );
  });

  it("checks the given text, not the prod copy of the path", () => {
    expect(index.docs.some((doc) => doc.path === "guides/doc0.md")).toBe(true);
    const result = check(
      "guides/doc0.md",
      page("Command Line Tools", "log in"),
    );
    expect(flagFor(result, "heading.case.h1")?.winner).toBe("sentence");
  });

  it("returns the reason for a page that cannot be parsed", () => {
    const result = check("guides/new.mdx", "# Title\n\n<Broken\n");
    if (result.kind !== "skipped") throw new Error("expected skipped");
    expect(result.analysis.kind).toBe("skipped");
    expect(result.analysis.reason).toBe("invalid-mdx");
  });
});

describe("checkPage doc types", () => {
  const TYPED: TulisConfig = {
    ...DEFAULT_CONFIG,
    docTypes: { frontmatterKey: "type", rules: [] },
  };
  let typedIndex: BuiltIndex;
  let typedRepo: TestRepo;

  beforeAll(async () => {
    typedRepo = await createTestRepo();
    await typedRepo.commit({
      message: "docs",
      files: {
        "notes/one.md": "---\ntype: task\n---\n# Do the work\n\nText.\n",
      },
    });
    typedIndex = await buildIndex({
      runner: createGitRunner(await findGit(), typedRepo.dir),
      config: TYPED,
      groups: GROUPS,
      workers: 1,
    });
  }, T);

  afterAll(() => {
    typedRepo.cleanup();
  });

  function typed(path: string, text: string): PageCheck {
    return checkPage({
      index: typedIndex,
      config: TYPED,
      groups: GROUPS,
      path,
      text,
      syntax: "markdown",
    });
  }

  it.each([
    [
      "uses the type named in the page's frontmatter",
      "guides/new.md",
      "---\ntype: howto\n---\n# Title\n\nText.\n",
      { from: "frontmatter", type: "howto" },
    ],
    [
      "merges a plural folder into the frontmatter type used in prod",
      "tasks/new.md",
      "# Title\n\nText.\n",
      { from: "folder", type: "task" },
    ],
    [
      "keeps a plural folder name when no prod doc has that type",
      "bugs/new.md",
      "# Title\n\nText.\n",
      { from: "folder", type: "bugs" },
    ],
  ] as const)("%s", (_name, path, text, expected) => {
    expect(checked(typed(path, text)).docType).toEqual(expected);
  });
});
