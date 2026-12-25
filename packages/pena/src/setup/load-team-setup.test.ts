import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../config/config-defaults.js";
import { EMPTY_TEAM_VARIANTS } from "../config/variants-types.js";
import { TeamFileUseError } from "../config/team-issue.js";
import { loadSeedGroups } from "../terms/seed-groups.js";
import { loadTeamSetup } from "./load-team-setup.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A repo root holding only the given files under `.tulis/`. */
function rootWith(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "tulis-setup-"));
  folders.push(root);
  mkdirSync(join(root, ".tulis"));
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(root, ".tulis", name), text);
  }
  return root;
}

const TEAM_GROUP = `version: 1
groups:
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
    preferred: widget
`;
const UNMATCHED = `version: 1
groups:
  - id: no-such-group
    enabled: false
  - id: nothing-here
    preferred: word
`;
// "no-such-word" is not one of the shipped group's words.
const BROKEN_CHOICE = `groups:
  - id: dropdown
    preferred: no-such-word
`;

describe("loadTeamSetup", () => {
  it("gives the defaults when there are no team files", async () => {
    const setup = await loadTeamSetup(rootWith({}));
    const seeds = await loadSeedGroups();
    expect(setup).toEqual({
      config: DEFAULT_CONFIG,
      groups: seeds,
      seeds,
      team: EMPTY_TEAM_VARIANTS,
      warnings: [],
      unmatchedDisabled: [],
      unusedPreferences: [],
    });
  });

  it("adds a team group to the shipped ones", async () => {
    const setup = await loadTeamSetup(
      rootWith({ "variants.yaml": TEAM_GROUP }),
    );
    expect(setup.team.groups.map((group) => group.id)).toEqual(["team-widget"]);
    expect(setup.groups.map((group) => group.id)).toContain("team-widget");
    expect(setup.seeds.map((group) => group.id)).not.toContain("team-widget");
  });

  it("lists config warnings before word group warnings", async () => {
    const setup = await loadTeamSetup(
      rootWith({
        "config.yaml": "version: 1\nmystery: 1\n",
        "variants.yaml": "version: 1\nriddle: 1\n",
      }),
    );
    expect(setup.warnings).toEqual([
      expect.stringContaining(".tulis/config.yaml"),
      expect.stringContaining(".tulis/variants.yaml"),
    ]);
  });

  it("reports turned-off and chosen ids that match nothing", async () => {
    const setup = await loadTeamSetup(
      rootWith({
        "variants.yaml": UNMATCHED,
      }),
    );
    expect(setup.unmatchedDisabled).toEqual(["no-such-group"]);
    expect(setup.unusedPreferences).toEqual(["nothing-here"]);
  });

  it("refuses a chosen term that can't be used", async () => {
    const root = rootWith({
      "variants.yaml": `version: 1\n${BROKEN_CHOICE}`,
    });
    await expect(loadTeamSetup(root)).rejects.toThrow(TeamFileUseError);
  });

  it("does not refuse the same choice in a file from a newer version", async () => {
    const root = rootWith({
      "variants.yaml": `version: 99\n${BROKEN_CHOICE}`,
    });
    const setup = await loadTeamSetup(root);
    expect(setup.warnings).toEqual([expect.stringContaining("newer version")]);
  });
});
