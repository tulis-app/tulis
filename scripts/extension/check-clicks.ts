// Clicks in a VS Code window from outside it, over the DevTools protocol on
// two file descriptors, and looks at what is drawn.
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CLICK_CHECKS,
  CLICK_TEXT,
  CLICK_WORD,
  inLineEndings,
  judgeApplied,
  judgeHighlight,
  judgeListed,
  judgeUndone,
  judgeWent,
  oneLine,
  parseClickState,
  type Box,
  type ClickState,
  type Drawn,
  type Judgement,
  type Mark,
  type Row,
} from "./check-parts.ts";
import { readSmallFile, type DebugPipe } from "./check-run.ts";

const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;

/**
 * Cuts a stream into its messages, each ended by a NUL byte. A message is
 * decoded only once it is whole, so a character split between two chunks
 * stays one. False when a message is too long to hold.
 */
export function createMessageReader(
  onMessage: (text: string) => void,
  maxBytes = MAX_MESSAGE_BYTES,
): (chunk: Buffer) => boolean {
  let pieces: Buffer[] = [];
  let length = 0;
  return (chunk) => {
    let start = 0;
    for (;;) {
      const end = chunk.indexOf(0, start);
      const piece = chunk.subarray(start, end === -1 ? chunk.length : end);
      length += piece.length;
      if (length > maxBytes) return false;
      pieces.push(piece);
      if (end === -1) return true;
      onMessage(Buffer.concat(pieces).toString("utf8"));
      pieces = [];
      length = 0;
      start = end + 1;
    }
  };
}

function partOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? Object.getOwnPropertyDescriptor(value, name)?.value
    : undefined;
}

function itemsOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

export interface Connection {
  /** Sends one command and gives back its answer's result. */
  readonly send: (
    method: string,
    params?: object,
    sessionId?: string,
  ) => Promise<unknown>;
}

export interface ConnectOptions {
  /** How long one command may go unanswered. */
  readonly answerMs: number;
  /** Fires when nothing more should be waited for. */
  readonly signal: AbortSignal;
}

const STOPPED = "VS Code closed, the time ran out, or you stopped the check.";

interface Waiting {
  readonly method: string;
  resolve(result: unknown): void;
  reject(error: Error): void;
}

export function connect(
  pipe: DebugPipe,
  { answerMs, signal }: ConnectOptions,
): Connection {
  const waiting = new Map<number, Waiting>();
  let last = 0;
  let broken: string | undefined;
  const end = (why: string): void => {
    broken ??= why;
    for (const command of waiting.values()) {
      command.reject(new Error(broken));
    }
  };
  const read = createMessageReader((text) => {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    const id = partOf(message, "id");
    if (typeof id !== "number") return;
    const command = waiting.get(id);
    if (command === undefined) return;
    const error = partOf(message, "error");
    if (error === undefined) command.resolve(partOf(message, "result"));
    else {
      const said = String(partOf(error, "message"));
      command.reject(new Error(`${command.method}: ${said}`));
    }
  });
  pipe.answers.on("data", (chunk: Buffer) => {
    if (!read(chunk)) end("VS Code sent a message that is too long.");
  });
  const closed = (): void => {
    end("VS Code closed the pipe.");
  };
  pipe.answers.on("close", closed);
  pipe.answers.on("end", closed);
  pipe.answers.on("error", closed);
  pipe.commands.on("error", closed);
  const stop = (): void => {
    end(STOPPED);
  };
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });

  return {
    send(method, params = {}, sessionId) {
      if (broken !== undefined) return Promise.reject(new Error(broken));
      last += 1;
      const id = last;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          command.reject(new Error(`No answer to ${method}.`));
        }, answerMs);
        const done = (): void => {
          clearTimeout(timer);
          waiting.delete(id);
        };
        const command: Waiting = {
          method,
          resolve(result) {
            done();
            resolve(result);
          },
          reject(error) {
            done();
            reject(error);
          },
        };
        waiting.set(id, command);
        pipe.commands.write(
          `${JSON.stringify({ id, method, params, sessionId })}\0`,
        );
      });
    },
  };
}

export interface Waits {
  readonly signal: AbortSignal;
  /** The pause between two looks. */
  readonly pollMs: number;
}

