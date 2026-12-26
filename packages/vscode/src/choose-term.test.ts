import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTermChooser, type TermChooserOptions } from "./choose-term.js";
import { makeFlag } from "./test-support/flags.js";
import {
  informationMessages,
  openPage,
  quickPicks,
  reset,
  state,
  Uri,
  type FakeDocument,
} from "./test-support/vscode.js";
import type { TermGroup } from "./worker/team-messages.js";
import type { PageFlag } from "./worker/messages.js";

const FOLDER = resolve("docs");

beforeEach(() => {
  reset();
  state.folders = [{ name: "docs", uri: Uri.file(FOLDER) }];
});

const ICON = "$(alert)x";
const BIDI = `a${String.fromCodePoint(0x202e)}`;
const GROUP: TermGroup = {
  id: "folder",
  words: [
    { word: "folder", docs: 13 },
    { word: "directory", docs: 1 },
  ],
  chosen: undefined,
};
const CHOSEN: TermGroup = { ...GROUP, chosen: "folder" };

interface Chooser {
  fromCommand(): Promise<void>;
  fromFlag(page: FakeDocument, flag: PageFlag): Promise<void>;
}

function chooser(
  groups: TermGroup[] = [GROUP],
  saved: Awaited<ReturnType<TermChooserOptions["save"]>> = { kind: "saved" },
) {
  const logged: string[] = [];
  const options = {
    list: vi.fn<TermChooserOptions["list"]>(() =>
      Promise.resolve({ kind: "terms", groups }),
    ),
    save: vi.fn<TermChooserOptions["save"]>(() => Promise.resolve(saved)),
    relearn: vi.fn<TermChooserOptions["relearn"]>(),
    chooseBranch: vi.fn<TermChooserOptions["chooseBranch"]>(),
    log: { warn: (line: string) => logged.push(line), show: vi.fn() },
  };
  const run: Chooser = createTermChooser(options);
  return { ...options, run, logged };
}

const said = () => informationMessages.map(({ message }) => message);
const rows = (number: number) =>
  quickPicks[number]?.items.map(({ label, description }) => ({
    label,
    description,
  }));
const page = () => openPage("a\n", resolve("docs/a.md"));
const flag = makeFlag({ term: "folder" });
const DOT = String.fromCodePoint(0xb7);

describe("the command", () => {
  it("lists the groups, then the words of the one picked", async () => {
    state.pick = 0;
    const made = chooser([CHOSEN]);
    await made.run.fromCommand();
    expect(quickPicks.map(({ options }) => options.title)).toEqual([
      "Choose a term: which words?",
      "Which one should your docs use?",
    ]);
    expect(rows(0)).toEqual([
      {
        label: "folder, directory",
        description: `13 docs, 1 doc ${DOT} chosen: folder`,
      },
    ]);
    expect(rows(1)).toEqual([
      {
        label: "folder",
        description: `used in 13 docs ${DOT} your team's choice`,
      },
      { label: "directory", description: "used in 1 doc" },
      { label: "Let Tulis count", description: "stop using a fixed term" },
    ]);
    expect(made.list).toHaveBeenCalledWith(FOLDER, undefined);
  });

  it("says there are no groups", async () => {
    await chooser([]).run.fromCommand();
    expect(said()).toEqual(["No word groups found in your docs yet."]);
    expect(quickPicks).toEqual([]);
  });

  it("does nothing when a list is closed", async () => {
    const made = chooser();
    await made.run.fromCommand();
    expect(quickPicks).toHaveLength(1);
    expect(made.save).not.toHaveBeenCalled();
    expect(said()).toEqual([]);
  });

  it("shows words so that they draw nothing and hide nothing", async () => {
    state.pick = 0;
    const words = [
      { word: ICON, docs: 1 },
      { word: BIDI, docs: 1 },
    ];
    await chooser([{ id: "x", words, chosen: ICON }]).run.fromCommand();
    expect(rows(0)?.[0]?.label).toBe("\\$(alert)x, a<U+202E>");
    expect(rows(0)?.[0]?.description).toContain("chosen: \\$(alert)x");
    expect(rows(1)?.map(({ label }) => label)).toEqual([
      "\\$(alert)x",
      "a<U+202E>",
      "Let Tulis count",
    ]);
    expect(said().join("")).not.toContain("alert");
  });
});

