import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connect,
  createMessageReader,
  driveClicks,
  type ClickLimits,
  lookUntil,
  parseDrawn,
  stillSpot,
  undoKey,
  type Spot,
} from "./check-clicks.ts";
import {
  CLICK_CHECKS,
  CLICK_FIXED_TEXT,
  CLICK_TEXT,
  inLineEndings,
} from "./check-parts.ts";

/** Stands in for reads that fail while the window replaces its file. */
const reads = vi.hoisted(() => ({ failEverySecond: false, count: 0 }));

vi.mock("./check-run.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./check-run.ts")>();
  return {
    ...real,
    readSmallFile: (path: string) => {
      reads.count += 1;
      return reads.failEverySecond && reads.count % 2 === 1
        ? Promise.resolve(undefined)
        : real.readSmallFile(path);
    },
  };
});

function readAll(chunks: readonly Buffer[], maxBytes?: number) {
  const messages: string[] = [];
  const read = createMessageReader((text) => messages.push(text), maxBytes);
  const fits = chunks.map(read);
  return { messages, fits };
}

describe("createMessageReader", () => {
  it("joins the parts of a message", () => {
    const chunks = ["on", "e", "\0"].map((part) => Buffer.from(part));
    expect(readAll(chunks).messages).toEqual(["one"]);
  });

  it("cuts several messages in one chunk, and keeps an unfinished one", () => {
    const chunks = [Buffer.from("one\0two\0thr"), Buffer.from("ee\0")];
    expect(readAll(chunks).messages).toEqual(["one", "two", "three"]);
  });

  it("keeps a character cut in half whole", () => {
    const bytes = Buffer.from(`a${String.fromCodePoint(0xe9)}b\0`);
    const chunks = [bytes.subarray(0, 2), bytes.subarray(2)];
    expect(readAll(chunks).messages).toEqual([
      `a${String.fromCodePoint(0xe9)}b`,
    ]);
  });

  it("says when a message is too long", () => {
    const chunks = [
      Buffer.from("abcd\0"),
      Buffer.from("abc"),
      Buffer.from("de"),
    ];
    expect(readAll(chunks, 4)).toEqual({
      messages: ["abcd"],
      fits: [true, true, false],
    });
  });
});

interface Command {
  readonly id: number;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly sessionId?: string;
}

/** The far end of the pipe, standing in for VS Code. */
function fakeEnd(onCommand: (command: Command) => void = () => undefined) {
  const pipe = { commands: new PassThrough(), answers: new PassThrough() };
  const commands: Command[] = [];
  const read = createMessageReader((text) => {
    const command = JSON.parse(text) as Command;
    commands.push(command);
    onCommand(command);
  });
  pipe.commands.on("data", read);
  const say = (message: object): void => {
    pipe.answers.write(`${JSON.stringify(message)}\0`);
  };
  return { pipe, commands, say };
}

const connected = (end: ReturnType<typeof fakeEnd>, answerMs = 5000) =>
  connect(end.pipe, { answerMs, signal: new AbortController().signal });

const messageOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "answered",
    (error: unknown) => String(error),
  );

describe("connect", () => {
  it("matches each answer to its command by id", async () => {
    const end = fakeEnd();
    const { send } = connected(end);
    const first = send("A", { n: 1 });
    const second = send("B", {}, "s");
    await turn();
    expect(end.commands).toEqual([
      { id: 1, method: "A", params: { n: 1 } },
      { id: 2, method: "B", params: {}, sessionId: "s" },
    ]);
    end.say({ method: "An.event" });
    end.say({ id: 2, result: "b" });
    end.say({ id: 1, result: "a" });
    expect(await Promise.all([first, second])).toEqual(["a", "b"]);
  });

  it("rejects on an error answer", async () => {
    const end = fakeEnd(({ id }) => {
      end.say({ id, error: { message: "no such thing" } });
    });
    expect(await messageOf(connected(end).send("A"))).toContain(
      "A: no such thing",
    );
  });

  it("gives up on a command with no answer", async () => {
    const { send } = connected(fakeEnd(), 20);
    expect(await messageOf(send("A"))).toContain("No answer to A.");
  });

  it("rejects everything waiting when the pipe closes", async () => {
    const end = fakeEnd();
    const { send } = connected(end);
    const waiting = [messageOf(send("A")), messageOf(send("B"))];
    end.pipe.answers.destroy();
    for (const said of await Promise.all(waiting)) {
      expect(said).toContain("VS Code closed the pipe.");
    }
    expect(await messageOf(send("C"))).toContain("closed the pipe");
  });

  it("rejects everything waiting when the check is stopped", async () => {
    const stopper = new AbortController();
    const { pipe } = fakeEnd();
    const { send } = connect(pipe, { answerMs: 5000, signal: stopper.signal });
    const waiting = messageOf(send("A"));
    stopper.abort();
    expect(await waiting).toContain("you stopped the check");
  });
});

