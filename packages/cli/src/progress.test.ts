import { describe, expect, it } from "vitest";
import { createProgress, showHistoryStatus } from "./progress.js";

function makeStream(isTTY: boolean): {
  writes: string[];
  stream: { write(text: string): void; isTTY: boolean };
} {
  const writes: string[] = [];
  return {
    writes,
    stream: {
      isTTY,
      write(text) {
        writes.push(text);
      },
    },
  };
}

describe("createProgress", () => {
  it("writes nothing when the stream is not a TTY", () => {
    const { stream, writes } = makeStream(false);
    const progress = createProgress(stream);
    progress.report({ done: 1, total: 2 });
    progress.report({ done: 2, total: 2 });
    progress.done();
    expect(writes).toEqual([]);
  });

  it("rewrites one line in place and clears it at the end", () => {
    const { stream, writes } = makeStream(true);
    const progress = createProgress(stream, () => 0);
    progress.report({ done: 240, total: 1727 });
    expect(writes).toEqual([
      "\r" + "Reading your docs: 240 of 1,727" + "\u001b[K",
    ]);
    progress.done();
    expect(writes[1]).toBe("\r\u001b[K");
    progress.done();
    expect(writes).toHaveLength(2);
  });

  it("writes at most once per 100 ms, but always the final count", () => {
    const { stream, writes } = makeStream(true);
    let time = 1000;
    const progress = createProgress(stream, () => time);
    progress.report({ done: 1, total: 10 });
    time += 50;
    progress.report({ done: 2, total: 10 });
    expect(writes).toHaveLength(1);
    time += 50;
    progress.report({ done: 3, total: 10 });
    expect(writes).toHaveLength(2);
    time += 1;
    progress.report({ done: 10, total: 10 });
    expect(writes).toHaveLength(3);
    expect(writes[2]).toContain("Reading your docs: 10 of 10");
  });

  it("clears nothing when nothing was written", () => {
    const { stream, writes } = makeStream(true);
    createProgress(stream).done();
    expect(writes).toEqual([]);
  });
});

describe("showHistoryStatus", () => {
  it("writes nothing when the stream is not a TTY", () => {
    const { stream, writes } = makeStream(false);
    showHistoryStatus(stream)();
    expect(writes).toEqual([]);
  });

  it("shows the line and clears it on a TTY", () => {
    const { stream, writes } = makeStream(true);
    const clear = showHistoryStatus(stream);
    expect(writes).toEqual(["\rReading the history of edits\u001b[K"]);
    clear();
    expect(writes[1]).toBe("\r\u001b[K");
  });
});
