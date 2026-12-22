import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import { checkPage, type PageCheck } from "./check-page.js";
import { collectCheckEvidence } from "./collect-check-evidence.js";
import type { ChangedLines } from "./scope-model.js";

// The helper repo is indexed through a worker thread; give setup room.
const T = 60_000;

const CONFIG: TulisConfig = { ...DEFAULT_CONFIG, include: ["docs/**/*.md"] };

function groups(preferred?: string): VariantGroup[] {
  return [
    {
      id: "project",
      kind: "synonym",
      variants: ["workspace", "project", "area"],
      source: "team",
      ...(preferred === undefined ? {} : { preferred }),
    },
  ];
}

const COMMON = "To begin, open the workspace in the SAP portal.";

/** 17 guides use "workspace" and 3 notes use "project"; none uses "area". */
function files(): Record<string, string> {
  const result: Record<string, string> = {};
  const names = "abcdefghijklmnopq".split("");
  for (const name of names) {
    result[`docs/guides/g${name}.md`] =
      `# Guide\n\n${COMMON}\n\nThen read about item ${name} in detail.\n`;
  }
  for (const name of names.slice(0, 3)) {
    result[`docs/notes/n${name}.md`] =
      `# Note\n\nThe project is ready. SAP version ${name} is out.\n`;
  }
  return result;
}

let repo: TestRepo;
let runner: GitRunner;
let index: BuiltIndex;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: files() });
  runner = createGitRunner(await findGit(), repo.dir);
  index = await buildIndex({
    runner,
    config: CONFIG,
    groups: groups(),
    workers: 1,
  });
}, T);

afterAll(() => {
  repo.cleanup();
});

function check(
  text: string,
  preferred: string | undefined,
  options: { path?: string; changedLines?: ChangedLines } = {},
) {
  const result: PageCheck = checkPage({
    index,
    config: CONFIG,
    groups: groups(preferred),
    path: options.path ?? "docs/guides/new.md",
    text,
    syntax: "markdown",
    ...(options.changedLines === undefined
      ? {}
      : { changedLines: options.changedLines }),
  });
  if (result.kind !== "checked") throw new Error("expected a checked page");
  return result;
}

function termFlags(result: ReturnType<typeof check>) {
  return result.outcome.flags.filter(
    (flag) => flag.observation.dimension === "term.project",
  );
}

const page = (sentence: string): string => `# Guide\n\n${sentence}\n`;
const OLD = page("Workspaces hold your files.");

describe("checkPage with a chosen term", () => {
  it("flags the common old term and keeps the word form and capital", () => {
    const [flag, ...rest] = termFlags(check(OLD, "project"));
    expect(rest).toEqual([]);
    expect(flag?.winner).toBe("project");
    expect(flag?.suggestion).toBe("Projects");
    expect(flag?.confidence.level).toBe("strong");
  });

  it("gives the opposite flag without a chosen term", () => {
    const [flag] = termFlags(
      check(page("Projects hold your files."), undefined),
    );
    expect(flag?.winner).toBe("workspace");
    expect(flag?.suggestion).toBe("Workspaces");
    expect(termFlags(check(OLD, undefined))).toEqual([]);
  });

  it("does not flag a page that uses the chosen term", () => {
    const result = check(page("Projects hold your files."), "project");
    expect(termFlags(result)).toEqual([]);
  });

  it("follows the choice in a doc type that favours the old term", () => {
    const [flag] = termFlags(check(OLD, "project"));
    const verdict = flag?.verdict;
    expect(verdict?.scope.kind).toBe("doc-type");
    expect(verdict?.decision.winner).toBe("workspace");
    expect(flag?.winner).toBe("project");
  });

  it("flags only changed lines", () => {
    const text = page("A workspace is here.\n\nAnother workspace is there.");
    expect(termFlags(check(text, "project"))).toHaveLength(2);
    const limited = check(text, "project", {
      changedLines: { kind: "changed", base: "base", lines: new Set([5]) },
    });
    expect(termFlags(limited).map((flag) => flag.observation.line)).toEqual([
      5,
    ]);
  });

  it("is hidden by an ignore comment that names the check", () => {
    const comment = (name: string): string =>
      page(`<!-- tulis-ignore ${name} -->\nWorkspaces hold your files.`);
    expect(termFlags(check(comment("term.project"), "project"))).toEqual([]);
    expect(termFlags(check(comment("term.other"), "project"))).toHaveLength(1);
  });

  it.each(["project", "workspace"])(
    "rewrites a sentence written with %j to use the chosen term",
    (written) => {
      const result = check(
        page(`open the ${written} in the SAP portal to begin`),
        "project",
      );
      expect(result.rewrites.map((rewrite) => rewrite.rewrite)).toEqual([
        "To begin, open the project in the SAP portal.",
      ]);
    },
  );

  it("gives empty evidence for a chosen term no doc uses", async () => {
    const [flag] = termFlags(check(OLD, "area"));
    if (flag === undefined) throw new Error("expected a flag");
    expect(flag.suggestion).toBe("Areas");
    const request = {
      dimension: flag.verdict.dimension,
      value: flag.winner,
      scope: flag.verdict.scope,
    };
    const used = { ...request, value: "workspace" };
    const evidence = await collectCheckEvidence({
      runner,
      groups: groups("area"),
      index,
      pagePath: "docs/guides/new.md",
      requests: [request, used],
    });
    expect(evidence.get(request)).toEqual([]);
    expect(evidence.get(used).length).toBeGreaterThan(0);
    expect(evidence.unavailableDocs).toBe(0);
  });
});