const waits = { signal: new AbortController().signal, pollMs: 1 };

/** Gives the looks in turn, and then the last one for good. */
function looks(spots: readonly Spot[]): () => Promise<Spot> {
  let at = 0;
  return () => {
    const spot = spots[Math.min(at, spots.length - 1)] ?? "missing";
    at += 1;
    return Promise.resolve(spot);
  };
}

describe("lookUntil", () => {
  it("looks again after a look that throws", async () => {
    let count = 0;
    const look = () => {
      count += 1;
      return count < 3
        ? Promise.reject(new Error("not yet"))
        : Promise.resolve(count);
    };
    expect(await lookUntil(look, () => true, 1000, waits)).toBe(3);
  });

  it("gives what it saw last, or why it saw nothing", async () => {
    const never = () => false;
    expect(await lookUntil(() => Promise.resolve(1), never, 5, waits)).toBe(1);
    const broken = () => Promise.reject(new Error("broken"));
    await expect(lookUntil(broken, never, 5, waits)).rejects.toThrow("broken");
  });

  it("ends at once when the check is stopped", async () => {
    const stopper = new AbortController();
    const waiting = lookUntil(
      () => Promise.resolve(1),
      () => false,
      60_000,
      { signal: stopper.signal, pollMs: 60_000 },
    );
    await turn();
    stopper.abort();
    await expect(waiting).rejects.toThrow("you stopped the check");
  });
});

describe("stillSpot", () => {
  const at = (x: number): Spot => ({ x, y: 1, session: "s" });

  it("waits until a point has stayed put", async () => {
    const moving = [at(1), at(2), at(2), "covered", at(3)] as const;
    const spot = await stillSpot("It", looks(moving), 1000, waits);
    expect(spot).toEqual(at(3));
  });

  it.each([
    ["missing", "It was not found."],
    ["covered", "It was covered by something else."],
  ] as const)("says when the point is %s", async (seen, said) => {
    await expect(stillSpot("It", looks([seen]), 5, waits)).rejects.toThrow(
      said,
    );
  });

  it("does not take a point that keeps moving", async () => {
    let x = 0;
    const look = () => Promise.resolve(at((x += 1)));
    await expect(stillSpot("It", look, 5, waits)).rejects.toThrow(
      "It kept moving.",
    );
  });
});

describe("undoKey", () => {
  it("is Command and Z with the editing command on macOS", () => {
    expect(undoKey("darwin")).toMatchObject([
      { type: "keyDown", key: "z", modifiers: 4, commands: ["undo"] },
      { type: "keyUp", key: "z", modifiers: 4 },
    ]);
  });

  it("is Control and Z alone on Linux", () => {
    const events = undoKey("linux");
    expect(events).toMatchObject([{ modifiers: 2 }, { modifiers: 2 }]);
    expect(events[0]).not.toHaveProperty("commands");
  });
});

describe("parseDrawn", () => {
  const box = { x: 1, y: 2, width: 3, height: 4 };

  it("keeps the sound marks and the word", () => {
    const marks = [{ ...box, background: "red" }, box, null];
    expect(parseDrawn({ marks, word: box })).toEqual({
      marks: [{ ...box, background: "red" }],
      word: box,
    });
  });

  it("is empty for anything else", () => {
    expect(parseDrawn("x")).toEqual({ marks: [], word: undefined });
  });
});

