/** The part of a stream the CLI uses: process.stdout and process.stderr fit. */
export interface CliStream {
  write(text: string): unknown;
  readonly isTTY?: boolean;
}

/** Asks the writer questions in the terminal. */
export interface CliPrompt {
  /** True only when stdin and stdout are both terminals. */
  readonly interactive: boolean;
  /** Writes the question, then waits for one line. Undefined when input ends (Ctrl+D) or the writer presses Ctrl+C. */
  ask(question: string): Promise<string | undefined>;
  /** Lets go of the terminal. Safe to call twice, and when ask was never called. */
  close(): void;
}

/** Everything the CLI takes from the outside, so tests can pass their own. */
export interface CliIo {
  /** The folder the command runs in. "" means it could not be read. */
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdout: CliStream;
  readonly stderr: CliStream;
  /** Default () => new Date(). */
  readonly now?: () => Date;
  /** Keyboard questions; missing when there is no terminal to ask in. */
  readonly prompt?: CliPrompt;
}
