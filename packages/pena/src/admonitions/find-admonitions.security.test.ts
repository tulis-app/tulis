import { expectLinearTime } from "@tulis/testkit";
import { describe, it } from "vitest";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { findAdmonitions } from "./find-admonitions.js";

/** Each run uses a fresh doc object so the per-doc cache is not hit. */
function timed(text: string): () => unknown {
  const doc = preparedDoc(text);
  return () => findAdmonitions({ ...doc });
}

// Alone on a Mac every size takes 0.0 to 2.6 ms, so every limit and the floor
// (10 ms; 60 ms for the many-lines test, 2.6 ms alone) are at least 20 times
// that, for a busy machine or a slow CI runner.
const limits = {
  slack: 4,
  floorMs: 10,
  smallLimitMs: 60,
  largeLimitMs: 150,
};

// These tests prepare docs of up to a few thousand blocks outside the timer.
describe("findAdmonitions is linear on hostile input", () => {
  it("many blockquote notes", () => {
    expectLinearTime({
      prepare: (size) => timed("> **Note:** Body\n\n".repeat(size)),
      probe: { size: 2000, limitMs: 60 },
      sizes: [250, 500, 1000],
      ...limits,
    });
  });

  it("one paragraph of many lines starting a tag with no end", () => {
    expectLinearTime({
      prepare: (size) =>
        // ">" filler makes a search that runs on past the line slow (many
        // near-matches of ">}}"), so a missing line or 1,000 character bound shows.
        timed(("{{< note " + ">".repeat(90) + "\n").repeat(size)),
      probe: { size: 1000, limitMs: 40 },
      sizes: [500, 1000, 2000],
      ...limits,
      floorMs: 60,
    });
  });

  it("one long line after an unfinished tag", () => {
    expectLinearTime({
      prepare: (size) => timed("{{< note " + "a".repeat(size)),
      probe: { size: 20000, limitMs: 60 },
      sizes: [20000, 80000, 200000],
      ...limits,
    });
  });

  it("an alert opener followed by many letters", () => {
    expectLinearTime({
      prepare: (size) => timed("> [!" + "a".repeat(size)),
      probe: { size: 10000, limitMs: 60 },
      sizes: [10000, 40000, 100000],
      ...limits,
    });
  });

  it("many older directive paragraphs with text", () => {
    expectLinearTime({
      prepare: (size) => timed(":::tip x\n\n".repeat(size)),
      probe: { size: 3000, limitMs: 80 },
      sizes: [500, 1000, 2000],
      ...limits,
    });
  });
});
