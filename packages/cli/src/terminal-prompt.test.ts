import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createTerminalPrompt } from "./terminal-prompt.js";

function streams(
  inputIsTty: boolean,
  outputIsTty: boolean,
): { input: PassThrough; output: PassThrough } {
  const input = Object.assign(new PassThrough(), { isTTY: inputIsTty });
  const output = Object.assign(new PassThrough(), { isTTY: outputIsTty });
  return { input, output };
}

describe("createTerminalPrompt", () => {
  it("is interactive only when both streams are terminals", () => {
    const both = streams(true, true);
    expect(createTerminalPrompt(both.input, both.output).interactive).toBe(
      true,
    );
    const onlyInput = streams(true, false);
    expect(
      createTerminalPrompt(onlyInput.input, onlyInput.output).interactive,
    ).toBe(false);
    const onlyOutput = streams(false, true);
    expect(
      createTerminalPrompt(onlyOutput.input, onlyOutput.output).interactive,
    ).toBe(false);
    const neither = streams(false, false);
    expect(
      createTerminalPrompt(neither.input, neither.output).interactive,
    ).toBe(false);
  });

  it("makes no line reader before the first question", () => {
    const { input, output } = streams(true, true);
    const prompt = createTerminalPrompt(input, output);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("keypress")).toBe(0);
    expect(input.listenerCount("end")).toBe(0);
    prompt.close();
  });

  it("returns the typed line and writes the question", async () => {
    const { input, output } = streams(false, false);
    const prompt = createTerminalPrompt(input, output);
    const written: string[] = [];
    output.on("data", (chunk: Buffer) => written.push(chunk.toString()));
    const answer = prompt.ask("Ready? ");
    input.write("yes please\n");
    expect(await answer).toBe("yes please");
    expect(written.join("")).toContain("Ready? ");
    const second = prompt.ask("Again? ");
    input.write("n\n");
    expect(await second).toBe("n");
    prompt.close();
  });

  it("gives undefined when the input ends", async () => {
    const { input, output } = streams(false, false);
    const prompt = createTerminalPrompt(input, output);
    const answer = prompt.ask("Ready? ");
    input.end();
    expect(await answer).toBeUndefined();
    expect(await prompt.ask("Again? ")).toBeUndefined();
    prompt.close();
  });

  it("gives undefined when Ctrl+C is pressed while asking", async () => {
    const { input, output } = streams(true, true);
    const prompt = createTerminalPrompt(input, output);
    const answer = prompt.ask("Ready? ");
    input.write(String.fromCharCode(3));
    expect(await answer).toBeUndefined();
    prompt.close();
  });

  it("can be closed twice, and without a question", async () => {
    const { input, output } = streams(true, true);
    const unused = createTerminalPrompt(input, output);
    expect(() => {
      unused.close();
      unused.close();
    }).not.toThrow();
    const used = createTerminalPrompt(input, output);
    const pending = used.ask("Ready? ");
    expect(() => {
      used.close();
      used.close();
    }).not.toThrow();
    expect(await pending).toBeUndefined();
    expect(await used.ask("Again? ")).toBeUndefined();
  });
});
