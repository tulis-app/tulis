import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { TestRepo } from "@tulis/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./run-cli.js";
import { sakuraText } from "./sakura.js";
import { capture, repoWithDocs } from "./test-support.js";

const ESC = String.fromCodePoint(0x1b);
const PIPE = { isTTY: false, write: () => undefined };
const TERMINAL = { isTTY: true, write: () => undefined };

/** The approved picture and verse. */
const TEXT = `            .o& %%&&&%@@.&
       **&%&& @&%@% @@@@@*@&@&&
    *. @%@& %@*&@@@*@%@&@@@@@*@&*&             __/\\_/\\__
  &o &%&@&%&%@@&@@@%@*@*&@%*@&&*@.*   '      /'  .  '  '\\
 *&@ %%&%%&@@&@&&@&&*&*&&@@%*@& @@o*       /'  :   .  :  '\\
  &o@@@%&@%%@@*&@@ &@&@@@ @%%&&@**       /' /\\/'\\/\\/\\/'\\/\\ '\\
    .*@@%% %@@@@@%%@%***@&&@@ o       ./'                   '\\
   *&@%&*.    \\\\   | /  _/.&@&*      /'                       '\\
  .*@&*   .    \\\\  |/ _/   *&*.    /'                           '\\
    '*.         \\\\ |//  '   '*   /'                               '\\
        '        \\   /     '   /'                                   '\\
_________________|  |_________________________.-.*__________________________
   ------      --|  | --.---        ---   ---(###)   ---   -*       ------
     ~~.       ~/  /      ~~  .~~    ~~~     _)#(_        ~~~~~~     ~~~~~~
 ---        ----|  |  --        --      --- /     \\         ----    .---
  ~~   ~~  .   ~|  |      ~.~~      ~~   ~ / |===| \\ ~~~~~~      ~~~~~~
---         ----|  \\ --     ----  .------  \\_|[_]|_/    ---   *    --   --
   ~~~*       ~~|   |  ~~.        ~~~      ~ |===|  ~~~~~~      ~~~   ~~~~
    ----   --- /    \\---       ' --   ---    |   |      --         ----
_.-'"'-.__.-"_/  /\\  \\______________________ |   | _________________________
         *                  *                |   |        .
                    *              .        /_____\\

    Bunga Sakura gugur di ujana,
    Kelopaknya merantau di tanah bumi,
    Menanti kepulangan si sang wira,
    Sang dewi pula setia menanti.

    - Khairul Amirin
`;

const folders: string[] = [];
const repos: TestRepo[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
  for (const repo of repos.splice(0)) repo.cleanup();
});

/** A folder that is in no git repo. */
function emptyFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "tulis-sakura-"));
  folders.push(folder);
  return folder;
}

describe("sakuraText", () => {
  it("is exactly the picture and the verse without colour", () => {
    expect(sakuraText(PIPE, {})).toBe(TEXT);
    for (const env of [{ NO_COLOR: "1" }, { CI: "1" }, { TERM: "dumb" }]) {
      expect(sakuraText(TERMINAL, env)).toBe(TEXT);
    }
    expect(sakuraText(TERMINAL, { GITHUB_ACTIONS: "true" })).toBe(TEXT);
  });

  it("is plain ASCII, at most 80 characters wide, with no trailing spaces", () => {
    for (const line of sakuraText(PIPE, {}).split("\n")) {
      expect(line).toMatch(/^[ -~]{0,80}$/);
      expect(line).not.toMatch(/ $/);
    }
  });

  it("reads the same with the colour codes removed", () => {
    const painted = sakuraText(TERMINAL, {});
    expect(painted).toContain(`${ESC}[38;5;218m`);
    expect(stripVTControlCharacters(painted)).toBe(TEXT);
  });

  it("paints each part in its colour, and the snow not at all", () => {
    const rows = sakuraText(TERMINAL, {}).split("\n");
    const paint = (colour: number, text: string): string =>
      `${ESC}[38;5;${String(colour)}m${text}${ESC}[39m`;
    /** What a row holds, one part for each run of a colour. */
    const parts = (row: number, from: number): string[] =>
      (rows[row] ?? "").split(`${ESC}[39m`).slice(from);
    // The snow comes after the last blossom of these two rows, with no code.
    expect(parts(2, -1)).toEqual(["             __/\\_/\\__"]);
    expect(parts(3, -1)).toEqual(["      /'  .  '  '\\"]);
    expect(rows[6]).toContain(paint(111, "/'"));
    expect(rows[11]).toBe(
      [
        paint(107, "_________________"),
        paint(137, "|"),
        "  ",
        paint(137, "|"),
        paint(107, "_________________________"),
        paint(250, ".-."),
        paint(218, "*"),
        paint(107, "__________________________"),
      ].join(""),
    );
    expect(rows[15]).toContain(paint(73, "~~"));
    expect(rows[15]).toContain(paint(179, "==="));
    expect(rows[21]).toContain(paint(167, "/_____\\"));
    expect(rows[0]).toContain(paint(224, "&"));
  });

  it("gives each colour to as many characters as in the approved picture", () => {
    const counts = new Map<number, number>();
    const run = new RegExp(`${ESC}\\[38;5;(\\d+)m([^${ESC}]*)`, "g");
    for (const [, colour, text = ""] of sakuraText(TERMINAL, {}).matchAll(
      run,
    )) {
      const count = text.replaceAll(" ", "").length;
      const key = Number(colour);
      counts.set(key, (counts.get(key) ?? 0) + count);
    }
    const expected: readonly (readonly [number, number])[] = [
      [111, 20], // mountain
      [107, 127], // shores
      [73, 166], // water
      [137, 41], // trunk
      [218, 179], // blossom
      [224, 54], // pale blossom
      [250, 9], // hair
      [167, 31], // kimono
      [179, 9], // sash
    ];
    expect(counts).toEqual(new Map(expected));
  });

  it("puts the verse in italic and the name under it not", () => {
    const painted = sakuraText(TERMINAL, {});
    expect(painted).toContain(
      `    ${ESC}[3mBunga Sakura gugur di ujana,${ESC}[23m\n`,
    );
    expect(painted.split(`${ESC}[3m`)).toHaveLength(5);
    expect(painted.endsWith("\n    - Khairul Amirin\n")).toBe(true);
  });
});

