// The worker thread that runs the engine, so the editor never freezes.
import { parentPort, workerData } from "node:worker_threads";
import { createBranchChooser } from "./branch-chooser.js";
import { createCacheClearer } from "./cache-clearer.js";
import { createDismisser } from "./dismisser.js";
import { createFixCounter } from "./fix-counter.js";
import { createEvidenceFinder } from "./evidence-finder.js";
import { createFolderIndexer } from "./folder-indexer.js";
import { createFolderLearning } from "./folder-learning.js";
import { createFolderTurns } from "./folder-turns.js";
import { parseRequest, parseSetup, type EngineReply } from "./messages.js";
import { createPageChecker } from "./page-checker.js";
import { createPairAnswerer } from "./pair-answerer.js";
import { openDiscovery } from "./pair-discovery.js";
import { createPairFinder } from "./pair-finder.js";
import { createReportBuilder } from "./report-builder.js";
import { createTermChooser } from "./term-chooser.js";
import { throttleProgress } from "./progress-throttle.js";

const setup = parseSetup(workerData);
if (setup === undefined || parentPort === null) {
  throw new Error("The worker was not started the way it expects.");
}
const port = parentPort;
const indexer = createFolderIndexer(setup);
const turns = createFolderTurns(indexer);
const checker = createPageChecker(setup, turns);
const finder = createEvidenceFinder(setup, turns);
// Saving a decision never waits for the folder to be learned, but two are
// never saved at once.
const saves = createFolderTurns({ settled: () => Promise.resolve() });
const dismisser = createDismisser(setup, saves, turns);
const pairFinder = createPairFinder(setup, turns);
const answerer = createPairAnswerer(setup, saves, turns);
const counter = createFixCounter(setup, turns);
const branches = createBranchChooser(setup, saves);
const learning = createFolderLearning({
  indexer,
  turns,
  discover: (folder) => openDiscovery(setup, folder),
});
const clearer = createCacheClearer(setup, turns, learning);
const reports = createReportBuilder(setup, turns);
const terms = createTermChooser(setup, saves, turns);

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
    const progress = throttleProgress(({ done, total }) => {
      answer({ kind: "index-progress", id, done, total });
    });
    void learning.learn(request.folder, progress).then((outcome) => {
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
  if (request.kind === "example") {
    void finder.read(request).then((outcome) => {
      answer({ kind: "example-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "count") {
    // Answered at once: the folder's turn can be long.
    void counter.count(request);
    answer({ kind: "count-reply", id });
    return;
  }
  if (request.kind === "report") {
    void reports.build(request.folder).then((outcome) => {
      answer({ kind: "report-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "clear") {
    void clearer.clear(request.folder).then((outcome) => {
      answer({ kind: "clear-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "terms") {
    void terms.list(request).then((outcome) => {
      answer({ kind: "terms-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "choose-term") {
    void terms.choose(request).then((outcome) => {
      answer({ kind: "choose-term-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "branches") {
    // Reads nothing an index holds, so it takes no turn.
    void branches.list(request.folder).then((outcome) => {
      answer({ kind: "branches-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "choose-branch") {
    void branches.choose(request).then((outcome) => {
      answer({ kind: "choose-branch-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "dismiss") {
    void dismisser.dismiss(request).then((outcome) => {
      answer({ kind: "dismiss-reply", id, outcome });
    });
    return;
  }
  if (request.kind === "pairs") {
    const { folder } = request;
    // An empty turn first: after it, a learning asked for earlier is done and
    // its look for word pairs has started, so that look can be waited for.
    void turns
      .run(folder, () => Promise.resolve())
      .then(() => learning.discovered(folder))
      .then(() => pairFinder.find(request))
      .then((outcome) => {
        answer({ kind: "pairs-reply", id, outcome });
      });
    return;
  }
  void answerer.answer(request).then((outcome) => {
    answer({ kind: "answer-reply", id, outcome });
  });
});
