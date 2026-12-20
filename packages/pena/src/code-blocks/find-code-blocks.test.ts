import { describe, expect, it } from "vitest";
import { preparedDoc } from "../test-support/prepared-doc.js";
import { codeFence, findCodeBlocks } from "./find-code-blocks.js";

describe("codeFence", () => {
  it("reads backticks and tildes", () => {
    expect(codeFence("```js", 0)).toBe("backticks");
    expect(codeFence("~~~", 0)).toBe("tildes");
  });

  it("skips 0 to 3 spaces", () => {
    for (let n = 0; n <= 3; n += 1) {
      expect(codeFence(" ".repeat(n) + "```", 0)).toBe("backticks");
      expect(codeFence(" ".repeat(n) + "~~~", 0)).toBe("tildes");
    }
  });

  it("is indented after 4 spaces, after a tab, or with other text", () => {
    expect(codeFence("    ```", 0)).toBe("indented");
    expect(codeFence("\t```", 0)).toBe("indented");
    expect(codeFence("code", 0)).toBe("indented");
    expect(codeFence("``", 0)).toBe("indented");
  });

  it("works from an offset and at the end of the source", () => {
    expect(codeFence("ab ~~~", 2)).toBe("tildes");
    expect(codeFence("abc", 3)).toBe("indented");
    expect(codeFence("abc", 10)).toBe("indented");
  });
});

describe("findCodeBlocks", () => {
  it("returns blocks in document order with ranges and values", () => {
    const text = "```bash\nls\n```\n\nText.\n\n~~~\nx\n~~~\n";
    const doc = preparedDoc(text);
    const blocks = findCodeBlocks(doc);
    expect(blocks.map((b) => [b.fence, b.lang, b.value])).toEqual([
      ["backticks", "bash", "ls"],
      ["tildes", undefined, "x"],
    ]);
    expect(blocks.map((b) => text.slice(b.range.start, b.range.end))).toEqual([
      "```bash\nls\n```",
      "~~~\nx\n~~~",
    ]);
  });

  it("finds indented blocks and blocks in lists and quotes", () => {
    const doc = preparedDoc(
      "Text\n\n    code\n\n1. Step\n\n   ```bash\n   ls\n   ```\n\n> ~~~yaml\n> a: 1\n> ~~~\n",
    );
    expect(findCodeBlocks(doc).map((b) => b.fence)).toEqual([
      "indented",
      "backticks",
      "tildes",
    ]);
  });

  it("turns an empty or missing lang into undefined and keeps case", () => {
    const doc = preparedDoc('```\nx\n```\n\n```Bash title="x"\ny\n```\n');
    expect(findCodeBlocks(doc).map((b) => b.lang)).toEqual([undefined, "Bash"]);
  });

  it("caches per doc", () => {
    const doc = preparedDoc("```sh\nls\n```\n");
    expect(findCodeBlocks(doc)).toBe(findCodeBlocks(doc));
    expect(findCodeBlocks({ ...doc })).not.toBe(findCodeBlocks(doc));
  });

  it("drops ignored blocks", () => {
    const doc = preparedDoc(
      "<!-- tulis-ignore -->\n```bash\nls\n```\n\nText.\n\n```sh\nx\n```\n",
    );
    expect(findCodeBlocks(doc).map((b) => b.lang)).toEqual(["sh"]);
  });

  it("skips blocks inside MDX JSX", () => {
    const doc = preparedDoc(
      "<Tabs>\n\n```bash\nls\n```\n\n</Tabs>\n\n```sh\nx\n```\n",
      "mdx",
    );
    expect(findCodeBlocks(doc).map((b) => b.lang)).toEqual(["sh"]);
  });

  it("ignores Hugo highlight blocks and inline code", () => {
    const doc = preparedDoc(
      "Use `ls`.\n\n{{< highlight go >}}\nx\n{{< /highlight >}}\n",
    );
    expect(findCodeBlocks(doc)).toEqual([]);
  });
});