describe("tulis sakura", () => {
  it.each(["sakura", "Sakura", "SAKURA", "sAkUrA"])(
    "answers %s outside a repo and writes nothing",
    async (word) => {
      const folder = emptyFolder();
      // No PATH, so git could not be run even if it were asked for.
      const run = capture(folder, { env: { PATH: "" } });
      expect(await runCli([word], run.io)).toBe(0);
      expect(run.stdout()).toBe(TEXT);
      expect(run.stderr()).toBe("");
      expect(readdirSync(folder)).toEqual([]);
    },
  );

  it("works in a repo, leaving it as it was", { timeout: 30_000 }, async () => {
    const repo = await repoWithDocs();
    repos.push(repo);
    const listed = (): string[] =>
      readdirSync(repo.dir, { recursive: true, encoding: "utf8" }).sort();
    const before = listed();
    const run = capture(repo.dir);
    expect(await runCli(["sakura"], run.io)).toBe(0);
    expect(run.stdout()).toBe(TEXT);
    // The stats and the cache live under .git, which is listed too.
    expect(listed()).toEqual(before);
  });

  it("answers in a folder that was deleted", async () => {
    // The current folder is "" when it can't be read.
    const run = capture("");
    expect(await runCli(["sakura"], run.io)).toBe(0);
    expect(run.stdout()).toBe(TEXT);
    expect(run.stderr()).toBe("");
  });

  it("has no colour when only stderr is a terminal", async () => {
    const env = {
      ...process.env,
      NO_COLOR: undefined,
      CI: undefined,
      TERM: undefined,
      GITHUB_ACTIONS: undefined,
    };
    const run = capture(emptyFolder(), { tty: true, env });
    expect(await runCli(["sakura"], run.io)).toBe(0);
    expect(run.stdout()).toBe(TEXT);
  });

  it("takes nothing after it", async () => {
    const run = capture(emptyFolder());
    expect(await runCli(["Sakura", "now"], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(
      'tulis sakura takes no arguments, but got "now".\n',
    );
  });

  it.each([
    ["rose", 'No command "rose". See tulis --help\n'],
    ["sakur", 'No command "sakur". See tulis --help\n'],
  ])("does not know %s, and never suggests sakura", async (word, message) => {
    const run = capture(emptyFolder());
    expect(await runCli([word], run.io)).toBe(2);
    expect(run.stdout()).toBe("");
    expect(run.stderr()).toBe(message);
  });

  it("has a line in the help that does not name it", async () => {
    const run = capture(emptyFolder());
    expect(await runCli(["--help"], run.io)).toBe(0);
    expect(run.stdout()).toContain(
      "\n  <flower>            Try typing a flower's name :)\n",
    );
    expect(run.stdout()).not.toContain("sakura");
  });
});
