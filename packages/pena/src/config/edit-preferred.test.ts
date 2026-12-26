import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTeamSetup } from "../setup/load-team-setup.js";
import { setPreferredTerm } from "./edit-preferred.js";

/**
 * `beforeWrite` runs just before the file is written, after it has been read.
 * `spliced` stands in for the text editing, to make it go wrong.
 */
const control = vi.hoisted(
  (): {
    beforeWrite: (() => void) | undefined;
    spliced: string | undefined;
  } => ({ beforeWrite: undefined, spliced: undefined }),
);

vi.mock("./splice-yaml.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./splice-yaml.js")>();
  return {
    spliceYaml: (...args: Parameters<typeof real.spliceYaml>) =>
      control.spliced ?? real.spliceYaml(...args),
  };
});

vi.mock("./team-file.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./team-file.js")>();
  return {
    ...real,
    writeTeamFile: (
      ...args: Parameters<typeof real.writeTeamFile>
    ): Promise<void> => {
      control.beforeWrite?.();
      return real.writeTeamFile(...args);
    },
  };
});

const repos: TestRepo[] = [];

afterEach(() => {
  control.beforeWrite = undefined;
  control.spliced = undefined;
  for (const repo of repos.splice(0)) repo.cleanup();
});

async function repoWith(variants?: string): Promise<TestRepo> {
  const repo = await createTestRepo();
  repos.push(repo);
  if (variants !== undefined) {
    repo.writeFile(".tulis/variants.yaml", variants);
  }
  return repo;
}

const fileOf = (repo: TestRepo): string =>
  readFileSync(join(repo.dir, ".tulis", "variants.yaml"), "utf8");

/** The team's own group, and a built-in one that every test can count on. */
const OWN = `version: 1
groups:
  - id: team-widget
    kind: synonym
    variants: [widget, gizmo]
`;

async function builtIn(): Promise<{ id: string; words: readonly string[] }> {
  const repo = await repoWith();
  const { seeds } = await loadTeamSetup(repo.dir);
  const found = seeds.find((group) => group.kind === "synonym");
  if (found?.kind !== "synonym") throw new Error("No built-in group.");
  return { id: found.id, words: found.variants };
}

async function choice(repo: TestRepo, id: string): Promise<unknown> {
  const { groups } = await loadTeamSetup(repo.dir);
  const found = groups.find((group) => group.id === id);
  return found?.kind === "synonym" ? found.preferred : undefined;
}

const written = { status: "written" };
const already = { status: "already-present" };