/**
 * Looks until `good` is true of what was seen or the time is up, and returns
 * what was seen last. A look that throws is tried again: the window may not
 * be there yet.
 */
export async function lookUntil<T>(
  look: () => Promise<T>,
  good: (seen: T) => boolean,
  limitMs: number,
  { signal, pollMs }: Waits,
): Promise<T> {
  const deadline = Date.now() + limitMs;
  let last: { readonly seen: T } | undefined;
  let failure: unknown;
  for (;;) {
    if (signal.aborted) throw new Error(STOPPED);
    try {
      const seen = await look();
      if (good(seen)) return seen;
      last = { seen };
    } catch (error) {
      failure = error;
    }
    if (Date.now() >= deadline) break;
    // Ends early when the signal fires; the next turn says why.
    await sleep(pollMs, undefined, { signal }).catch(() => undefined);
  }
  if (last !== undefined) return last.seen;
  throw failure;
}

/** A point to click, or why there is none. */
export type Spot =
  | { readonly x: number; readonly y: number; readonly session: string }
  | "missing"
  | "covered";

/** How many looks in a row must give the same point before it is clicked. */
const STILL_LOOKS = 4;

/**
 * Waits until the point stops moving: the window's layout keeps changing for
 * a while, and a click must not land on a neighbour.
 */
export async function stillSpot(
  what: string,
  look: () => Promise<Spot>,
  limitMs: number,
  waits: Waits,
): Promise<Exclude<Spot, string>> {
  let before = "";
  let same = 0;
  const spot = await lookUntil(
    look,
    (seen) => {
      const now = typeof seen === "string" ? "" : JSON.stringify(seen);
      same = now !== "" && now === before ? same + 1 : 1;
      before = now;
      return now !== "" && same >= STILL_LOOKS;
    },
    limitMs,
    waits,
  );
  if (spot === "missing") throw new Error(`${what} was not found.`);
  if (spot === "covered") {
    throw new Error(`${what} was covered by something else.`);
  }
  if (same < STILL_LOOKS) throw new Error(`${what} kept moving.`);
  return spot;
}

// Run inside the window. `spot` gives the middle of an element, but only when
// a click there would reach it.
const SPOT = `const spot = (e, doc, left, top) => {
  if (!e) return "missing";
  const r = e.getBoundingClientRect();
  const x = r.x + r.width / 2;
  const y = r.y + r.height / 2;
  const hit = doc.elementFromPoint(x, y);
  if (r.width === 0 || !hit || !e.contains(hit)) return "covered";
  return { x: left + x, y: top + y };
};`;

function labelledSpot(selector: string, name: string): string {
  return `${SPOT}
const found = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
  (e) => (e.getAttribute("aria-label") ?? "").includes(${JSON.stringify(name)}),
);
return spot(found, document, 0, 0);`;
}

/**
 * The text of the line of the page holding these words. The editor draws
 * spaces as another character.
 */
function lineSpot(words: string): string {
  return `${SPOT}
const line = [...document.querySelectorAll(".monaco-editor .view-lines .view-line")].find(
  (e) => e.textContent.replaceAll("\\u00a0", " ").includes(${JSON.stringify(words)}),
);
return spot(line?.firstElementChild, document, 0, 0);`;
}

// The highlights, and the box of the word itself, which may be split over
// several pieces of text.
const DRAWN = `const box = (r) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
const marks = [...document.querySelectorAll(".monaco-editor .view-overlays .cdr")]
  .filter((e) => e.className.includes("TextEditorDecorationType"))
  .map((e) => ({ ...box(e.getBoundingClientRect()), background: getComputedStyle(e).backgroundColor }));
const wanted = ${JSON.stringify(CLICK_WORD)};
let word = null;
for (const line of document.querySelectorAll(".monaco-editor .view-lines .view-line")) {
  const start = line.textContent.indexOf(wanted);
  if (start === -1) continue;
  const range = document.createRange();
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let before = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const after = before + node.length;
    if (before <= start && start < after) range.setStart(node, start - before);
    if (before < start + wanted.length && start + wanted.length <= after) {
      range.setEnd(node, start + wanted.length - before);
    }
    before = after;
  }
  word = box(range.getBoundingClientRect());
  break;
}
return { marks, word };`;

