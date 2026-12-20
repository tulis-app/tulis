import { describe, expect, it } from "vitest";
import { isOutputBlock, mixesCommandsAndOutput } from "./command-output.js";
import type { BlockBefore, CodeBlock } from "./find-code-blocks.js";

function block(value: string, before?: BlockBefore, lang?: string): CodeBlock {
  return {
    fence: "backticks",
    lang,
    value,
    range: { start: 0, end: value.length },
    before,
  };
}

const text = (lastLine: string): BlockBefore => ({ kind: "text", lastLine });
const code = (lang: string | undefined): BlockBefore => ({
  kind: "code",
  lang,
  onlyLine: undefined,
});

describe("rule 1: follows a shell block", () => {
  it("an untagged block after a shell block is output", () => {
    expect(isOutputBlock(block("x", code("bash")))).toBe(true);
    expect(isOutputBlock(block("x", code("shell"), "json"))).toBe(true);
  });

  it("a shell block after a shell block is not", () => {
    expect(isOutputBlock(block("x", code("shell"), "bash"))).toBe(false);
  });

  it("a block after a non-shell block, or after an untagged one, is not", () => {
    expect(isOutputBlock(block("x", code("yaml")))).toBe(false);
    expect(isOutputBlock(block("x", code(undefined)))).toBe(false);
    expect(isOutputBlock(block("x"))).toBe(false);
  });
});

describe("rule 2: the lead-in names output", () => {
  it("matches output words ending in a colon, ignoring case", () => {
    for (const word of [
      "output",
      "outputs",
      "result",
      "results",
      "response",
      "prints",
      "printed",
      "displays",
      "error",
      "errors",
      "you should see",
      "you will see",
      "you'll see",
    ]) {
      expect(isOutputBlock(block("x", text(`The ${word} is:`)))).toBe(true);
    }
    expect(isOutputBlock(block("x", text("The Output Is Similar To:")))).toBe(
      true,
    );
  });

  it("needs a colon for the output words", () => {
    expect(isOutputBlock(block("x", text("The output is similar to.")))).toBe(
      false,
    );
    expect(isOutputBlock(block("x", text("The output is similar to")))).toBe(
      false,
    );
    expect(isOutputBlock(block("x", text("The output is below,")))).toBe(false);
  });

  it("needs whole words", () => {
    expect(isOutputBlock(block("x", text("Outputting the data:")))).toBe(false);
    expect(isOutputBlock(block("x", text("The resulting file:")))).toBe(false);
    expect(isOutputBlock(block("x", text("Fewer terrors:")))).toBe(false);
    expect(isOutputBlock(block("x", text("Use output2 here:")))).toBe(false);
  });

  it("finds a whole word after a part-word match", () => {
    expect(
      isOutputBlock(block("x", text("Outputting, then the output:"))),
    ).toBe(true);
  });

  it("accepts a see phrase ending in a full stop or a colon", () => {
    expect(isOutputBlock(block("x", text("You should see this.")))).toBe(true);
    expect(isOutputBlock(block("x", text("You'll see this:")))).toBe(true);
    expect(isOutputBlock(block("x", text("You will see this")))).toBe(false);
    expect(isOutputBlock(block("x", text("You will see this,")))).toBe(false);
  });

  it("accepts a curly apostrophe in you'll see", () => {
    const curly = String.fromCodePoint(0x2019);
    expect(isOutputBlock(block("x", text(`You${curly}ll see this:`)))).toBe(
      true,
    );
    expect(isOutputBlock(block("x", text(`You${curly}ll see this.`)))).toBe(
      true,
    );
    expect(isOutputBlock(block("x", text(`You${curly}ll see this,`)))).toBe(
      false,
    );
  });

  it("ignores other lead-ins and a code block before", () => {
    expect(isOutputBlock(block("x", text("Run the command:")))).toBe(false);
  });
});

describe("rule 3: table header", () => {
  it("matches two or more columns split by two or more spaces", () => {
    for (const first of [
      "NAME   READY   STATUS",
      "CONTAINER ID        IMAGE",
      "NAME   TYPE   CLUSTER-IP   PORT(S)   AGE",
      "  NAME  AGE  ",
    ]) {
      expect(isOutputBlock(block(first + "\nrow   1"))).toBe(true);
    }
  });

  it("skips leading blank lines", () => {
    expect(isOutputBlock(block("\n\nNAME   AGE\nx   1"))).toBe(true);
  });

  it("does not match near misses", () => {
    for (const first of [
      "NAME",
      "Name   Ready",
      "NAME READY",
      "NAME   ready",
      "NAME   READY,",
      "NAME\tREADY",
    ]) {
      expect(isOutputBlock(block(first))).toBe(false);
    }
  });
});

