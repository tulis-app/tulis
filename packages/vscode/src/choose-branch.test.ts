import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBranchChooser,
  type BranchChooserOptions,
} from "./choose-branch.js";
import {
  informationMessages,
  openPage,
  quickPicks,
  reset,
  state,
  type FakeDocument,
} from "./test-support/vscode.js";
import { branchLabel, isNameable } from "./validate-text.js";

const FOLDER = resolve("docs");

beforeEach(() => {
  reset();
});

function chooser(
  names: string[],
  saved: Awaited<ReturnType<BranchChooserOptions["save"]>> = { kind: "saved" },
) {
  const options = {
    list: vi.fn<BranchChooserOptions["list"]>(() =>
      Promise.resolve({ kind: "branches", names }),
    ),
    save: vi.fn<BranchChooserOptions["save"]>(() => Promise.resolve(saved)),
    relearn: vi.fn<BranchChooserOptions["relearn"]>(),
    validate: vi.fn<BranchChooserOptions["validate"]>(),
  };
  const page = openPage("# A\n", resolve("docs/a.md"));
  // Asked for with the stand-in's page.
  const chooser: {
    choose(folder: string, asked: FakeDocument | undefined): Promise<void>;
  } = { choose: createBranchChooser(options) };
  return { ...options, page, choose: () => chooser.choose(FOLDER, page) };
}

const said = () => informationMessages.map(({ message }) => message);

describe("choosing a branch", () => {
  it("lists the branches under the question", async () => {
    await chooser(["main", "$(alert)x"]).choose();
    expect(quickPicks).toHaveLength(1);
    expect(quickPicks[0]?.options.title).toBe(
      "Which branch holds your published docs?",
    );
    expect(quickPicks[0]?.items.map(({ label }) => label)).toEqual([
      "main",
      "\\$(alert)x",
    ]);
  });

  it("does nothing when the list is closed", async () => {
    const run = chooser(["main"]);
    await run.choose();
    expect(run.save).not.toHaveBeenCalled();
    expect(said()).toEqual([]);
  });

  it("saves the real name, then learns and checks again", async () => {
    const name = `a${String.fromCodePoint(0x202e)}`;
    state.pick = 0;
    const run = chooser([name]);
    await run.choose();
    expect(run.save).toHaveBeenCalledWith({ folder: FOLDER, branch: name });
    expect(said()).toEqual([
      "Main branch set. Commit .tulis/config.yaml to share.",
    ]);
    expect(run.relearn).toHaveBeenCalledWith(FOLDER);
    expect(run.validate).toHaveBeenCalledWith(run.page);
    expect(run.relearn.mock.invocationCallOrder[0]).toBeLessThan(
      run.validate.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it.each([
    ["trunk", "Main branch set to trunk. Commit .tulis/config.yaml to share."],
    ["[x]", "Main branch set. Commit .tulis/config.yaml to share."],
    ["a".repeat(41), "Main branch set. Commit .tulis/config.yaml to share."],
  ])("says what was set for %s", async (name, message) => {
    state.pick = 0;
    await chooser([name]).choose();
    expect(said()).toEqual([message]);
  });

  it.each<[Parameters<typeof chooser>[1], string]>([
    [{ kind: "refused" }, "Not saved: couldn't change .tulis/config.yaml."],
    [
      { kind: "unsure" },
      "Couldn't tell if this was saved. Check .tulis/config.yaml.",
    ],
    [
      { kind: "failed", problem: "folder-gone", errorName: undefined },
      "Not saved: this folder was moved or deleted.",
    ],
  ])("says why nothing was set: %j", async (outcome, message) => {
    state.pick = 0;
    const run = chooser(["main"], outcome);
    await run.choose();
    expect(said()).toEqual([message]);
    expect(run.relearn).not.toHaveBeenCalled();
    expect(run.validate).not.toHaveBeenCalled();
  });

  it("says there are no branches", async () => {
    await chooser([]).choose();
    expect(said()).toEqual([
      "Not checked: this repo has no branches yet. Commit your docs first.",
    ]);
    expect(quickPicks).toEqual([]);
  });

  it("asks once when pressed twice", async () => {
    const run = chooser(["main"]);
    await Promise.all([run.choose(), run.choose()]);
    expect(run.list).toHaveBeenCalledTimes(1);
  });

  it("can be asked again after the list was closed", async () => {
    const run = chooser(["main"]);
    await run.choose();
    await run.choose();
    expect(quickPicks).toHaveLength(2);
  });

  it("says so when the branches can't be asked for", async () => {
    const run = chooser(["main"]);
    run.list.mockRejectedValue(new Error("text from a repo"));
    await run.choose();
    expect(said()).toEqual([
      "Not checked: something went wrong. See the Tulis log.",
    ]);
  });

  it("says so when the save can't be asked for", async () => {
    state.pick = 0;
    const run = chooser(["main"]);
    run.save.mockRejectedValue(new Error("text from a repo"));
    await run.choose();
    expect(said()).toEqual([
      "Not saved: something went wrong. See the Tulis log.",
    ]);
    expect(run.relearn).not.toHaveBeenCalled();
  });
});

describe("branchLabel", () => {
  it.each([0xad, 0x200b, 0x200c, 0x200d, 0x2060, 0x2064, 0xfeff, 0x09])(
    "treats %i as unseen",
    (code) => {
      const name = `a${String.fromCodePoint(code)}`;
      const shown = code.toString(16).toUpperCase().padStart(4, "0");
      expect(branchLabel(name)).toBe(`a<U+${shown}>`);
      expect(isNameable(name)).toBe(false);
    },
  );

  it("shows characters that can't be seen", () => {
    const codes = [0x202e, 0x2028, 0x2029, 0x200f];
    const name = codes.map((code) => String.fromCodePoint(code)).join("x");
    expect(branchLabel(name)).toBe("<U+202E>x<U+2028>x<U+2029>x<U+200F>");
  });

  it("shows each icon's name as written, also a moving one", () => {
    expect(branchLabel("$(alert)$(sync~spin)")).toBe(
      "\\$(alert)\\$(sync~spin)",
    );
  });

  it("leaves a dollar that draws no icon", () => {
    expect(branchLabel("$(a_b)$x")).toBe("$(a_b)$x");
  });
});
