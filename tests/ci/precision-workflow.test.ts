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

  it("never uploads or caches anything", () => {
    const bad = code.filter((line) =>
      /actions\/(?:upload-artifact|cache)/.test(line),
    );
    expect(bad).toEqual([]);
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

  it("uses no expressions inside commands", () => {
    expect(code.filter((line) => line.includes("${{"))).toEqual([]);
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