describe("rule 4: describe output", () => {
  it("needs two Key:   value lines first", () => {
    expect(
      isOutputBlock(block("Name:         example\nNamespace:    default")),
    ).toBe(true);
    expect(isOutputBlock(block("\nName:   example\n\nLabel Set:   a\nx"))).toBe(
      true,
    );
  });

  it("one such line alone is not enough", () => {
    expect(isOutputBlock(block("Name:         example"))).toBe(false);
    expect(isOutputBlock(block("Name:         example\nmore text"))).toBe(
      false,
    );
    expect(
      isOutputBlock(block("Add TOTP:   POST /x\n{ method: 'totp' }")),
    ).toBe(false);
  });

  it("needs two spaces and a value", () => {
    expect(isOutputBlock(block("Name: example\nNamespace: default"))).toBe(
      false,
    );
    expect(isOutputBlock(block("Name:   \nNamespace:   "))).toBe(false);
    expect(isOutputBlock(block("name:   a\nnamespace:   b"))).toBe(false);
  });
});

describe("rule 5: log line", () => {
  it("matches the time stamp forms", () => {
    for (const first of [
      "2024-05-01T12:30:00Z starting",
      "2024-05-01 12:30 starting",
      "[2024-05-01 12:30:00] starting",
      "12:48:17 | Concurrency: 1 threads",
      "[12:48:17] x",
      "I0501 12:30:00.123 server.go:1",
      "W0501 12:30 x",
      "E0501 12:30 x",
      "F0501 12:30 x",
    ]) {
      expect(isOutputBlock(block(first))).toBe(true);
    }
  });

  it("does not match near misses", () => {
    for (const first of [
      "2024-05-01 started",
      "2024-05-01X12:30",
      "12:48 only",
      "1:48:17 x",
      "I05 12:30 x",
      "X0501 12:30 x",
      "[I0501 12:30] x",
    ]) {
      expect(isOutputBlock(block(first))).toBe(false);
    }
  });
});

describe("rule 6: error line", () => {
  it("matches the error words as whole words", () => {
    for (const word of [
      "error",
      "Error",
      "ERROR",
      "fatal",
      "FATAL",
      "Traceback",
      "Exception",
    ]) {
      expect(isOutputBlock(block(`${word}: something`))).toBe(true);
      expect(isOutputBlock(block(word))).toBe(true);
    }
    expect(isOutputBlock(block("Error from server (BadRequest): x"))).toBe(
      true,
    );
  });

  it("does not match other words", () => {
    expect(isOutputBlock(block("Errors are listed below"))).toBe(false);
    expect(isOutputBlock(block("Fatally wrong"))).toBe(false);
    expect(isOutputBlock(block("Errored"))).toBe(false);
    expect(isOutputBlock(block("Warning: x"))).toBe(false);
    expect(isOutputBlock(block("x\nError: later"))).toBe(false);
  });
});

describe("rule 7: commands mixed with output", () => {
  it("a command followed by an output line mixes", () => {
    expect(mixesCommandsAndOutput("$ dbt run\nRunning with dbt=1.7")).toBe(
      true,
    );
    expect(isOutputBlock(block("$ dbt run\nRunning with dbt=1.7"))).toBe(true);
    expect(mixesCommandsAndOutput("$\nout")).toBe(true);
    expect(mixesCommandsAndOutput("  \t$ ls\r\nout\r\n")).toBe(true);
  });

  it("only commands do not mix", () => {
    expect(mixesCommandsAndOutput("$ kubectl logs a\n$ kubectl logs b")).toBe(
      false,
    );
    expect(mixesCommandsAndOutput("$")).toBe(false);
    expect(mixesCommandsAndOutput("")).toBe(false);
  });

  it("output before any command does not mix", () => {
    expect(mixesCommandsAndOutput("out\n$ ls")).toBe(false);
  });

  it("skips blank lines and comments", () => {
    expect(mixesCommandsAndOutput("$ ls\n\n  # note\n$ pwd\n")).toBe(false);
    expect(mixesCommandsAndOutput("# Example\n$ cat -- -l\n\nhello")).toBe(
      true,
    );
  });

  it("skips continuation lines, also chained ones", () => {
    expect(mixesCommandsAndOutput("$ helm install x \\\n  --set y=1")).toBe(
      false,
    );
    expect(mixesCommandsAndOutput("$ a \\\n  b \\\n  c")).toBe(false);
    expect(mixesCommandsAndOutput("$ a \\\n  b \\\n  c\nout")).toBe(true);
  });

  it("a comment line never continues, even when it ends with a backslash", () => {
    expect(mixesCommandsAndOutput("$ a\n# note \\\noutput")).toBe(true);
    expect(mixesCommandsAndOutput("$ a \\\n# kept \\\n  b")).toBe(false);
  });

  it("a blank line ends a continuation", () => {
    expect(mixesCommandsAndOutput("$ a \\\n\nout")).toBe(true);
  });

  it("a dollar sign with no space is output", () => {
    expect(mixesCommandsAndOutput("$ ls\n$HOME")).toBe(true);
  });
});

describe("rules together", () => {
  it("plain blocks are not output", () => {
    expect(isOutputBlock(block("kubectl get pods", undefined, "bash"))).toBe(
      false,
    );
    expect(isOutputBlock(block(""))).toBe(false);
    expect(isOutputBlock(block("\n  \n"))).toBe(false);
  });
});
