import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findGit } from "../git/find-git.js";
import { createGitRunner } from "../git/git-runner.js";
import { buildIndex } from "../indexer/build-index.js";
import { loadTeamSetup } from "../setup/load-team-setup.js";
import { listTermChoices, type TermChoice } from "./term-choices.js";

/** A group with a clear winner, one without, one unused, one split by place. */
const TEAM = `version: 1
groups:
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
  - id: team-panel
    kind: synonym
    variants: [blivet, gadget]
    preferred: gadget
  - id: team-unused
    kind: synonym
    variants: [frobnicator, doohickey]
  - id: team-live
    kind: synonym
    variants: [real time, real-time]
`;

let repo: TestRepo;

beforeAll(async () => {
  repo = await createTestRepo({ branch: "main" });
  const files: Record<string, string> = { ".tulis/variants.yaml": TEAM };
  for (let number = 1; number <= 6; number += 1) {
    const other = number <= 3 ? "blivet" : "gadget";
    files[`docs/${String(number)}.md`] =
      `# Page ${String(number)}\n\nOpen the widget and the ${other}.\n`;
  }
  // Both places in one doc, and one place in another.
  files["docs/live.md"] =
    "# Live\n\nUse the real-time view.\n\nIt updates in real-time.\n";
  files["docs/late.md"] = "# Late\n\nUse the real-time feed.\n";
  // The same text again is one more doc.
  files["docs/late-copy.md"] = "# Late\n\nUse the real-time feed.\n";
  await repo.commit({ message: "docs", files });
}, 60_000);

afterAll(() => {
  repo.cleanup();
});

async function choices(only?: string): Promise<TermChoice[]> {
  const { config, groups } = await loadTeamSetup(repo.dir);
  const runner = createGitRunner(await findGit(), repo.dir);
  const index = await buildIndex({ runner, config, groups });
  return listTermChoices({
    runner,
    groups,
    index,
    config,
    ...(only === undefined ? {} : { only }),
  });
}

const counts = (choice: TermChoice | undefined) =>
  choice?.words.map(({ word, docs }) => `${word}: ${String(docs)}`);

describe("listTermChoices", { timeout: 30_000 }, () => {
  it("lists the used groups, those with no clear winner first", async () => {
    const found = (await choices()).filter(({ id }) => id.startsWith("team-"));
    expect(found.map(({ id }) => id)).toEqual([
      "team-panel",
      "team-live",
      "team-widget",
    ]);
    expect(counts(found[0])).toEqual(["blivet: 3", "gadget: 3"]);
    expect(found[0]?.chosen).toBe("gadget");
    expect(counts(found[2])).toEqual(["widget: 6", "gizmo: 0"]);
  });

  it("counts a doc once over both places of a split habit", async () => {
    const [live] = await choices("team-live");
    expect(counts(live)).toEqual(["real time: 0", "real-time: 3"]);
  });

  it("gives an unused group when it is the one asked for", async () => {
    const found = await choices("team-unused");
    expect(found.map(counts)).toEqual([["frobnicator: 0", "doohickey: 0"]]);
    expect(await choices("nope")).toEqual([]);
  });
});
