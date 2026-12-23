import { findCacheLocation, readStats } from "@tulis/pena";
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

const FAILED_EXIT_CODE = 2;

/** `tulis stats`: prints the counts kept for this repo. Records nothing. */
export async function runStatsCommand(input: CommandInput): Promise<number> {
  const { io } = input;
  const repo = await openRepo(io);
  const read = await readStats(await findCacheLocation(repo.runner));
  switch (read.kind) {
    case "missing":
      io.stdout.write(`${statsNoneMessage()}\n`);
      writeLines(io, repo.notes);
      return 0;
    case "found": {
      const style = styleFor(io.stdout, io.env);
      printLines(io, statsReportLines(read.stats, readCliVersion(), style));
      writeLines(io, repo.notes);
      return 0;
    }
    case "damaged":
      writeLines(io, [statsDamagedMessage(), ...repo.notes]);
      return FAILED_EXIT_CODE;
    case "newer":
      writeLines(io, [statsNewerMessage(), ...repo.notes]);
      return FAILED_EXIT_CODE;
  }
}
