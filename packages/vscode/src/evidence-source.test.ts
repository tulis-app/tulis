import { describe, expect, it } from "vitest";
import { createEvidenceSource, type FindEvidence } from "./evidence-source.js";
import { moveFlags } from "./move-flags.js";
import { makeFlag } from "./test-support/flags.js";
import type { EvidenceExample, EvidenceSubject } from "./worker/messages.js";

type Outcome = Awaited<ReturnType<FindEvidence>>;

interface Search {
  readonly subject: EvidenceSubject;
  answer(outcome: Outcome): void;
  fail(): void;
}

function setUp() {
  const searches: Search[] = [];
  const source = createEvidenceSource(
    ({ subject }) =>
      new Promise((resolve, reject) => {
        searches.push({
          subject,
          answer: resolve,
          fail: () => {
            reject(new Error("no"));
          },
        });
      }),
  );
  let changes = 0;
  const subscription = source.onDidChange(() => {
    changes += 1;
  });
  return { source, searches, subscription, changes: () => changes };
}

/** Lets an answer that has been given reach the source. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

function request(hash: string) {
  const subject: EvidenceSubject = { kind: "template", hash };
  return { folder: "/repo", file: "/repo/page.md", subject };
}

const EXAMPLE: EvidenceExample = {
  file: "a.md",
  blob: "abc",
  line: 0,
  name: "a.md",
  folder: "",
  text: "x",
};
const FOUND: Outcome = { kind: "found", examples: [EXAMPLE] };

describe("the examples of a flag", () => {
  it("are being found until the answer comes, and are asked for once", async () => {
    const { source, searches, changes } = setUp();
    const first = request("a");
    expect(source.examples(first)).toBe("finding");
    expect(source.examples(first)).toBe("finding");
    expect(searches).toHaveLength(1);
    expect(changes()).toBe(0);
    searches[0]?.answer(FOUND);
    await settle();
    expect(changes()).toBe(1);
    expect(source.examples(first)).toEqual([EXAMPLE]);
    expect(searches).toHaveLength(1);
  });

  it("are asked for again for an equal subject of a new check", async () => {
    const { source, searches } = setUp();
    source.examples(request("a"));
    searches[0]?.answer(FOUND);
    await settle();
    expect(source.examples(request("a"))).toBe("finding");
    expect(searches).toHaveLength(2);
  });

  it("are kept for a flag that moved", async () => {
    const { source, searches } = setUp();
    const flag = makeFlag();
    const [moved] = moveFlags(
      [flag],
      [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: 0, character: 0 },
          },
          text: "\n",
        },
      ],
    );
    expect(moved).not.toBe(flag);
    const ask = (subject: EvidenceSubject) =>
      source.examples({ ...request("a"), subject });
    const before = flag.evidence?.subject;
    const after = moved?.evidence?.subject;
    if (before === undefined || after === undefined) throw new Error("None.");
    ask(before);
    searches[0]?.answer(FOUND);
    await settle();
    expect(ask(after)).toEqual([EXAMPLE]);
  });

  it.each<[string, (search: Search) => void]>([
    [
      "a failed search",
      (search) => {
        search.answer({
          kind: "failed",
          problem: "other",
          errorName: undefined,
        });
      },
    ],
    [
      "a stopped one",
      (search) => {
        search.answer({ kind: "stopped" });
      },
    ],
    [
      "no answer",
      (search) => {
        search.answer(undefined);
      },
    ],
    [
      "a rejected promise",
      (search) => {
        search.fail();
      },
    ],
  ])("have failed after %s", async (_, end) => {
    const { source, searches, changes } = setUp();
    const first = request("a");
    source.examples(first);
    const [search] = searches;
    if (search === undefined) throw new Error("No search.");
    end(search);
    await settle();
    expect(changes()).toBe(1);
    expect(source.examples(first)).toBe("failed");
    expect(searches).toHaveLength(1);
  });

  it("have failed when the search can't start", async () => {
    const source = createEvidenceSource(() => {
      throw new Error("no");
    });
    const first = request("a");
    expect(source.examples(first)).toBe("finding");
    await settle();
    expect(source.examples(first)).toBe("failed");
  });

  it("are searched one at a time, and only the last one asked for waits", async () => {
    const { source, searches } = setUp();
    const [a, b, c] = [request("a"), request("b"), request("c")];
    source.examples(a);
    expect(source.examples(b)).toBe("finding");
    expect(source.examples(c)).toBe("finding");
    expect(searches).toHaveLength(1);
    searches[0]?.answer(FOUND);
    await settle();
    expect(searches.map(({ subject }) => subject)).toEqual([
      a.subject,
      c.subject,
    ]);
    searches[1]?.answer(FOUND);
    await settle();
    expect(searches).toHaveLength(2);
    // The forgotten one starts anew.
    expect(source.examples(b)).toBe("finding");
    expect(searches).toHaveLength(3);
  });

  it("drop the waiting one when the running one is asked for again", async () => {
    const { source, searches } = setUp();
    const a = request("a");
    source.examples(a);
    source.examples(request("b"));
    source.examples(a);
    searches[0]?.answer(FOUND);
    await settle();
    expect(searches).toHaveLength(1);
  });

  it("make what a listener asks for wait behind the waiting one", async () => {
    const { source, searches } = setUp();
    const [a, b, c] = [request("a"), request("b"), request("c")];
    source.onDidChange(() => {
      source.examples(c);
    });
    source.examples(a);
    source.examples(b);
    searches[0]?.answer(FOUND);
    await settle();
    expect(searches.map(({ subject }) => subject)).toEqual([
      a.subject,
      b.subject,
    ]);
  });

  it("call no listener that has stopped listening", async () => {
    const { source, searches, subscription, changes } = setUp();
    source.examples(request("a"));
    subscription.dispose();
    searches[0]?.answer(FOUND);
    await settle();
    expect(changes()).toBe(0);
  });
});
