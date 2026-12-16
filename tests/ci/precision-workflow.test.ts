import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function readText(...parts: string[]): string {
  return readFileSync(join(root, ...parts), "utf8");
}

function linesOf(text: string): string[] {
  return text.split(/\r?\n/);
}

// Lists the events under the top-level `on:` key, in block form, one-line list
// form (`on: [push, pull_request]`) and single value form (`on: push`).
function triggerEvents(text: string): string[] {
  const lines = linesOf(text);
  const start = lines.findIndex((line) => /^["']?on["']?:/.test(line));
  if (start < 0) return [];
  const first = lines[start] ?? "";
  const inline = first
    .replace(/^["']?on["']?:/, "")
    .replace(/#.*$/, "")
    .trim();
  if (inline !== "") {
    return inline
      .replace(/[[\]{}]/g, "")
      .split(",")
      .map((part) => part.split(":")[0]?.trim() ?? "")
      .filter((part) => part !== "");
  }
  const events: string[] = [];
  let indent = -1;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const width = line.length - line.trimStart().length;
    if (width === 0) break;
    if (indent < 0) indent = width;
    if (width !== indent) continue;
    const key = /^["']?([A-Za-z0-9_-]+)["']?:/.exec(line.trim());
    if (key?.[1] !== undefined) events.push(key[1]);
  }
  return events;
}

describe("triggerEvents", () => {
  it("reads a block with one event", () => {
    expect(triggerEvents("on:\n  workflow_dispatch:\n\njobs:\n")).toEqual([
      "workflow_dispatch",
    ]);
  });

  it("sees a push trigger added to the block", () => {
    const text = "on:\n  workflow_dispatch:\n  push:\n    branches: [main]\n";
    expect(triggerEvents(text)).toEqual(["workflow_dispatch", "push"]);
  });

  it("sees a schedule trigger", () => {
    const text =
      "on:\n  schedule:\n    - cron: '0 3 * * *'\n  workflow_dispatch:\n";
    expect(triggerEvents(text)).toEqual(["schedule", "workflow_dispatch"]);
  });

  it("sees the one-line list form", () => {
    expect(triggerEvents("on: [workflow_dispatch, push]\n")).toEqual([
      "workflow_dispatch",
      "push",
    ]);
  });

  it("sees the single value form", () => {
    expect(triggerEvents("on: push\n")).toEqual(["push"]);
  });

  it("reads CRLF input", () => {
    const text = "on:\r\n  workflow_dispatch:\r\n  push:\r\njobs:\r\n";
    expect(triggerEvents(text)).toEqual(["workflow_dispatch", "push"]);
  });

  it("ignores comments and keys below the events", () => {
    const text =
      "on:\n  # by hand\n  workflow_dispatch:\n    inputs:\n      x:\n";
    expect(triggerEvents(text)).toEqual(["workflow_dispatch"]);
  });
});

const CACHE_PATH_LINE = "path: .cache/corpora";
const CACHE_KEY_LINE =
  "key: precision-corpora-${{ hashFiles('scripts/corpora/corpora.json') }}";
const RESTORE_KEYS_LINE =
  "restore-keys: corpora-${{ hashFiles('scripts/corpora/corpora.json') }}";
const SAVE_GUARD_LINE = "if: steps.corpora-cache.outputs.cache-hit != 'true'";

// The steps of the job, each as its trimmed lines, comments left out.
function stepsOf(text: string): string[][] {
  const steps: string[][] = [];
  for (const line of linesOf(text)) {
    if (line.trim().startsWith("#")) continue;
    if (/^ {6}- /.test(line)) steps.push([]);
    steps.at(-1)?.push(line.trim());
  }
  return steps;
}

function cacheStepProblems(
  steps: string[][],
  kind: "restore" | "save",
): string[] {
  const found = steps.filter((step) =>
    step.some((line) => line.includes(`actions/cache/${kind}@`)),
  );
  if (found.length !== 1) {
    return [`expected one cache ${kind} step, found ${String(found.length)}`];
  }
  const step = found[0] ?? [];
  const problems: string[] = [];
  const at = step.indexOf("with:");
  if (at < 0) return [`the ${kind} step has no with block`];
  const options = step.slice(at + 1);
  const known = [CACHE_PATH_LINE, CACHE_KEY_LINE];
  if (
    options[0] !== CACHE_PATH_LINE ||
    options.some(
      (line) => !known.includes(line) && !line.startsWith("restore-keys:"),
    )
  ) {
    problems.push(`the ${kind} step must have only the path .cache/corpora`);
  }
  if (options[1] !== CACHE_KEY_LINE) {
    problems.push(`the ${kind} step has the wrong key`);
  }
  const restoreKeys = options.filter((line) => line.startsWith("restore-keys"));
  if (kind === "restore") {
    if (restoreKeys.length !== 1 || restoreKeys[0] !== RESTORE_KEYS_LINE) {
      problems.push(
        "the restore step must have exactly the one restore-keys line",
      );
    }
  } else if (restoreKeys.length > 0) {
    problems.push("the save step must not have restore-keys");
  }
  if (kind === "restore" && !step.includes("id: corpora-cache")) {
    problems.push("the restore step must have id: corpora-cache");
  }
  const guards = step.filter((line) => line.startsWith("if:"));
  if (
    kind === "save" &&
    (guards.length !== 1 || guards[0] !== SAVE_GUARD_LINE)
  ) {
    problems.push("the save step must be guarded by the cache-hit check");
  }
  return problems;
}

// Everything about the saved doc sets: which actions, which path and key, in
// which order, and where an expression may appear. Empty when all is fine.
function cacheProblems(text: string): string[] {
  const code = linesOf(text).filter((line) => !line.trim().startsWith("#"));
  const problems: string[] = [];
  if (code.some((line) => /actions\/upload-artifact/.test(line))) {
    problems.push("uploads an artifact");
  }
  if (code.some((line) => /actions\/cache@/.test(line))) {
    problems.push("uses the plain cache action");
  }
  if (code.filter((line) => line.includes("restore-keys")).length > 1) {
    problems.push("uses restore-keys more than once");
  }
  const steps = stepsOf(text);
  problems.push(...cacheStepProblems(steps, "restore"));
  problems.push(...cacheStepProblems(steps, "save"));

  const indexOfStep = (needle: string): number =>
    steps.findIndex((step) => step.some((line) => line.includes(needle)));
  const restoreAt = indexOfStep("actions/cache/restore@");
  const fetchAt = indexOfStep("run: pnpm corpora");
  const saveAt = indexOfStep("actions/cache/save@");
  const firstScoreAt = indexOfStep("precision:");
  if (!(restoreAt >= 0 && restoreAt < fetchAt)) {
    problems.push("the restore must come before the download");
  }
  if (!(fetchAt >= 0 && fetchAt < saveAt && saveAt < firstScoreAt)) {
    problems.push(
      "the save must come after the download and before the sample",
    );
  }

  const allowed = new Set([CACHE_KEY_LINE, RESTORE_KEYS_LINE, SAVE_GUARD_LINE]);
  for (const line of code) {
    if (line.includes("${{") && !allowed.has(line.trim())) {
      problems.push(`an expression outside the cache lines: ${line.trim()}`);
    }
  }
  return problems;
}

describe("the precision workflow file", () => {
  const workflow = readText(".github", "workflows", "precision.yml");
  const lines = linesOf(workflow);
  const code = lines.filter((line) => !line.trim().startsWith("#"));

  it("starts only by hand", () => {
    expect(triggerEvents(workflow)).toEqual(["workflow_dispatch"]);
  });

  it("sets a time limit on the job", () => {
    expect(code.some((line) => /^ {4}timeout-minutes: \d+$/.test(line))).toBe(
      true,
    );
  });

  it("never uploads, and caches only the doc sets", () => {
    expect(cacheProblems(workflow)).toEqual([]);
    expect(
      code.filter((line) => /actions\/upload-artifact/.test(line)),
    ).toEqual([]);
    expect(code.filter((line) => /actions\/cache@/.test(line))).toEqual([]);
    expect(
      code.filter((line) => /actions\/cache\/restore@/.test(line)),
    ).toHaveLength(1);
    expect(
      code.filter((line) => /actions\/cache\/save@/.test(line)),
    ).toHaveLength(1);
  });

  it("keeps the sample file in the runner's temp folder", () => {
    const commands = code.filter((line) => /precision:/.test(line));
    expect(commands.length).toBeGreaterThanOrEqual(3);
    for (const line of commands) {
      expect(line).toMatch(/"\$RUNNER_TEMP\/[A-Za-z0-9._-]+"/);
    }
  });

  it("runs every step with bash and pipefail", () => {
    const at = code.findIndex((line) => /^defaults:\s*$/.test(line));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(code.slice(at, at + 3).map((line) => line.trim())).toEqual([
      "defaults:",
      "run:",
      "shell: bash",
    ]);
  });

  it("compares the score with the published file", () => {
    expect(
      code.some((line) =>
        /diff -u scripts\/precision\/expected-score\.txt "\$RUNNER_TEMP\/score\.txt"/.test(
          line,
        ),
      ),
    ).toBe(true);
  });

  it("fails the run when the score differs", () => {
    const at = code.findIndex((line) => line.includes("diff -u"));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(code.slice(at - 1, at + 4).map((line) => line.trim())).toEqual([
      "run: |",
      'if ! diff -u scripts/precision/expected-score.txt "$RUNNER_TEMP/score.txt"; then',
      'echo "The score differs from the published one."',
      "exit 1",
      "fi",
    ]);
    expect(code.filter((line) => /\|\||continue-on-error/.test(line))).toEqual(
      [],
    );
  });

  it("uses expressions only in the two cache keys and the restore-keys line", () => {
    expect(
      code.filter((line) => line.includes("${{")).map((line) => line.trim()),
    ).toEqual([CACHE_KEY_LINE, RESTORE_KEYS_LINE, CACHE_KEY_LINE]);
  });
});

describe("cacheProblems", () => {
  // Windows checks the file out with CRLF; the samples below are built with LF.
  const workflow = readText(".github", "workflows", "precision.yml").replace(
    /\r\n/g,
    "\n",
  );

  function changed(from: string, to: string): string {
    expect(workflow).toContain(from);
    return workflow.replace(from, to);
  }

  const saveBlock = workflow.slice(
    workflow.indexOf("      # Saved right after"),
    workflow.indexOf("      # The sample holds"),
  );

  it("finds nothing wrong with the real file", () => {
    expect(cacheProblems(workflow)).toEqual([]);
  });

  it("finds nothing wrong with CRLF line endings", () => {
    expect(cacheProblems(workflow.replace(/\n/g, "\r\n"))).toEqual([]);
  });

  it("catches the plain cache action", () => {
    const text = changed("actions/cache/save@", "actions/cache@");
    expect(cacheProblems(text)).toContain("uses the plain cache action");
  });

  it("catches an artifact upload", () => {
    const text = changed(
      "      - name: Make the sample",
      "      - uses: actions/upload-artifact@abc\n      - name: Make the sample",
    );
    expect(cacheProblems(text)).toContain("uploads an artifact");
  });

  it("catches a second path", () => {
    const text = changed(
      "          path: .cache/corpora\n          key: precision-corpora-${{ hashFiles('scripts/corpora/corpora.json') }}\n          restore-keys",
      "          path: |\n            .cache/corpora\n            $RUNNER_TEMP/precision-sample.yaml\n          key: precision-corpora-${{ hashFiles('scripts/corpora/corpora.json') }}\n          restore-keys",
    );
    expect(cacheProblems(text)).toContain(
      "the restore step must have only the path .cache/corpora",
    );
  });

  const restoreKeysLine = `          ${RESTORE_KEYS_LINE}\n`;

  it("catches a wrong or extra restore-keys line", () => {
    const text = changed(
      "      - name: Fetch the docs corpora",
      "      - name: Other\n        with:\n          restore-keys: corpora-\n      - name: Fetch the docs corpora",
    );
    expect(cacheProblems(text)).toContain("uses restore-keys more than once");
  });

  it("catches a bare corpora- restore-keys", () => {
    const text = changed(restoreKeysLine, "          restore-keys: corpora-\n");
    expect(cacheProblems(text)).toContain(
      "the restore step must have exactly the one restore-keys line",
    );
  });

  it("catches restore-keys with the precision prefix alone", () => {
    const text = changed(
      restoreKeysLine,
      "          restore-keys: precision-corpora-\n",
    );
    expect(cacheProblems(text)).toContain(
      "the restore step must have exactly the one restore-keys line",
    );
  });

  it("catches restore-keys on the save step", () => {
    const text = workflow.replace(
      /(actions\/cache\/save@.*\n {8}with:\n {10}path: .*\n {10}key: .*\n)/,
      `$1${restoreKeysLine}`,
    );
    expect(text).not.toBe(workflow);
    expect(cacheProblems(text)).toContain(
      "the save step must not have restore-keys",
    );
  });

  it("catches a restore step without its restore-keys line", () => {
    const text = changed(restoreKeysLine, "");
    expect(cacheProblems(text)).toContain(
      "the restore step must have exactly the one restore-keys line",
    );
  });

  it("catches a second restore-keys line on the restore step", () => {
    const text = changed(restoreKeysLine, restoreKeysLine + restoreKeysLine);
    expect(cacheProblems(text)).toContain(
      "the restore step must have exactly the one restore-keys line",
    );
    expect(cacheProblems(text)).toContain("uses restore-keys more than once");
  });

  it("catches a different key prefix", () => {
    const text = workflow.replaceAll("precision-corpora-", "corpora-");
    expect(cacheProblems(text)).toContain("the restore step has the wrong key");
    expect(cacheProblems(text)).toContain("the save step has the wrong key");
  });

  it("catches a save without its guard", () => {
    const text = changed(`        ${SAVE_GUARD_LINE}\n`, "");
    expect(cacheProblems(text)).toContain(
      "the save step must be guarded by the cache-hit check",
    );
  });

  it("catches a restore without its id", () => {
    const text = changed("        id: corpora-cache\n", "");
    expect(cacheProblems(text)).toContain(
      "the restore step must have id: corpora-cache",
    );
  });

  it("catches the save before the download", () => {
    const without = workflow.replace(saveBlock, "");
    const text = without.replace(
      "      - name: Fetch the docs corpora",
      `${saveBlock}      - name: Fetch the docs corpora`,
    );
    expect(text).not.toBe(workflow);
    expect(cacheProblems(text)).toContain(
      "the save must come after the download and before the sample",
    );
  });

  it("catches the restore after the download", () => {
    const restoreBlock = workflow.slice(
      workflow.indexOf("      - name: Restore the saved doc sets"),
      workflow.indexOf("      - name: Fetch the docs corpora"),
    );
    const text = workflow
      .replace(restoreBlock, "")
      .replace(
        "      # Saved right after",
        `${restoreBlock}      # Saved right after`,
      );
    expect(text).not.toBe(workflow);
    expect(cacheProblems(text)).toContain(
      "the restore must come before the download",
    );
  });

  it("catches an expression inside a command", () => {
    const text = changed("run: pnpm corpora", "run: echo ${{ github.actor }}");
    expect(cacheProblems(text)).toContain(
      "an expression outside the cache lines: run: echo ${{ github.actor }}",
    );
  });
});

describe("the published score", () => {
  const expected = linesOf(
    readText("scripts", "precision", "expected-score.txt"),
  );

  it("looks like a real score output", () => {
    expect(expected[0]).toMatch(/^Precision on \d+ labelled flags: \d+%/);
  });

  it("is the number shown in the rerun guide", () => {
    const readme = linesOf(readText("scripts", "precision", "README.md"));
    const at = readme.findIndex((line) => line === "You should see:");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(readme[at + 1]).toBe("");
    expect(readme[at + 2]).toBe("```");
    expect(readme.slice(at + 3, at + 5)).toEqual(expected.slice(0, 2));
    expect(readme[at + 5]).toBe("```");
  });
});