/** Run in a webview's frame: `code` sees the panel's page, when it is ours. */
function inPanelPage(code: string): string {
  return `const frame = document.getElementById("active-frame");
const page = frame?.contentDocument;
if (!page?.querySelector("#panel")) return null;
const at = frame.getBoundingClientRect();
${code}`;
}

const FLAGS = inPanelPage(
  `return [...page.querySelectorAll("button.flag")].map((e) => e.textContent);`,
);

function panelSpot(selector: string): string {
  return inPanelPage(`${SPOT}
return spot(page.querySelector(${JSON.stringify(selector)}), page, at.x, at.y);`);
}

function asBox(value: unknown): Box | undefined {
  const [x, y, width, height] = ["x", "y", "width", "height"].map((name) =>
    partOf(value, name),
  );
  return typeof x === "number" &&
    typeof y === "number" &&
    typeof width === "number" &&
    typeof height === "number"
    ? { x, y, width, height }
    : undefined;
}

export function parseDrawn(value: unknown): Drawn {
  const marks = itemsOf(partOf(value, "marks")).flatMap((item): Mark[] => {
    const box = asBox(item);
    const background = partOf(item, "background");
    return box === undefined || typeof background !== "string"
      ? []
      : [{ ...box, background }];
  });
  return { marks, word: asBox(partOf(value, "word")) };
}

function asSpot(value: unknown, session: string): Spot {
  const x = partOf(value, "x");
  const y = partOf(value, "y");
  if (typeof x === "number" && typeof y === "number") {
    return { x, y, session };
  }
  return value === "covered" ? "covered" : "missing";
}

type Point = Exclude<Spot, string>;

function isSameSpot(seen: Spot, spot: Point): boolean {
  return (
    typeof seen !== "string" &&
    seen.x === spot.x &&
    seen.y === spot.y &&
    seen.session === spot.session
  );
}

/** The parts of one VS Code window that are looked at and clicked. */
function windowOver({ send }: Connection) {
  const sessions = new Map<string, string>();

  async function sessionOf(targetId: string): Promise<string> {
    const known = sessions.get(targetId);
    if (known !== undefined) return known;
    const answer = await send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const session = partOf(answer, "sessionId");
    if (typeof session !== "string") {
      throw new Error("VS Code gave no session.");
    }
    sessions.set(targetId, session);
    return session;
  }

  async function targets(
    wanted: (type: string, url: string) => boolean,
  ): Promise<string[]> {
    // An empty filter entry lists every kind of target.
    const answer = await send("Target.getTargets", { filter: [{}] });
    return itemsOf(partOf(answer, "targetInfos")).flatMap((info) => {
      const id = partOf(info, "targetId");
      const type = String(partOf(info, "type"));
      const url = String(partOf(info, "url"));
      return typeof id === "string" && wanted(type, url) ? [id] : [];
    });
  }

  async function run(session: string, body: string): Promise<unknown> {
    const answer = await send(
      "Runtime.evaluate",
      { expression: `(() => {${body}})()`, returnByValue: true },
      session,
    );
    const thrown = partOf(answer, "exceptionDetails");
    if (thrown !== undefined) {
      const said = partOf(partOf(thrown, "exception"), "description");
      throw new Error(`The window could not be read: ${String(said)}`);
    }
    return partOf(partOf(answer, "result"), "value");
  }

  async function main(): Promise<string> {
    const [id] = await targets(
      (type, url) => type === "page" && url.includes("workbench"),
    );
    if (id === undefined) throw new Error("No VS Code window was found.");
    return sessionOf(id);
  }

  /** What `body` gives in the panel's frame, or undefined with no panel. */
  async function inPanel(
    body: string,
  ): Promise<{ session: string; value: unknown } | undefined> {
    const frames = await targets(
      (type, url) => type === "iframe" && url.startsWith("vscode-webview://"),
    );
    for (const id of frames) {
      const session = await sessionOf(id);
      const value = await run(session, body);
      if (value !== null && value !== undefined) return { session, value };
    }
    return undefined;
  }

  async function mouse(type: string, button: string, spot: Point) {
    const { x, y, session } = spot;
    await send(
      "Input.dispatchMouseEvent",
      { type, x, y, button, clickCount: 1 },
      session,
    );
  }

  return {
    send,
    main,
    async runMain(body: string): Promise<unknown> {
      return run(await main(), body);
    },
    async mainSpot(body: string): Promise<Spot> {
      const session = await main();
      return asSpot(await run(session, body), session);
    },
    async panelSpot(body: string): Promise<Spot> {
      const found = await inPanel(body);
      return found === undefined
        ? "missing"
        : asSpot(found.value, found.session);
    },
    async flags(): Promise<string[] | undefined> {
      const found = await inPanel(FLAGS);
      return found === undefined ? undefined : itemsOf(found.value).map(String);
    },
    /** Puts the pointer there, with no button down. */
    async move(spot: Point): Promise<void> {
      await mouse("mouseMoved", "none", spot);
    },
    /** One click where the pointer was put. */
    async press(spot: Point): Promise<void> {
      await mouse("mousePressed", "left", spot);
      await mouse("mouseReleased", "left", spot);
    },
  };
}

