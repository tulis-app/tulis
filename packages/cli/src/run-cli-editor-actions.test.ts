/**
 * The editor calls Pena directly. For each thing it can do, this calls Pena
 * the same way and compares the data with what the command prints as JSON.
 */
import {
  cpSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  addConfirmedGroup,
  addRejectedGroup,
  applyFixEdits,
  buildIndex,
  checkPage,
  clearSavedData,
  collectCheckEvidence,
  createCacheKey,
  createGitRunner,
  createHouseStyleReport,
  createPageLocator,
  currentPendingGroups,
  dismissCheck,
  evidenceRequestsFor,
  findCacheLocation,
  findChangedLines,
  findGit,
  loadConfig,
  loadDecisions,
  loadProdCopy,
  loadSeedGroups,
  loadVariants,
  openCache,
  planPageFixes,
  readPageFile,
  readSavedPendingGroups,
  readStats,
  resolveVariantGroups,
  seedGroupsSwitchedOff,
  sumDismissals,
  toConfirmedGroup,
  type FixEdit,
  type SourceRange,
} from "@tulis/pena";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { capture, COMMIT_DATE, savePendingList, NOW } from "./test-support.js";

/** A slow test machine can need many times the few seconds these take. */
const T = { timeout: 90_000 };
const PAGE = "docs/guides/new-page.md";
const PAGE_TEXT =
  "# New page\n\nlogin to the SAP portal to begin\n\nOpen the datastore.\n";
const VARIANTS = ".tulis/variants.yaml";

/** What the editor can do, and the command that gives the same data. */
const ACTIONS = [
  ["check a page", "check"],
  ["fix one passage", "fix"],
  ["fix all of a file", "fix --write"],
  ["dismiss a check", "dismiss"],
  ["show the house style report", "report"],
  ["show the suggested pairs", "variants"],
  ["accept a suggested pair", "variants accept"],
  ["reject a suggested pair", "variants reject"],
  ["refresh the index", "index"],
  ["show local stats", "stats"],
  // Last, because the other actions are quicker with a cache.
  ["clear the cache", "clean"],
] as const;

type Action = (typeof ACTIONS)[number][0];

const PENDING = {
  groups: [
    {
      id: "click-select",
      words: ["click", "select"],
      templates: {
        templatePairs: 3,
        docs: 4,
        examples: [{ first: "Click Save.", second: "Select Save." }],
      },
      history: {
        directions: [
          {
            from: "click",
            to: "select",
            swaps: 3,
            commits: 2,
            newestTime: 1_767_268_800,
          },
        ],
        commits: 2,
        examples: [{ commit: "ab".repeat(20), path: PAGE, line: 3 }],
      },
    },
  ],
  overLimit: 1,
};

let repo: TestRepo;
let variantsText: string;

