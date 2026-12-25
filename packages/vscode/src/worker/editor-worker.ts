// The worker thread that runs the engine, so the editor never freezes.
import { parentPort, workerData } from "node:worker_threads";
import { createEvidenceFinder } from "./evidence-finder.js";
import { createFolderIndexer } from "./folder-indexer.js";
import { createFolderTurns } from "./folder-turns.js";
import { parseRequest, parseSetup, type EngineReply } from "./messages.js";
import { createPageChecker } from "./page-checker.js";

const setup = parseSetup(workerData);
if (setup === undefined || parentPort === null) {
  throw new Error("The worker was not started the way it expects.");
}
const port = parentPort;
const indexer = createFolderIndexer(setup);
const turns = createFolderTurns(indexer);
const checker = createPageChecker(setup, turns);
const finder = createEvidenceFinder(setup, turns);

function answer(reply: EngineReply): void {
  port.postMessage(reply);
}

port.on("message", (value: unknown) => {
  const request = parseRequest(value);
  if (request === undefined) {
    // A bug on our side: failing loudly beats leaving a request unanswered.
    throw new Error("The worker got a message it can't read.");
  }
  const { id } = request;
  if (request.kind === "index") {
    void indexer.index(request.folder).then((outcome) => {
      answer({ kind: "index-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "check") {
    void checker.check(request).then((outcome) => {
      answer({ kind: "check-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "evidence") {
    void finder.find(request).then((outcome) => {
      answer({ kind: "evidence-reply", id, outcome });
    });
    return;
  }
  void finder.read(request).then((outcome) => {
    answer({ kind: "example-reply", id, outcome });
  });
});
