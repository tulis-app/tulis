import { fileURLToPath } from "node:url";
import { parseDemoArgs, runDemo } from "./run-demo.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

const parsed = parseDemoArgs(process.argv.slice(2));
if ("usage" in parsed) {
  console.error(parsed.usage);
  process.exitCode = 2;
} else {
  process.exitCode = await runDemo({
    repoRoot: root,
    format: parsed.format,
    io: {
      stdout: { write: (text) => process.stdout.write(text) },
      stderr: { write: (text) => process.stderr.write(text) },
    },
  });
}