describe("findCodeBlocks before", () => {
  const before = (text: string, syntax: "markdown" | "mdx" = "markdown") =>
    findCodeBlocks(preparedDoc(text, syntax)).map((b) => b.before);

  it("is the last non-blank line of a paragraph before", () => {
    expect(before("First line.\nRun this:  \n\n```\nx\n```\n")).toEqual([
      { kind: "text", lastLine: "Run this:" },
    ]);
  });

  it("is the language of a code block before", () => {
    expect(
      before("```bash\nls\n```\n\n```\nx\n```\n\n~~~yaml\ny\n~~~\n"),
    ).toEqual([
      undefined,
      { kind: "code", lang: "bash", onlyLine: "ls" },
      { kind: "code", lang: undefined, onlyLine: "x" },
    ]);
  });

  it("has onlyLine for a one-line code block before", () => {
    expect(
      before("```\n  kubectl get pods  \n```\n\n```\nx\n```\n")[1],
    ).toEqual({
      kind: "code",
      lang: undefined,
      onlyLine: "kubectl get pods",
    });
  });

  it("has onlyLine when blank lines surround the one line", () => {
    expect(before("```\n\n\n$ ls\n\n```\n\n```\nx\n```\n")[1]).toEqual({
      kind: "code",
      lang: undefined,
      onlyLine: "$ ls",
    });
  });

  it("has no onlyLine for a block with two non-blank lines", () => {
    expect(before("```\na\nb\n```\n\n```\nx\n```\n")[1]).toEqual({
      kind: "code",
      lang: undefined,
      onlyLine: undefined,
    });
  });

  it("has no onlyLine for a line over 300 characters", () => {
    const longer = before("```\n" + "a".repeat(301) + "\n```\n\n```\nx\n```\n");
    expect(longer[1]).toEqual({
      kind: "code",
      lang: undefined,
      onlyLine: undefined,
    });
    const exact = before("```\n" + "a".repeat(300) + "\n```\n\n```\nx\n```\n");
    expect(exact[1]).toEqual({
      kind: "code",
      lang: undefined,
      onlyLine: "a".repeat(300),
    });
  });

  it("has no onlyLine for an empty code block", () => {
    expect(before("```\n```\n\n```\nx\n```\n")[1]).toEqual({
      kind: "code",
      lang: undefined,
      onlyLine: undefined,
    });
  });

  it("has no onlyLine field for a paragraph before", () => {
    const [found] = before("Run this:\n\n```\nx\n```\n");
    expect(found).toEqual({ kind: "text", lastLine: "Run this:" });
    expect(found).not.toHaveProperty("onlyLine");
  });

  it("is undefined after a heading, a list, HTML or at the start", () => {
    expect(
      before(
        "```\nfirst\n```\n\n# Title\n\n```\nx\n```\n\n- item\n\n```\ny\n```\n\n<div></div>\n\n```\nz\n```\n",
      ),
    ).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("looks only at the same parent", () => {
    expect(before("Intro:\n\n1. Step\n\n   ```\n   x\n   ```\n")).toEqual([
      { kind: "text", lastLine: "Step" },
    ]);
    expect(
      before(
        "1. Run it, and the output is:\n\n   ```\n   NAME   AGE\n   ```\n",
      ),
    ).toEqual([{ kind: "text", lastLine: "Run it, and the output is:" }]);
  });

  it("keeps the last 300 characters of a long lead-in line", () => {
    const line = "a".repeat(700) + "b".repeat(300);
    const [found] = before(`${line}\n\n\`\`\`\nx\n\`\`\`\n`);
    expect(found).toEqual({ kind: "text", lastLine: "b".repeat(300) });
    const long = "x".repeat(1000);
    const [other] = before(`${long}\n\n\`\`\`\nx\n\`\`\`\n`);
    expect(other).toEqual({ kind: "text", lastLine: "x".repeat(300) });
  });

  it("reads a paragraph with CRLF line endings", () => {
    expect(
      before("Intro\r\nThe output is:\r\n\r\n```\r\nx\r\n```\r\n"),
    ).toEqual([{ kind: "text", lastLine: "The output is:" }]);
  });

  it("works after MDX JSX that the walk skips", () => {
    expect(
      before("Lead:\n\n<Note>\n\ntext\n\n</Note>\n\n```\nx\n```\n", "mdx"),
    ).toEqual([undefined]);
  });
});

describe("findCodeBlocks before on a parent with many children", () => {
  it(
    "stays fast with 40,000 code blocks in one list item",
    { timeout: 30_000 },
    () => {
      // Looking each child up from the start of its parent would take about
      // 180 ms here; the forward lookup takes about 10 ms.
      const text = "- item\n\n" + "  ```\n  x\n  ```\n\n".repeat(40_000);
      const doc = preparedDoc(text, "markdown");
      const started = performance.now();
      const found = findCodeBlocks(doc);
      const elapsed = performance.now() - started;
      expect(found).toHaveLength(40_000);
      expect(found[39_999]?.before).toEqual({
        kind: "code",
        lang: undefined,
        onlyLine: "x",
      });
      expect(elapsed).toBeLessThan(120);
    },
  );
});
