// What the worker does with the report's words before it sends them.
import { join } from "node:path";
import { createTestRepo, type TestRepo } from "@tulis/testkit";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createFolderTurns } from "./folder-turns.js";
import { parseReply } from "./messages.js";
import { createReportBuilder } from "./report-builder.js";

const HOSTILE = [
  "<script>alert(1)</script> [x](command:y) | ` ",
  ...[0x202e, 0x2028, 0x0a, 0x00].map((code) => String.fromCodePoint(code)),
  "x".repeat(10_000),
].join("");

vi.mock("@tulis/pena", async (importOriginal) => {
  const pena = await importOriginal<typeof import("@tulis/pena")>();
  return {
    ...pena,
    buildReportBlocks: (): ReturnType<typeof pena.buildReportBlocks> => [
      {
        kind: "table",
        header: [[{ text: HOSTILE }]],
        rows: [
          [
            [
              { code: HOSTILE },
              { example: { file: "docs/a.md", line: 2 } },
              { example: { file: `gone/${HOSTILE}.md`, line: 3 } },
            ],
          ],
        ],
      },
    ],
  };
});

let repo: TestRepo | undefined;

afterAll(() => {
  repo?.cleanup();
});

describe("the report's words", () => {
  it("are one short safe line each", { timeout: 60_000 }, async () => {
    repo = await createTestRepo({ branch: "main" });
    await repo.commit({ message: "docs", files: { "docs/a.md": "# A\n" } });
    const turns = createFolderTurns({ settled: () => Promise.resolve() });
    const builder = createReportBuilder({ gitPath: undefined }, turns);
    const outcome = await builder.build(join(repo.dir, "docs"));
    const reply = { kind: "report-reply", id: 1, outcome };
    expect(parseReply(reply)).toStrictEqual(reply);

    if (outcome.kind !== "report") throw new Error("No report.");
    const [table] = outcome.blocks;
    if (table?.kind !== "table") throw new Error("No table.");
    const parts = [...table.header, ...(table.rows[0] ?? [])].flat();
    const texts = parts.map((part) => {
      if ("text" in part) return part.text;
      return "code" in part ? part.code : "";
    });
    for (const text of texts) {
      expect(text.length).toBeLessThanOrEqual(500);
      const codes = Array.from({ length: text.length }, (_, i) =>
        text.charCodeAt(i),
      );
      expect(codes.filter((code) => code < 0x20 || code === 0x202e)).toEqual(
        [],
      );
    }
    // An example whose doc is known can be opened; any other is words only.
    expect(parts[2]).toEqual({
      example: {
        file: "docs/a.md",
        line: 2,
        blob: expect.stringMatching(/^[0-9a-f]{40}$/) as unknown,
      },
    });
    expect(texts[3]).toMatch(/^gone\/<script>/);
  });

  it("say why there is no report", async () => {
    repo ??= await createTestRepo({ branch: "main" });
    const turns = createFolderTurns({ settled: () => Promise.resolve() });
    const builder = createReportBuilder({ gitPath: undefined }, turns);
    expect(await builder.build(join(repo.dir, "gone"))).toEqual({
      kind: "failed",
      problem: "folder-gone",
      errorName: undefined,
    });
  });
});
