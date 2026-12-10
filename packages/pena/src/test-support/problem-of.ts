// Test-only helper. Never import it from product code.

/** An error class whose errors carry a `problem` code, such as `CacheError`. */
export type ProblemErrorClass = abstract new (
  ...args: never[]
) => Error & { readonly problem: unknown };

/**
 * Runs `run` and returns the `problem` of the error it throws, so a test can
 * compare plain codes. Any other error comes back as it is, and a run that
 * doesn't throw gives "no error", so a missing refusal fails the comparison.
 */
export async function problemOf(
  run: () => Promise<unknown>,
  errorClass: ProblemErrorClass,
): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error instanceof errorClass ? error.problem : error;
  }
  return "no error";
}
