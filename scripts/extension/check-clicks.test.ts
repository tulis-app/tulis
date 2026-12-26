import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connect,
  createMessageReader,
  driveClicks,
  lookUntil,
  parseDrawn,
  stillSpot,
  undoKey,
  type Spot,
} from "./check-clicks.ts";
import { CLICK_CHECKS, CLICK_FIXED_TEXT, CLICK_TEXT } from "./check-parts.ts";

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
});

afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

const word = { x: 100, y: 52, width: 40, height: 15 };
const mark = { ...word, background: "rgb(1, 2, 3)" };

/** A window that answers as VS Code would, and reacts to the clicks. */
function fakeWindow(options: { applyWorks: boolean }) {
  let text = CLICK_TEXT;
  let line = 0;
  let drawn = false;
  const clicked: string[] = [];
  const save = (): void => {
    writeFileSync(
      join(temp, "state.json"),
      JSON.stringify({ vscode: "1.2.3", line, text }),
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
    return { x: places.indexOf(name), y: 0 };
  };
  const react = (name: string): void => {
    clicked.push(name);
    if (name === "Validate") drawn = true;
    if (name === "flag") line = 4;
    if (name === "Apply" && options.applyWorks) {
      text = CLICK_FIXED_TEXT;
      drawn = false;
    }
    save();
  };
  const evaluate = (code: string, sessionId: string | undefined): unknown => {
    if (code.includes('getElementById("active-frame")')) {
      if (sessionId !== "session-panel") return null;
      return code.includes("querySelectorAll") ? ["e-mail"] : spotOf(code);
    }
    return code.includes("createRange")
      ? { marks: drawn ? [mark] : [], word }
      : spotOf(code);
  };
  const end = fakeEnd(({ id, method, params, sessionId }) => {
    let result: unknown = {};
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
    } else if (params["type"] === "mouseReleased") {
      react(places[Number(params["x"])] ?? "");
    } else if (params["type"] === "keyDown") {
      text = CLICK_TEXT;
      drawn = true;
      save();
    }
    end.say({ id, result });
  });
  return { ...end, clicked };
}

const limits = { answerMs: 500, readyMs: 500, validateMs: 50, stepMs: 50 };

function drive(end: ReturnType<typeof fakeEnd>, signal?: AbortSignal) {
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
    const { rows } = await drive(fakeWindow({ applyWorks: false }));
    expect(rows.map((row) => row.ok)).toEqual([true, true, true, false, false]);
    expect(rows[4]?.detail).toBe("There was no fix to take back.");
  });

  it("fails every row, and still asks to close, when VS Code closes", async () => {
    const end = fakeEnd(() => {
      end.pipe.answers.destroy();
    });
    const { rows } = await drive(end);
    expect(rows.map((row) => row.name)).toEqual([...CLICK_CHECKS]);
    expect(rows.every((row) => !row.ok && row.detail !== "")).toBe(true);
    expect(existsSync(join(temp, "stop"))).toBe(true);
  });

  it("waits for nothing once the check is stopped", async () => {
    const { rows } = await drive(fakeEnd(), AbortSignal.abort());
    expect(rows.every((row) => row.detail.includes("you stopped"))).toBe(true);
    expect(rows).toHaveLength(CLICK_CHECKS.length);
  });
});