/** Eight prod docs with one sentence pattern, and a new page that breaks it. */
beforeAll(async () => {
  repo = await createTestRepo();
  const files: Record<string, string> = {
    [VARIANTS]:
      'version: 1\ngroups:\n  - id: log-in\n    kind: verb-noun\n    noun: login\n    verb: log in\n  - id: data-store\n    kind: synonym\n    variants: ["data store", "datastore"]\n',
  };
  for (let i = 1; i <= 8; i++) {
    files[`docs/guides/guide-${String(i)}.md`] =
      `# Set up the agent\n\nTo begin, log in to the SAP portal.\n\nThen read part ${"x".repeat(i)} of the guide.\n\nOpen the data store.\n`;
  }
  await repo.commit({ message: "prod docs", files, date: COMMIT_DATE });
  await repo.createBranch("work");
  await repo.checkout("work");
  await repo.commit({
    message: "new page",
    files: { [PAGE]: PAGE_TEXT },
    date: new Date("2026-01-02T12:00:00Z"),
  });
  await repo.git(["config", "user.name", "Ada"]);
  variantsText = readFileSync(inRepo(VARIANTS), "utf8");
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

function inRepo(path: string): string {
  return join(repo.dir, path);
}

/** Runs a command with JSON output and returns the parsed object. */
async function command(args: readonly string[]): Promise<unknown> {
  const run = capture(repo.dir);
  expect(await runCli([...args, "--format", "json"], run.io)).toBe(0);
  return JSON.parse(run.stdout()) as unknown;
}

/** What the editor opens before any action. */
async function openWorkspace() {
  const git = await findGit({ env: process.env });
  const runner = createGitRunner(git, repo.dir, process.env);
  const { config } = await loadConfig(repo.dir);
  const { variants } = await loadVariants(repo.dir);
  const seeds = await loadSeedGroups();
  const { groups } = resolveVariantGroups(seeds, variants);
  const location = await findCacheLocation(runner);
  return { runner, config, variants, seeds, groups, location };
}

async function openPageCheck() {
  const workspace = await openWorkspace();
  const { runner, config, groups, location } = workspace;
  const index = await buildIndex({ runner, config, groups });
  const read = await readPageFile({
    repoRoot: repo.dir,
    absolutePath: inRepo(PAGE),
    maxFileSize: config.maxFileSize,
  });
  if (read.kind !== "read") throw new Error("expected the page");
  const cache = await openCache(location, createCacheKey(groups));
  const prodCopy = await loadProdCopy({
    index,
    cache,
    runner,
    config,
    groups,
    path: PAGE,
  });
  const changedLines = await findChangedLines({
    runner,
    prodCommit: index.prod.commit,
    path: PAGE,
    text: read.text,
    maxFileSize: config.maxFileSize,
  });
  const decisions = await loadDecisions(repo.dir);
  const page = checkPage({
    index,
    config,
    groups,
    path: PAGE,
    text: read.text,
    syntax: "markdown",
    changedLines,
    dismissals: sumDismissals(decisions.writers),
    ...(prodCopy.kind === "found" ? { prodCopy: prodCopy.copy } : {}),
  });
  if (page.kind !== "checked") throw new Error("expected a checked page");
  return { ...workspace, index, page, text: read.text };
}

/** A range of the page, as the JSON output writes it. */
function place(text: string, range: SourceRange) {
  const { start, end } = createPageLocator(text)(range);
  return {
    start: { line: start.line, col: start.column },
    end: { line: end.line, col: end.column },
  };
}

function editFields(text: string, edit: FixEdit) {
  return {
    range: place(text, edit.range),
    oldText: text.slice(edit.range.start, edit.range.end),
    newText: edit.text,
  };
}

function isoDate(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

/** The suggested pairs as the editor reads them. */
async function savedPairs() {
  savePendingList(repo, JSON.stringify(PENDING));
  const workspace = await openWorkspace();
  const saved = await readSavedPendingGroups(workspace.location);
  if (saved === undefined) throw new Error("expected a saved list");
  const current = currentPendingGroups(
    saved,
    workspace.groups,
    workspace.variants.rejected,
  );
  const [first] = current.groups;
  if (first === undefined) throw new Error("expected a pair");
  return { ...workspace, current, first };
}

const SAME_DATA: Record<Action, () => Promise<void>> = {
  "check a page": async () => {
    const { runner, groups, config, index, page, text } = await openPageCheck();
    const evidence = await collectCheckEvidence({
      runner,
      groups,
      index,
      pagePath: PAGE,
      requests: evidenceRequestsFor(page.outcome),
      templates: {
        hashes: page.rewrites.map((rewrite) => rewrite.match.hash),
        maxFileSize: config.maxFileSize,
      },
    });
    const flags = page.outcome.flags.map((flag) => ({
      at: flag.observation.range.start,
      expected: {
        range: place(text, flag.observation.range),
        checkId: flag.observation.dimension,
        found: flag.observation.value,
        expected: flag.winner,
        confidence: Math.round(flag.confidence.score * 100) / 100,
        level: flag.confidence.level,
        counts: Object.fromEntries(
          flag.verdict.decision.values.map((v) => [v.value, v.docs]),
        ),
        countsFrom: flag.verdict.scope,
        evidence: evidence.get({
          dimension: flag.verdict.dimension,
          value: flag.winner,
          scope: flag.verdict.scope,
        }),
      },
    }));
    const rewrites = page.rewrites.map((rewrite) => ({
      at: rewrite.range.start,
      expected: {
        range: place(text, rewrite.range),
        checkId: "template.rewrite",
        found: rewrite.text,
        expected: rewrite.rewrite,
        confidence: Math.round(rewrite.confidence.score * 100) / 100,
        level: rewrite.confidence.level,
        counts: { [rewrite.match.text]: rewrite.match.docs },
        evidence: evidence.getTemplate(rewrite.match.hash),
      },
    }));
    expect(flags.length).toBeGreaterThan(0);
    expect(rewrites).toHaveLength(1);
    // Page order, a word flag before the rewrite of its sentence.
    const expected = [...flags, ...rewrites]
      .sort((a, b) => a.at - b.at)
      .map((each) => each.expected);
    expect(await command(["check", PAGE])).toMatchObject({
      pages: [{ file: PAGE, flags: expected }],
    });
  },

  "fix one passage": async () => {
    const { page, text } = await openPageCheck();
    const fixable = planPageFixes(page, text).items.filter(
      (item) => item.status === "fixed",
    );
    expect(fixable.length).toBeGreaterThan(1);
    // The editor applies one item's edits; the command lists the same ones.
    const fixes = fixable.map((item) => ({
      edits: item.edits.map((edit) => editFields(text, edit)),
    }));
    expect(await command(["fix", PAGE])).toMatchObject({ fixes });
  },

  "fix all of a file": async () => {
    const { page, text } = await openPageCheck();
    const plan = planPageFixes(page, text);
    const wanted = applyFixEdits(text, plan.edits);
    expect(wanted).not.toBe(text);
    try {
      expect(await command(["fix", PAGE, "--write"])).toMatchObject({
        saved: true,
        fixed: plan.fixed,
        left: plan.left,
      });
      expect(readFileSync(inRepo(PAGE), "utf8")).toBe(wanted);
    } finally {
      writeFileSync(inRepo(PAGE), PAGE_TEXT);
    }
  },

  "dismiss a check": async () => {
    const { runner } = await openWorkspace();
    const folder = inRepo(".tulis/decisions");
    const check = "term.log-in.verb";
    // Another writer's two dismissals, so the total is the team's.
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "bob.yaml"),
      `version: 1\ndismissals:\n  - check: ${check}\n    count: 2\n    last: "2026-01-01"\n`,
    );
    try {
      const outcome = await dismissCheck(
        repo.dir,
        runner,
        check,
        NOW.toISOString().slice(0, 10),
      );
      if (outcome.kind !== "saved") throw new Error("expected a save");
      const after = await loadDecisions(repo.dir);
      const total = sumDismissals(after.writers).get(check);
      expect(total).toBe(3);
      rmSync(join(folder, outcome.fileName));
      expect(await command(["dismiss", check])).toMatchObject({
        checkId: check,
        dismissals: total,
        file: `.tulis/decisions/${outcome.fileName}`,
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },

  "show the house style report": async () => {
    const { runner, config, groups } = await openWorkspace();
    const index = await buildIndex({ runner, config, groups });
    const report = await createHouseStyleReport({
      runner,
      groups,
      index,
      config,
    });
    expect(report.repo.dimensions.length).toBeGreaterThan(0);
    expect(await command(["report"])).toMatchObject({
      prodCommit: report.prod.commit,
      conventionCount: report.conventionCount,
      totals: report.totals,
      repo: {
        docs: report.repo.docs,
        dimensions: report.repo.dimensions.map((dimension) => ({
          dimension: dimension.dimension,
          status: dimension.status,
          winner: dimension.winner ?? null,
          docs: dimension.docs,
          values: dimension.values.map(({ value, docs, observations }) => ({
            value,
            docs,
            observations,
          })),
        })),
      },
      docTypes: report.docTypes.map(({ type, docs }) => ({ type, docs })),
    });
  },

  "show the suggested pairs": async () => {
    const { current } = await savedPairs();
    expect(await command(["variants"])).toMatchObject({
      overLimit: current.overLimit,
      pairs: current.groups.map(({ id, words, templates, history }) => ({
        id,
        words,
        templates,
        history: {
          commits: history?.commits,
          directions: history?.directions.map((direction) => ({
            from: direction.from,
            to: direction.to,
            swaps: direction.swaps,
            commits: direction.commits,
            newestDate: isoDate(direction.newestTime),
          })),
          examples: history?.examples.map(({ commit, path, line }) => ({
            commit,
            file: path,
            line,
          })),
        },
      })),
    });
  },

  "accept a suggested pair": async () => {
    const { seeds, variants, first } = await savedPairs();
    const group = toConfirmedGroup(first);
    const switchedOff = seedGroupsSwitchedOff(seeds, variants, group);
    try {
      const outcome = await addConfirmedGroup(repo.dir, group);
      expect(outcome.status).toBe("written");
      const written = readFileSync(inRepo(VARIANTS), "utf8");
      writeFileSync(inRepo(VARIANTS), variantsText);
      expect(await command(["variants", "accept", first.id])).toMatchObject({
        group,
        switchedOff: switchedOff.map((seed) => seed.id),
      });
      expect(readFileSync(inRepo(VARIANTS), "utf8")).toBe(written);
    } finally {
      writeFileSync(inRepo(VARIANTS), variantsText);
    }
  },

  "reject a suggested pair": async () => {
    const { first } = await savedPairs();
    try {
      const outcome = await addRejectedGroup(repo.dir, first.words);
      expect(outcome.status).toBe("written");
      const written = readFileSync(inRepo(VARIANTS), "utf8");
      writeFileSync(inRepo(VARIANTS), variantsText);
      expect(await command(["variants", "reject", first.id])).toMatchObject({
        status: "rejected",
        pair: { id: first.id, words: first.words },
      });
      expect(readFileSync(inRepo(VARIANTS), "utf8")).toBe(written);
    } finally {
      writeFileSync(inRepo(VARIANTS), variantsText);
    }
  },

  "refresh the index": async () => {
    const { runner, config, groups } = await openWorkspace();
    const index = await buildIndex({
      runner,
      config,
      groups,
      refresh: "full",
    });
    const { stats } = index;
    expect(await command(["index"])).toMatchObject({
      prodCommit: index.prod.commit,
      docs: {
        listed: stats.docs,
        uniqueContents: stats.blobs,
        analysed: stats.analysed,
        fromCache: stats.fromCache,
        sameContent: stats.sameContent,
        skipped: stats.skipped,
        nonEnglish: stats.nonEnglish,
        tooLarge: stats.tooLarge,
        missing: stats.missing,
      },
    });
  },

  "clear the cache": async () => {
    const { location } = await openWorkspace();
    await command(["check", PAGE]);
    const saved = inRepo(".git/tulis");
    const before = join(repo.dir, ".git", "tulis-before");
    cpSync(saved, before, { recursive: true });
    const cleared = await clearSavedData(location, { stats: false });
    expect(cleared.cache).toBe(true);
    const left = readdirSync(saved);
    rmSync(saved, { recursive: true, force: true });
    renameSync(before, saved);
    expect(await command(["clean"])).toMatchObject({
      removed: { cache: cleared.cache, stats: cleared.stats },
      statsKept: cleared.statsKept,
    });
    expect(readdirSync(saved)).toEqual(left);
  },

  "show local stats": async () => {
    const { location } = await openWorkspace();
    // Two pages in one run, so pages and runs are different counts.
    await command(["check", PAGE, "docs/guides/guide-1.md"]);
    const read = await readStats(location);
    if (read.kind !== "found") throw new Error("expected stats");
    const { checks, ...counts } = read.stats;
    expect(checks.size).toBeGreaterThan(0);
    const printed = await command(["stats"]);
    expect(printed).toMatchObject({
      ...counts,
      lastIndex: counts.lastIndex ?? null,
    });
    expect(printed).toHaveProperty("checks.length", checks.size);
    for (const [checkId, each] of checks) {
      expect(printed).toMatchObject({
        checks: expect.arrayContaining([
          expect.objectContaining({ checkId, ...each }),
        ]) as unknown,
      });
    }
  },
};

describe("every editor action has a command with the same data", () => {
  it.each(ACTIONS)("%s: tulis %s", T, async (action) => {
    await SAME_DATA[action]();
  });
});