/** The key events of the system's undo shortcut. */
export function undoKey(platform: NodeJS.Platform): object[] {
  const mac = platform === "darwin";
  const key = {
    key: "z",
    code: "KeyZ",
    windowsVirtualKeyCode: 90,
    // Command on macOS, Control elsewhere.
    modifiers: mac ? 4 : 2,
  };
  return [
    // macOS undoes through an editing command, which must be named.
    { ...key, type: "keyDown", ...(mac ? { commands: ["undo"] } : {}) },
    { ...key, type: "keyUp" },
  ];
}

export interface ClickLimits {
  readonly answerMs: number;
  /** For the window to be found, and again for it to say it is ready, which can wait GIT_WAIT_MS for git. */
  readonly readyMs: number;
  /** For Validate, which learns from the repo first. */
  readonly validateMs: number;
  /** For each other wait. */
  readonly stepMs: number;
}

const LIMITS: ClickLimits = {
  answerMs: 10_000,
  readyMs: 45_000,
  validateMs: 45_000,
  stepMs: 15_000,
};

export interface ClickOptions {
  readonly pipe: DebugPipe;
  /** Written by the window; see check-click-window.ts. */
  readonly stateFile: string;
  /** Writing it tells the window to close. */
  readonly stopFile: string;
  readonly platform: NodeJS.Platform;
  /** Fires when you stop the check, time runs out or VS Code closes. */
  readonly signal: AbortSignal;
  readonly pollMs?: number;
  readonly limits?: ClickLimits;
}

export interface ClickResult {
  readonly rows: readonly Row[];
  /** The version the window gave, when it got that far. */
  readonly vscode: string | undefined;
}

/**
 * Uses the window as a writer would and reports one row for each step. It
 * never throws, and always tells the window to close.
 */
