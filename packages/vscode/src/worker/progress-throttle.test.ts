import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { throttleProgress, type Progress } from "./progress-throttle.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["performance"] });
});

afterEach(() => {
  vi.useRealTimers();
});

function throttled() {
  const sent: Progress[] = [];
  const report = throttleProgress((progress) => sent.push(progress));
  return {
    sent,
    dones: () => sent.map(({ done }) => done),
    call: (done: number, total: number, after = 0) => {
      vi.advanceTimersByTime(after);
      report({ done, total });
    },
  };
}

describe("throttleProgress", () => {
  it("passes the first at once, about four a second, and the last", () => {
    const { dones, call } = throttled();
    for (let done = 0; done <= 1_000; done += 1) call(done, 1_000, 2);
    expect(dones()).toEqual([0, 125, 250, 375, 500, 625, 750, 875, 1_000]);
  });

  it("waits out the whole pause", () => {
    const { dones, call } = throttled();
    call(0, 9);
    call(1, 9, 249);
    call(2, 9, 1);
    call(3, 9, 100);
    expect(dones()).toEqual([0, 2]);
    call(9, 9);
    expect(dones()).toEqual([0, 2, 9]);
  });

  it.each([2_536, 0])("sends nothing for a saved index of %s", (total) => {
    const { sent, call } = throttled();
    call(total, total);
    expect(sent).toEqual([]);
  });
});
