import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import type { TulisConfig } from "../config/config-types.js";
import type { VariantGroup } from "../config/variants-types.js";
import { findGit } from "../git/find-git.js";
import { createGitRunner, type GitRunner } from "../git/git-runner.js";
import { buildIndex, type BuiltIndex } from "../indexer/build-index.js";
import { createHouseStyleReport } from "./create-report.js";
import { renderReportJson } from "./render-json.js";
import { renderReportMarkdown } from "./render-markdown.js";

// The tests index a real repo through a worker thread; give each 60 seconds.
const T = 60_000;

// Three days after the test repo's only commit (2026-01-01).
const NOW = new Date("2026-01-04T00:00:00Z");

const CONFIG: TulisConfig = { ...DEFAULT_CONFIG };
const GROUPS: VariantGroup[] = [
  {
    id: "sign-in",
    kind: "synonym",
    variants: ["log in", "login"],
    source: "team",
  },
];

/** A guide: sentence case headings, a numbered procedure, a note, a bash block. */
function guide(title: string, extra: string, purpose = false): string {
  return [
    `# ${title}`,
    "",
    "## Before you begin",
    "",
    "> **Note:** Check your access first.",
    "",
    "## Steps",
    "",
    "1. Open the app.",
    `2. Click **Save**${purpose ? " to keep your work" : ""}.`,
    "",
    "```bash",
    "npm install",
    "```",
    "",
    extra,
    "",
  ].join("\n");
}

/** A reference page: title case headings, bullets, a json block. */
function reference(title: string, extra: string): string {
  return [
    `# ${title}`,
    "",
    "## Options",
    "",
    "- First option",
    "- Second option",
    "",
    "```json",
    '{ "a": 1 }',
    "```",
    "",
    extra,
    "",
  ].join("\n");
}

const FILES: Readonly<Record<string, string>> = {
  "guides/install.md": guide("Install the agent", "You log in first.", true),
  "guides/upgrade.md": guide("Upgrade the agent", "You log in again.", true),
  "guides/remove.md": guide("Remove the agent", "You log in once more.", true),
  "guides/configure.md": guide("Configure the agent", "You log in as admin."),
  "guides/monitor.md": guide("Monitor the agent", "You log in at the portal."),
  "guides/backup.md": guide("Back up the agent", "You login at the portal."),
  "reference/api.md": reference("API Reference Guide", "Use login first."),
  "reference/cli.md": reference("Command Line Tools", "Use login first."),
  "reference/config.md": reference("Config File Format", "Use login here."),
  "reference/errors.md": reference("Error Code List", "Use login here."),
  "reference/limits.md": reference("Rate Limit Table", "You log in here."),
  "tutorials/first.md": guide("Your first project", "You log in next."),
};

let repo: TestRepo;
let runner: GitRunner;
let index: BuiltIndex;

beforeAll(async () => {
  repo = await createTestRepo();
  await repo.commit({ message: "docs", files: FILES });
  runner = createGitRunner(await findGit(), repo.dir);
  index = await buildIndex({
    runner,
    config: CONFIG,
    groups: GROUPS,
    workers: 1,
  });
}, T);

afterAll(() => {
  repo.cleanup();
});

describe("createHouseStyleReport", () => {
  it("reads the prod commit date from git", { timeout: T }, async () => {
    const report = await createHouseStyleReport({
      runner,
      groups: GROUPS,
      index,
      config: CONFIG,
    });
    // Older git writes UTC as "+00:00"; Tulis always writes "Z".
    const expected = (
      await repo.git(["log", "-1", "--format=%cI", index.prod.commit])
    )
      .trim()
      .replace(/\+00:00$/, "Z");
    expect(expected).toMatch(/^2026-01-01T/);
    expect(report.prod.committedAt).toBe(expected);
  });

  it("passes a chosen term on to the report", { timeout: T }, async () => {
    const report = await createHouseStyleReport({
      runner,
      groups: GROUPS.map((group) => ({ ...group, preferred: "login" })),
      index,
      config: CONFIG,
    });
    expect(report.teamTerms.map((term) => term.term)).toEqual(["login"]);
  });

  it("matches the Markdown and JSON snapshots", { timeout: T }, async () => {
    const built = await createHouseStyleReport({
      runner,
      groups: GROUPS,
      index,
      config: CONFIG,
    });
    // Git versions differ on how %cI writes UTC ("Z" or "+00:00"); pin it.
    const report = {
      ...built,
      prod: { ...built.prod, committedAt: "2026-01-01T00:00:00+00:00" },
    };
    await expect(
      renderReportMarkdown(report, { now: NOW }),
    ).toMatchFileSnapshot("__snapshots__/house-style-report.md");
    await expect(
      renderReportJson(report, {
        tulisVersion: "0.0.0-test",
        elapsedMs: 0,
        warnings: [],
      }),
    ).toMatchFileSnapshot("__snapshots__/house-style-report.json");
  });

  it(
    "gives an identical report when the index came from the saved index",
    { timeout: T },
    async () => {
      const first = await createHouseStyleReport({
        runner,
        groups: GROUPS,
        index,
        config: CONFIG,
      });
      const again = await buildIndex({
        runner,
        config: CONFIG,
        groups: GROUPS,
        workers: 1,
      });
      expect(again.freshness).toBe("unchanged");
      const second = await createHouseStyleReport({
        runner,
        groups: GROUPS,
        index: again,
        config: CONFIG,
      });
      expect(second).toEqual(first);
    },
  );

  it(
    "still builds when one doc's cache entry is deleted",
    { timeout: T },
    async () => {
      const options = { runner, groups: GROUPS, index, config: CONFIG };
      const before = renderReportJson(await createHouseStyleReport(options), {
        tulisVersion: "0.0.0-test",
        elapsedMs: 0,
        warnings: [],
      });
      // Control: the doc is in the evidence while its entry exists.
      expect(before).toContain('"guides/backup.md"');
      const doc = index.docs.find((d) => d.path === "guides/backup.md");
      if (doc === undefined) throw new Error("no doc");
      const file = join(
        repo.dir,
        ".git",
        "tulis",
        "cache",
        "blobs",
        doc.blobId.slice(0, 2),
        `${doc.blobId}.json`,
      );
      const saved = readFileSync(file);
      rmSync(file);
      try {
        const report = await createHouseStyleReport(options);
        expect(report.evidenceUnavailableDocs).toBe(1);
        const after = renderReportJson(report, {
          tulisVersion: "0.0.0-test",
          elapsedMs: 0,
          warnings: [],
        });
        expect(after).not.toContain('"guides/backup.md"');
        expect(after).toContain('"guides/configure.md"');
      } finally {
        writeFileSync(file, saved);
      }
    },
  );
});