export async function driveClicks(options: ClickOptions): Promise<ClickResult> {
  const { pipe, stateFile, stopFile, platform, signal } = options;
  const limits = options.limits ?? LIMITS;
  const waits: Waits = { signal, pollMs: options.pollMs ?? 150 };
  const window = windowOver(
    connect(pipe, { answerMs: limits.answerMs, signal }),
  );
  let vscode: string | undefined;
  // What the page had at first: a step that changes it must not pass.
  let pageEol = "\n";

  async function state(): Promise<ClickState> {
    const text = await readSmallFile(stateFile);
    const found = text === undefined ? undefined : parseClickState(text);
    if (found === undefined) {
      throw new Error("The window did not say what the page holds.");
    }
    vscode = found.vscode;
    return found;
  }

  /** On Windows a look can fail while the window puts a new file in place. */
  function soundState(limitMs = limits.stepMs): Promise<ClickState> {
    return lookUntil(state, () => true, limitMs, waits);
  }

  const drawn = async (): Promise<Drawn> =>
    parseDrawn(await window.runMain(DRAWN));

  /** The window may not be ready to be looked at. */
  const soundDrawn = (): Promise<Drawn> =>
    lookUntil(drawn, () => true, limits.stepMs, waits);

  /** Looks until the judge is satisfied, and gives its last word. */
  async function judgedWhen(
    look: () => Promise<Judgement>,
    limitMs = limits.stepMs,
  ): Promise<Judgement> {
    return lookUntil(look, ({ ok }) => ok, limitMs, waits);
  }

  /**
   * Clicks once, on a point that is still the same after the pointer got
   * there: the layout can change at any moment, and a click must not land on a
   * neighbour. A click is never repeated, which could hide a fault.
   */
  async function clickOn(what: string, look: () => Promise<Spot>) {
    const deadline = Date.now() + limits.stepMs;
    for (;;) {
      const left = Math.max(0, deadline - Date.now());
      const spot = await stillSpot(what, look, left, waits);
      await window.move(spot);
      // A look that fails is not the same point either.
      const seen = await look().catch((): Spot => "missing");
      if (isSameSpot(seen, spot)) {
        await window.press(spot);
        return;
      }
      if (Date.now() >= deadline) throw new Error(`${what} kept moving.`);
    }
  }

  let ready: Promise<unknown> | undefined;
  async function prepare(): Promise<void> {
    ready ??= (async () => {
      const session = await lookUntil(
        window.main,
        () => true,
        limits.readyMs,
        waits,
      );
      // The window then acts as if it has the keyboard, even behind others.
      await window.send(
        "Emulation.setFocusEmulationEnabled",
        { enabled: true },
        session,
      );
      pageEol = (await soundState(limits.readyMs)).eol;
    })();
    await ready;
  }

  async function validates(): Promise<Judgement> {
    const button = labelledSpot(".editor-actions a.action-label", "Validate");
    // Looked at first, so that nothing slow comes before the press.
    const before = (await soundDrawn()).marks;
    await clickOn("The Validate button", () => window.mainSpot(button));
    return judgedWhen(
      async () => judgeHighlight({ before, after: await drawn() }),
      limits.validateMs,
    );
  }

  async function lists(): Promise<Judgement> {
    const icon = labelledSpot(".activitybar a.action-label", "Tulis");
    await clickOn("The Tulis icon", () => window.mainSpot(icon));
    return judgedWhen(async () => judgeListed(await window.flags()));
  }

  async function goes(): Promise<Judgement> {
    const from = (await soundState()).line;
    await clickOn("The flag in the panel", () =>
      window.panelSpot(panelSpot("button.flag")),
    );
    return judgedWhen(async () =>
      judgeWent({ from, to: (await state()).line }),
    );
  }

  async function applies(): Promise<Judgement> {
    // The button above the list that reviews all fixes has this class too.
    await clickOn("The Apply button", () =>
      window.panelSpot(panelSpot(".evidence button.fix")),
    );
    return judgedWhen(async () => {
      const { text } = await state();
      const { marks } = await drawn();
      return judgeApplied({ text, eol: pageEol, marks });
    });
  }

  async function undoes(): Promise<Judgement> {
    const applied =
      (await soundState()).text !== inLineEndings(CLICK_TEXT, pageEol);
    const look = async (): Promise<Judgement> => {
      const { text } = await state();
      return judgeUndone({
        applied,
        text,
        eol: pageEol,
        drawn: await drawn(),
      });
    };
    if (!applied) return lookUntil(look, () => true, limits.stepMs, waits);
    // The keyboard is still in the panel: click back into the page.
    await clickOn("The page's heading", () =>
      window.mainSpot(lineSpot("Before you begin")),
    );
    const session = await window.main();
    for (const event of undoKey(platform)) {
      await window.send("Input.dispatchKeyEvent", event, session);
    }
    return judgedWhen(look);
  }

  const steps = [validates, lists, goes, applies, undoes];
  const rows: Row[] = [];
  try {
    for (const [index, name] of CLICK_CHECKS.entries()) {
      try {
        await prepare();
        const step = steps[index];
        if (step !== undefined) rows.push({ name, ...(await step()) });
      } catch (error) {
        const said = error instanceof Error ? error.message : String(error);
        rows.push({ name, ok: false, detail: oneLine(said) });
      }
    }
  } finally {
    // The folder is gone when the check is already cleaning up.
    await writeFile(stopFile, "").catch(() => undefined);
  }
  return { rows, vscode };
}
