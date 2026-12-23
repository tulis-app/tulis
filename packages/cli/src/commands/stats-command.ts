import { findCacheLocation, readStats } from "@tulis/pena";
import { FAILED_EXIT_CODE, failWithJson, printJson } from "../json-output.js";
import { openRepo } from "../repo-context.js";
import {
  statsDamagedMessage,
  statsNewerMessage,
  statsNoneMessage,
  statsReportLines,
} from "../stats-messages.js";
import { styleFor } from "../style.js";
import { readCliVersion } from "../version.js";
import { printLines, writeLines, type CommandInput } from "./command-input.js";
import { statsFields } from "./stats-json.js";

/** `tulis stats`: prints the counts kept for this repo. Records nothing. */
export async function runStatsCommand(input: CommandInput): Promise<number> {
  const { io } = input;
  const repo = await openRepo(io);
  const read = await readStats(await findCacheLocation(repo.runner));
  switch (read.kind) {
    case "missing":
      if (input.json) {
        printJson(input, [], statsFields(undefined, repo.notes.length));
        return 0;
      }
      io.stdout.write(`${statsNoneMessage()}\n`);
      writeLines(io, repo.notes);
      return 0;
    case "found": {
      if (input.json) {
        printJson(input, [], statsFields(read.stats, repo.notes.length));
        return 0;
      }
      const style = styleFor(io.stdout, io.env);
      printLines(io, statsReportLines(read.stats, readCliVersion(), style));
      writeLines(io, repo.notes);
      return 0;
    }
    case "damaged":
      if (input.json) {
        const message = statsDamagedMessage();
        return failWithJson(input, { code: "stats-damaged", message });
      }
      writeLines(io, [statsDamagedMessage(), ...repo.notes]);
      return FAILED_EXIT_CODE;
    case "newer":
      if (input.json) {
        const message = statsNewerMessage();
        const code = "stats-from-newer-version";
        return failWithJson(input, { code, message });
      }
      writeLines(io, [statsNewerMessage(), ...repo.notes]);
      return FAILED_EXIT_CODE;
  }
}