describe("from a flag", () => {
  it("asks only for the word, saves it and learns again", async () => {
    state.pick = 1;
    const made = chooser();
    await made.run.fromFlag(page(), flag);
    expect(made.list).toHaveBeenCalledWith(FOLDER, "folder");
    expect(quickPicks).toHaveLength(1);
    expect(made.save).toHaveBeenCalledWith({
      folder: FOLDER,
      group: "folder",
      word: "directory",
    });
    expect(said()).toEqual([
      "Term saved. Commit .tulis/variants.yaml to share.",
    ]);
    expect(made.relearn).toHaveBeenCalledWith(FOLDER);
  });

  it("lets Tulis count again", async () => {
    state.pick = 2;
    const made = chooser([CHOSEN]);
    await made.run.fromFlag(page(), flag);
    expect(made.save).toHaveBeenCalledWith({
      folder: FOLDER,
      group: "folder",
      word: undefined,
    });
    expect(said()).toEqual([
      "Tulis counts these words again. Commit .tulis/variants.yaml to share.",
    ]);
  });

  it("writes nothing when the pick is the choice already", async () => {
    state.pick = 0;
    const made = chooser([CHOSEN]);
    await made.run.fromFlag(page(), flag);
    expect(made.save).not.toHaveBeenCalled();
    expect(said()).toEqual(["That is already your team's term."]);
    expect(made.relearn).not.toHaveBeenCalled();
  });

  it.each<[Parameters<typeof chooser>[1], string]>([
    [{ kind: "unchanged" }, "That is already your team's term."],
    [{ kind: "refused" }, "Not saved: couldn't change .tulis/variants.yaml."],
    [
      { kind: "unsure" },
      "Couldn't tell if this was saved. Check .tulis/variants.yaml.",
    ],
    [
      {
        kind: "failed",
        problem: "team-file",
        errorName: undefined,
        file: ".tulis/variants.yaml",
        path: resolve("docs/.tulis/variants.yaml"),
        line: 2,
      },
      "Not saved: .tulis/variants.yaml has a mistake on line 2.",
    ],
  ])("says what came of %j", async (outcome, message) => {
    state.pick = 0;
    const made = chooser([GROUP], outcome);
    await made.run.fromFlag(page(), flag);
    expect(said()).toEqual([message]);
    expect(made.relearn).not.toHaveBeenCalled();
    const buttons = informationMessages[0]?.buttons;
    expect(buttons).toEqual(outcome?.kind === "failed" ? ["Open File"] : []);
  });

  it("says why the words can't be listed, and logs no repo text", async () => {
    const made = chooser();
    made.list.mockResolvedValue({
      kind: "failed",
      problem: "other",
      errorName: "TypeError",
    });
    await made.run.fromFlag(page(), flag);
    expect(informationMessages).toEqual([
      {
        message: "Not checked: something went wrong. See the Tulis log.",
        buttons: ["Show Log"],
      },
    ]);
    expect(made.logged).toEqual([
      "docs: couldn't list the word groups (TypeError).",
    ]);
  });

  it("can be asked again after a list was closed", async () => {
    const made = chooser();
    await made.run.fromFlag(page(), flag);
    await made.run.fromFlag(page(), flag);
    expect(made.list).toHaveBeenCalledTimes(2);
  });

  it("says so when the words can't be asked for", async () => {
    const made = chooser();
    made.list.mockRejectedValue(new Error("text from a repo"));
    await made.run.fromFlag(page(), flag);
    expect(said()).toEqual([
      "Not checked: something went wrong. See the Tulis log.",
    ]);
  });

  it("says so when the save can't be asked for", async () => {
    state.pick = 1;
    const made = chooser();
    made.save.mockRejectedValue(new Error("text from a repo"));
    await made.run.fromFlag(page(), flag);
    expect(said()).toEqual([
      "Not saved: something went wrong. See the Tulis log.",
    ]);
    expect(made.relearn).not.toHaveBeenCalled();
  });

  it("asks once when pressed twice", async () => {
    const made = chooser();
    const one = page();
    await Promise.all([
      made.run.fromFlag(one, flag),
      made.run.fromFlag(one, flag),
    ]);
    expect(made.list).toHaveBeenCalledTimes(1);
  });
});