describe("choosing a term", () => {
  it("adds it to the team's own group, spelled as listed", async () => {
    const repo = await repoWith(OWN);
    expect(await setPreferredTerm(repo.dir, "team-widget", "GIZMO")).toEqual(
      written,
    );
    expect(fileOf(repo)).toBe(`${OWN}    preferred: gizmo\n`);
    expect(await choice(repo, "team-widget")).toBe("gizmo");
    expect(await setPreferredTerm(repo.dir, "team-widget", "gizmo")).toEqual(
      already,
    );
    await setPreferredTerm(repo.dir, "team-widget", "widget");
    expect(fileOf(repo)).toBe(`${OWN}    preferred: widget\n`);
    await setPreferredTerm(repo.dir, "team-widget", undefined);
    expect(fileOf(repo)).toBe(OWN);
  });

  it("writes CRLF lines in a CRLF file", async () => {
    const { id, words } = await builtIn();
    const word = words[1] ?? "";
    const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
    const repo = await repoWith(crlf(OWN));
    // A key added to an entry, then changed, then a whole entry added.
    await setPreferredTerm(repo.dir, "team-widget", "gizmo");
    expect(fileOf(repo)).toBe(crlf(`${OWN}    preferred: gizmo\n`));
    await setPreferredTerm(repo.dir, "team-widget", "widget");
    expect(fileOf(repo)).toBe(crlf(`${OWN}    preferred: widget\n`));
    await setPreferredTerm(repo.dir, id, word);
    expect(fileOf(repo)).toBe(
      crlf(
        `${OWN}    preferred: widget\n  - id: ${id}\n    preferred: ${word}\n`,
      ),
    );
  });

  it("keeps a CRLF file without a final line break as it is", async () => {
    const before = OWN.trimEnd().replaceAll("\n", "\r\n");
    const repo = await repoWith(before);
    await setPreferredTerm(repo.dir, "team-widget", "gizmo");
    expect(fileOf(repo)).toBe(`${before}\r\n    preferred: gizmo`);
    await setPreferredTerm(repo.dir, "team-widget", undefined);
    expect(fileOf(repo)).toBe(before);
  });

  it("adds and removes a short entry for a built-in group", async () => {
    const { id, words } = await builtIn();
    const word = words[1] ?? "";
    const repo = await repoWith(OWN);
    expect(await setPreferredTerm(repo.dir, id, word)).toEqual(written);
    expect(fileOf(repo)).toContain(`${OWN}  - id: ${id}\n    preferred:`);
    expect(await choice(repo, id)).toBe(word);
    expect(await setPreferredTerm(repo.dir, id, undefined)).toEqual(written);
    expect(fileOf(repo)).toBe(OWN);
  });

  it("creates the file", async () => {
    const { id, words } = await builtIn();
    const repo = await repoWith();
    expect(await setPreferredTerm(repo.dir, id, words[0])).toEqual(written);
    expect(await choice(repo, id)).toBe(words[0]);
  });

  const bom = String.fromCodePoint(0xfeff);
  it.each([
    ["no groups yet", "version: 1\n"],
    [
      "a groups key with nothing",
      "version: 1\nrejected:\n  - variants: [tap, press]\n",
    ],
    [
      "4-space indents",
      "version: 1\ngroups:\n    - id:        team-widget\n      kind:      synonym\n      variants:  [widget, gizmo]\n",
    ],
    [
      "dashes under the key",
      "version: 1\ngroups:\n- id: team-widget\n  kind: synonym\n  variants: [widget, gizmo]\n",
    ],
    [
      "tabs after colons",
      "version:\t1\ngroups:\n  - id:\tteam-widget\n    kind:\tsynonym\n    variants:\t[widget, gizmo]\n",
    ],
    [
      "a flow list over lines",
      "version: 1\ngroups:\n  - id: team-widget\n    kind: synonym\n    variants: [\n      widget,\n      gizmo,\n    ]\n",
    ],
    [
      "comments everywhere",
      "# top\nversion: 1 # one\ngroups: # ours\n  # widgets\n  - id: team-widget # a\n    kind: synonym\n    variants: [widget, gizmo] # b\n# end\n\nrejected: []\n",
    ],
    [
      "CRLF and a BOM",
      `${bom}version: 1\r\ngroups:\r\n  - id: team-widget\r\n    kind: synonym\r\n    variants: [widget, gizmo]\r\n`,
    ],
    [
      "no final line break",
      "version: 1\ngroups:\n  - id: team-widget\n    kind: synonym\n    variants: [widget, gizmo]",
    ],
    [
      "block words",
      "version: 1\ngroups:\n  - id: team-widget\n    kind: synonym\n    variants:\n      - widget\n      - gizmo\n",
    ],
  ])("gives the old bytes back with %s", async (_name, before) => {
    const { id, words } = await builtIn();
    const repo = await repoWith(before);
    expect(await setPreferredTerm(repo.dir, id, words[0])).toEqual(written);
    expect(await choice(repo, id)).toBe(words[0]);
    await setPreferredTerm(repo.dir, id, undefined);
    expect(fileOf(repo)).toBe(before);
    if (before.includes("team-widget")) {
      await setPreferredTerm(repo.dir, "team-widget", "gizmo");
      expect(await choice(repo, "team-widget")).toBe("gizmo");
      await setPreferredTerm(repo.dir, "team-widget", undefined);
      expect(fileOf(repo)).toBe(before);
    }
  });

  it("changes only the word, keeping its quotes and comment", async () => {
    const before = `${OWN}    preferred: 'widget' # ours\n`;
    const repo = await repoWith(before);
    await setPreferredTerm(repo.dir, "team-widget", "gizmo");
    expect(fileOf(repo)).toBe(before.replace("'widget'", "'gizmo'"));
  });

  it("takes a file whose list is still empty", async () => {
    const { id, words } = await builtIn();
    const repo = await repoWith("version: 1\ngroups: [] # none yet\n");
    expect(await setPreferredTerm(repo.dir, id, words[0])).toEqual(written);
    expect(await choice(repo, id)).toBe(words[0]);
    expect(await setPreferredTerm(repo.dir, id, undefined)).toEqual(written);
    expect(fileOf(repo)).toBe("version: 1\ngroups: # none yet\n");
  });

  it("keeps the team's comment above the only entry", async () => {
    const { id, words } = await builtIn();
    const start = "version: 1\ngroups: # ours\n  # Asked for by Sam\n";
    const repo = await repoWith(
      `${start}  - id: ${id}\n    preferred: ${words[0] ?? ""}\n`,
    );
    expect(await setPreferredTerm(repo.dir, id, undefined)).toEqual(written);
    expect(fileOf(repo)).toBe(start);
    expect(await choice(repo, id)).toBeUndefined();
  });

  it("writes words that YAML reads as something else", async () => {
    const odd = ["no", "1.0", "2026-12-26", "a: b", "- x", "#x", "x # y"];
    const listed = odd.map((word) => JSON.stringify(word)).join(", ");
    const before = `version: 1\ngroups:\n  - id: odd\n    kind: synonym\n    variants: [${listed}]\n`;
    const repo = await repoWith(before);
    for (const word of odd) {
      expect(await setPreferredTerm(repo.dir, "odd", word)).toEqual(written);
      expect(await choice(repo, "odd")).toBe(word);
    }
    await setPreferredTerm(repo.dir, "odd", undefined);
    expect(fileOf(repo)).toBe(before);
  });

  it("takes out a choice that leads its entry", async () => {
    const repo = await repoWith(
      "version: 1\ngroups:\n  - preferred: widget\n    id: team-widget\n    kind: synonym\n    variants: [widget, gizmo]\n",
    );
    await setPreferredTerm(repo.dir, "team-widget", undefined);
    expect(fileOf(repo)).toBe(OWN);
  });

  it("says there was nothing to take back", async () => {
    const repo = await repoWith(OWN);
    expect(await setPreferredTerm(repo.dir, "team-widget", undefined)).toEqual(
      already,
    );
  });

  it.each([
    ["an unknown group", OWN, "nope", "widget"],
    ["a word not in the group", OWN, "team-widget", "thing"],
    [
      "a group switched off",
      "version: 1\ngroups:\n  - id: team-widget\n    enabled: false\n",
      "team-widget",
      "widget",
    ],
    [
      "a verb and noun pair",
      "version: 1\ngroups:\n  - id: log-in\n    kind: verb-noun\n    noun: login\n    verb: log in\n",
      "log-in",
      "login",
    ],
    [
      "an anchor",
      "version: 1\ngroups:\n  - id: team-widget\n    kind: synonym\n    variants: &words [widget, gizmo]\n",
      "team-widget",
      "widget",
    ],
    [
      "an entry in braces",
      "version: 1\ngroups:\n  - {id: team-widget, kind: synonym, variants: [widget, gizmo]}\n",
      "team-widget",
      "widget",
    ],
    ["a mistake", "version: 1\ngroups: 3\n", "team-widget", "widget"],
    [
      "a file with a mistake somewhere else",
      `${OWN}rejected: 3\n`,
      "team-widget",
      "widget",
    ],
    [
      "a file from a newer version",
      OWN.replace("version: 1", "version: 99"),
      "team-widget",
      "widget",
    ],
    [
      "two entries for the group",
      `${OWN}  - id: team-widget\n    preferred: widget\n`,
      "team-widget",
      "gizmo",
    ],
  ])("refuses %s and writes nothing", async (_name, before, id, word) => {
    const repo = await repoWith(before);
    expect(await setPreferredTerm(repo.dir, id, word)).toMatchObject({
      status: "refused",
    });
    expect(fileOf(repo)).toBe(before);
  });

  it.each([
    ["no choice", OWN],
    ["another choice", `${OWN}    preferred: widget\n`],
    [
      "one group more",
      `${OWN}    preferred: gizmo\n  - id: more\n    kind: synonym\n    variants: [blivet, gadget]\n`,
    ],
    ["a mistake", "version: 1\ngroups: 3\n"],
    ["a mistake in passing", `${OWN}    preferred: gizmo\nrejected: 3\n`],
    [
      "a choice that can't be used",
      `${OWN}    preferred: gizmo\n  - id: dropdown\n    preferred: nope\n`,
    ],
  ])("never writes a text that gives %s", async (_name, wrong) => {
    const repo = await repoWith(OWN);
    control.spliced = wrong;
    expect(
      await setPreferredTerm(repo.dir, "team-widget", "gizmo"),
    ).toMatchObject({ status: "refused" });
    expect(fileOf(repo)).toBe(OWN);
  });

  it("refuses when the file changed since it was read", async () => {
    const repo = await repoWith(OWN);
    control.beforeWrite = () => {
      repo.writeFile(".tulis/variants.yaml", "version: 1\n");
    };
    expect(
      await setPreferredTerm(repo.dir, "team-widget", "gizmo"),
    ).toMatchObject({ status: "refused" });
    expect(fileOf(repo)).toBe("version: 1\n");
  });
});