let temp: string;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "tulis-clicks-"));
  Object.assign(reads, { failEverySecond: false, count: 0 });
});

afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

const word = { x: 100, y: 52, width: 40, height: 15 };
const mark = { ...word, background: "rgb(1, 2, 3)" };

/** A window that answers as VS Code would, and reacts to the clicks. */
function fakeWindow(options: {
  applyWorks: boolean;
  /** The page's line ending, "\n" when left out. */
  eol?: string;
  /** What the page holds after Apply and after the undo key. */
  applied?: string;
  undone?: string;
  /** What moving the pointer over a thing does to the layout. */
  onMove?: (
    name: string,
    moves: number,
  ) => "shift" | "cover" | "new-frame" | "";
  /** The click's last event is refused. */
  failsRelease?: boolean;
}) {
  const { eol = "\n" } = options;
  // As VS Code does, the window says the ending that the page has now.
  const eolNow = (): string => (text.includes("\r\n") ? "\r\n" : "\n");
  const typed = inLineEndings(CLICK_TEXT, eol);
  let text = typed;
  let line = 0;
  let drawn = false;
  const clicked: string[] = [];
  /** Every press: what was under it, where and in which frame. */
  const presses: { name: string; y: number; session: string | undefined }[] =
    [];
  /** How far down a thing has moved, and what something else now covers. */
  const shifts = new Map<string, number>();
  const covered = new Set<string>();
  let panel = "session-panel";
  let moves = 0;
  const save = (): void => {
    writeFileSync(
      join(temp, "state.json"),
      JSON.stringify({ vscode: "1.2.3", line, text, eol: eolNow() }),
    );
  };
  save();
  // Each thing to click has its own place, so a click can be told apart.
  const places = ["Validate", "Tulis", "flag", "Apply", "heading"];
  const spotOf = (code: string) => {
    const name = code.includes('includes("Validate")')
      ? "Validate"
      : code.includes('includes("Tulis")')
        ? "Tulis"
        : code.includes(".evidence button.fix")
          ? "Apply"
          : code.includes('"button.flag"')
            ? "flag"
            : "heading";
    if (covered.has(name)) return "covered";
    return { x: places.indexOf(name), y: shifts.get(name) ?? 0 };
  };
  const react = (name: string): void => {
    clicked.push(name);
    if (name === "Validate") drawn = true;
    if (name === "flag") line = 4;
    if (name === "Apply" && options.applyWorks) {
      text = options.applied ?? inLineEndings(CLICK_FIXED_TEXT, eol);
      drawn = false;
    }
    save();
  };
  const evaluate = (code: string, sessionId: string | undefined): unknown => {
    if (code.includes('getElementById("active-frame")')) {
      if (sessionId !== panel) return null;
      return code.includes("querySelectorAll") ? ["e-mail"] : spotOf(code);
    }
    return code.includes("createRange")
      ? { marks: drawn ? [mark] : [], word }
      : spotOf(code);
  };
  const moved = (name: string): void => {
    moves += 1;
    const what = options.onMove?.(name, moves);
    if (what === "shift") shifts.set(name, (shifts.get(name) ?? 0) + 30);
    if (what === "cover") covered.add(name);
    if (what === "new-frame") panel = "session-other";
  };
  const end = fakeEnd(({ id, method, params, sessionId }) => {
    let result: unknown = {};
    const under = places[Number(params["x"])] ?? "";
    if (method === "Target.getTargets") {
      result = {
        targetInfos: [
          { targetId: "main", type: "page", url: "x/workbench.html" },
          { targetId: "other", type: "iframe", url: "vscode-webview://a" },
          { targetId: "panel", type: "iframe", url: "vscode-webview://b" },
        ],
      };
    } else if (method === "Target.attachToTarget") {
      result = { sessionId: `session-${String(params["targetId"])}` };
    } else if (method === "Runtime.evaluate") {
      const value = evaluate(String(params["expression"]), sessionId);
      result = { result: { value } };
    } else if (params["type"] === "mouseMoved") {
      moved(under);
    } else if (params["type"] === "mousePressed") {
      presses.push({ name: under, y: Number(params["y"]), session: sessionId });
    } else if (params["type"] === "mouseReleased") {
      if (options.failsRelease === true) {
        end.say({ id, error: { message: "gone" } });
        return;
      }
      // A press where the thing no longer is hits its neighbour.
      if (Number(params["y"]) === (shifts.get(under) ?? 0)) react(under);
    } else if (params["type"] === "keyDown") {
      text = options.undone ?? typed;
      drawn = true;
      save();
    }
    end.say({ id, result });
  });
  return { ...end, clicked, presses };
}

