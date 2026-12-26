import { beforeEach, describe, expect, it } from "vitest";
import { createFolderNotices } from "./folder-notices.js";
import {
  executed,
  informationMessages,
  reset,
  state,
} from "./test-support/vscode.js";

beforeEach(() => {
  reset();
});

const few = { tooFewDocs: { found: 3, needed: 5 }, shallow: false };
const shallow = { tooFewDocs: undefined, shallow: true };
const settle = () => new Promise((done) => setImmediate(done));

const TOO_FEW = {
  message: "Tulis needs at least 5 docs to learn conventions and found 3.",
  buttons: ["Open House Style Report"],
};
const SHALLOW = {
  message: "Shallow clone: past edits can't be used, so flags are less sure.",
  buttons: [],
};

describe("what a learning adds", () => {
  it("says once for each folder that the docs are too few", () => {
    const say = createFolderNotices();
    say("a", few);
    say("a", few);
    say("b", few);
    expect(informationMessages).toEqual([TOO_FEW, TOO_FEW]);
    expect(executed).toEqual([]);
  });

  it("counts one doc", () => {
    createFolderNotices()("a", {
      tooFewDocs: { found: 0, needed: 1 },
      shallow: false,
    });
    expect(informationMessages[0]?.message).toBe(
      "Tulis needs at least 1 doc to learn conventions and found 0.",
    );
  });

  it("runs the report command when pressed", async () => {
    state.answer = "Open House Style Report";
    createFolderNotices()("a", few);
    await settle();
    expect(executed).toEqual([{ id: "tulis.openReport", args: [] }]);
  });

  it("says once that a clone is shallow, whatever the folders", () => {
    const say = createFolderNotices();
    say("a", shallow);
    say("a", shallow);
    say("b", shallow);
    expect(informationMessages).toEqual([SHALLOW]);
  });
});
