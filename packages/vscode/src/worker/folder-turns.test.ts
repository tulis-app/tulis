import { describe, expect, it } from "vitest";
import { createFolderTurns } from "./folder-turns.js";

const settled = { settled: () => Promise.resolve() };

/** Lets everything that is already waiting run. */
async function settle(): Promise<void> {
  await new Promise((done) => setImmediate(done));
}

function gate(): { until: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { until, release };
}

describe("the turns of a folder", () => {
  it("runs one piece of work at a time, in order", async () => {
    const turns = createFolderTurns(settled);
    const { until, release } = gate();
    const events: string[] = [];
    const first = turns.run("a", async () => {
      events.push("first in");
      await until;
      events.push("first out");
      return 1;
    });
    const second = turns.run("a", () => {
      events.push("second");
      return Promise.resolve(2);
    });
    await turns.run("b", () => Promise.resolve(events.push("other folder")));
    await settle();
    expect(events).toEqual(["first in", "other folder"]);
    release();
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(events).toEqual(["first in", "other folder", "first out", "second"]);
  });

  it("waits until the folder is learned", async () => {
    const { until, release } = gate();
    const asked: string[] = [];
    const turns = createFolderTurns({
      settled: (folder) => {
        asked.push(folder);
        return until;
      },
    });
    let ran = false;
    const work = turns.run("a", () => Promise.resolve((ran = true)));
    await settle();
    expect(ran).toBe(false);
    release();
    await work;
    expect(asked).toEqual(["a"]);
  });

  it("keeps the next work waiting for `after`, but not the result", async () => {
    const turns = createFolderTurns(settled);
    const { until, release } = gate();
    const seen: number[] = [];
    let next = false;
    await expect(
      turns.run(
        "a",
        () => Promise.resolve(3),
        async (result) => {
          seen.push(result);
          await until;
        },
      ),
    ).resolves.toBe(3);
    const second = turns.run("a", () => Promise.resolve((next = true)));
    await settle();
    expect(seen).toEqual([3]);
    expect(next).toBe(false);
    release();
    await second;
  });

  it("goes on after work or `after` fails", async () => {
    const turns = createFolderTurns(settled);
    const failing = turns.run("a", () => Promise.reject(new Error("work")));
    await expect(failing).rejects.toThrow("work");
    await turns.run(
      "a",
      () => Promise.resolve(1),
      () => Promise.reject(new Error("after")),
    );
    await expect(turns.run("a", () => Promise.resolve(2))).resolves.toBe(2);
  });
});

describe("work that runs alone", () => {
  it("runs after all earlier work, and before all later work", async () => {
    const turns = createFolderTurns(settled);
    const earlier = gate();
    const own = gate();
    const events: string[] = [];
    const note = (event: string) => () => {
      events.push(event);
      return Promise.resolve();
    };
    const first = turns.run("a", async () => {
      await earlier.until;
      events.push("earlier");
    });
    const alone = turns.alone(async () => {
      events.push("alone in");
      await own.until;
      events.push("alone out");
    });
    const later = turns.run("b", note("later"));
    await settle();
    expect(events).toEqual([]);
    earlier.release();
    await settle();
    expect(events).toEqual(["earlier", "alone in"]);
    own.release();
    await Promise.all([first, alone, later]);
    expect(events).toEqual(["earlier", "alone in", "alone out", "later"]);
  });

  it("runs one at a time, in order", async () => {
    const turns = createFolderTurns(settled);
    const { until, release } = gate();
    const events: string[] = [];
    const first = turns.alone(async () => {
      await until;
      events.push("first");
    });
    const second = turns.alone(() => Promise.resolve(events.push("second")));
    await settle();
    expect(events).toEqual([]);
    release();
    await Promise.all([first, second]);
    expect(events).toEqual(["first", "second"]);
  });

  it("does not stop later work when it fails", async () => {
    const turns = createFolderTurns(settled);
    const failed = turns.alone(() => Promise.reject(new Error("x")));
    await expect(failed).rejects.toThrow("x");
    await expect(turns.run("a", () => Promise.resolve(1))).resolves.toBe(1);
    await expect(turns.alone(() => Promise.resolve(2))).resolves.toBe(2);
  });
});