/** For steps that should work: a slow machine must not run out of time. */
const PLENTY = {
  answerMs: 5000,
  readyMs: 5000,
  validateMs: 5000,
  stepMs: 5000,
};

/**
 * For tests that wait until the time is up. Still long enough for several
 * looks on Windows, whose timers can take 16 ms.
 */
const SHORT = { answerMs: 500, readyMs: 500, validateMs: 400, stepMs: 400 };

function drive(
  end: ReturnType<typeof fakeEnd>,
  {
    limits = PLENTY,
    signal,
  }: { limits?: ClickLimits; signal?: AbortSignal } = {},
) {
  return driveClicks({
    pipe: end.pipe,
    stateFile: join(temp, "state.json"),
    stopFile: join(temp, "stop"),
    platform: "linux",
    signal: signal ?? new AbortController().signal,
    pollMs: 1,
    limits,
  });
}

describe("driveClicks", () => {
  it("passes each step in a window that works", async () => {
    const window = fakeWindow({ applyWorks: true });
    const { rows, vscode } = await drive(window);
    expect(rows).toEqual(
      CLICK_CHECKS.map((name) => ({ name, ok: true, detail: "" })),
    );
    expect(vscode).toBe("1.2.3");
    expect(window.clicked).toEqual([
      "Validate",
      "Tulis",
      "flag",
      "Apply",
      "heading",
    ]);
    expect(existsSync(join(temp, "stop"))).toBe(true);
  });

  it("fails the last two rows when Apply does nothing", async () => {
    const { rows } = await drive(fakeWindow({ applyWorks: false }), {
      limits: SHORT,
    });
    expect(rows.map((row) => row.ok)).toEqual([true, true, true, false, false]);
    expect(rows[4]?.detail).toBe("There was no fix to take back.");
  });

  it("passes each step on a page with CRLF line endings", async () => {
    const end = fakeWindow({ applyWorks: true, eol: "\r\n" });
    const { rows } = await drive(end);
    expect(rows.filter((row) => !row.ok)).toEqual([]);
    expect(rows).toHaveLength(CLICK_CHECKS.length);
  });

  it("sees that Apply did nothing to a CRLF page", async () => {
    const end = fakeWindow({ applyWorks: false, eol: "\r\n" });
    const { rows } = await drive(end, { limits: SHORT });
    expect(rows[4]?.detail).toBe("There was no fix to take back.");
  });

  it.each([
    ["the fix", { applied: CLICK_FIXED_TEXT }, 3],
    ["the undo", { undone: CLICK_TEXT }, 4],
  ])("fails when %s loses a CRLF page's endings", async (_why, lost, row) => {
    const options = { applyWorks: true, eol: "\r\n", ...lost };
    const { rows } = await drive(fakeWindow(options), { limits: SHORT });
    expect(rows[row]?.detail).toContain("The page reads");
  });

  const ALL = ["Validate", "Tulis", "flag", "Apply", "heading"];
  const pressed = (end: ReturnType<typeof fakeWindow>) =>
    end.presses.map(({ name }) => name);

  it("finds a thing again that moved as the pointer got there", async () => {
    // Each thing moves once, under the pointer.
    const seen = new Set<string>();
    const end = fakeWindow({
      applyWorks: true,
      onMove: (name) => {
        if (seen.has(name)) return "";
        seen.add(name);
        return "shift";
      },
    });
    const { rows } = await drive(end);
    expect(rows.filter((row) => !row.ok)).toEqual([]);
    expect(end.presses.map(({ name, y }) => [name, y])).toEqual(
      ALL.map((name) => [name, 30]),
    );
  });

  it.each([
    ["never stops moving", "shift", "The Validate button kept moving."],
    ["is covered once the pointer is there", "cover", "was covered"],
  ] as const)("never presses a thing that %s", async (_why, what, said) => {
    const end = fakeWindow({
      applyWorks: true,
      onMove: (name) => (name === "Validate" ? what : ""),
    });
    const { rows } = await drive(end, { limits: SHORT });
    expect(rows[0]?.ok).toBe(false);
    expect(rows[0]?.detail).toContain(said);
    expect(pressed(end)).not.toContain("Validate");
  });

  it("says it kept moving once the time is up", async () => {
    const end = fakeWindow({
      applyWorks: true,
      onMove: (name) => {
        if (name !== "Validate") return "";
        // The limit passes while the pointer is on its way.
        const until = Date.now() + SHORT.stepMs + 10;
        while (Date.now() < until);
        return "cover";
      },
    });
    const { rows } = await drive(end, { limits: SHORT });
    expect(rows[0]?.detail).toBe("The Validate button kept moving.");
    expect(pressed(end)).not.toContain("Validate");
  });

  it("presses in the frame that has the point now", async () => {
    const end = fakeWindow({
      applyWorks: true,
      onMove: (name) => (name === "flag" ? "new-frame" : ""),
    });
    const { rows } = await drive(end);
    expect(rows.filter((row) => !row.ok)).toEqual([]);
    const flag = end.presses.filter(({ name }) => name === "flag");
    expect(flag).toEqual([{ name: "flag", y: 0, session: "session-other" }]);
  });

  it("never clicks again once the button went down", async () => {
    const end = fakeWindow({ applyWorks: true, failsRelease: true });
    const { rows } = await drive(end, { limits: SHORT });
    expect(rows[0]?.detail).toContain("gone");
    expect(pressed(end).filter((name) => name === "Validate")).toHaveLength(1);
  });

  it("looks only at the spot between moving there and pressing", async () => {
    const window = fakeWindow({ applyWorks: true });
    const sent: string[] = [];
    const read = createMessageReader((text) => {
      const { method, params } = JSON.parse(text) as Command;
      if (method === "Runtime.evaluate") {
        sent.push(String(params["expression"]));
      }
      if (method === "Input.dispatchMouseEvent") {
        sent.push(String(params["type"]));
      }
    });
    window.pipe.commands.on("data", read);
    await drive(window);
    const moved = sent.indexOf("mouseMoved");
    const down = sent.indexOf("mousePressed");
    const between = sent.slice(moved + 1, down);
    expect(between).toHaveLength(1);
    expect(between[0]).toContain('includes("Validate")');
    // The highlights are read before the button is looked for.
    const first = sent.findIndex((code) => code.includes("createRange"));
    const button = sent.findIndex((code) =>
      code.includes('includes("Validate")'),
    );
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(button);
  });

  it("looks again when the window's file can't be read", async () => {
    // The first look of every step fails, and the next one works.
    reads.failEverySecond = true;
    const { rows } = await drive(fakeWindow({ applyWorks: true }));
    expect(rows.filter((row) => !row.ok)).toEqual([]);
    expect(rows).toHaveLength(CLICK_CHECKS.length);
  });

  it("fails every row, and still asks to close, when VS Code closes", async () => {
    const end = fakeEnd(() => {
      end.pipe.answers.destroy();
    });
    const { rows } = await drive(end, { limits: SHORT });
    expect(rows.map((row) => row.name)).toEqual([...CLICK_CHECKS]);
    expect(rows.every((row) => !row.ok && row.detail !== "")).toBe(true);
    expect(existsSync(join(temp, "stop"))).toBe(true);
  });

  it("waits for nothing once the check is stopped", async () => {
    const { rows } = await drive(fakeEnd(), {
      signal: AbortSignal.abort(),
    });
    expect(rows.every((row) => row.detail.includes("you stopped"))).toBe(true);
    expect(rows).toHaveLength(CLICK_CHECKS.length);
  });
});
