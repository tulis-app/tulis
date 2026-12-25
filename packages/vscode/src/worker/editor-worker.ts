// The worker thread that runs the engine, so the editor never freezes.
import { parentPort, workerData } from "node:worker_threads";
import { createFolderIndexer } from "./folder-indexer.js";
import { parseRequest, parseSetup, type EngineReply } from "./messages.js";
import { createPageChecker } from "./page-checker.js";

const setup = parseSetup(workerData);
if (setup === undefined || parentPort === null) {
  throw new Error("The worker was not started the way it expects.");
}
const port = parentPort;
const indexer = createFolderIndexer(setup);
const checker = createPageChecker(setup, indexer);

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
  void checker.check(request).then((outcome) => {
    answer({ kind: "check-reply", id, outcome });
  });
});
