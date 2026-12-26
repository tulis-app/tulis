// The script of the report's page. It is packed into one file for the page.

import { parseToReport, type FromReport } from "./page-messages.js";
import { createReportView } from "./report-view.js";

// VS Code gives the page this function, and it may be called only once.
declare function acquireVsCodeApi(): {
  postMessage(message: FromReport): void;
  setState(state: { readonly folder: string }): void;
};

const vscode = acquireVsCodeApi();
const root = document.getElementById("report");

if (root !== null) {
  const show = createReportView(root, (message) => {
    vscode.postMessage(message);
  });
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    const message = parseToReport(event.data);
    if (message !== undefined) {
      // Kept by VS Code, so the page can come back after a restart.
      vscode.setState({ folder: message.folder });
      show(message);
    }
  });
  vscode.postMessage({ kind: "ready" });
}
