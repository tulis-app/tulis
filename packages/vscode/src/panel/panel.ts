// The script of the side panel's page. It is packed into one file for the page.

import { createPanelList } from "./panel-list.js";
import { parseToPanel, type FromPanel } from "./panel-messages.js";

// VS Code gives the page this function, and it may be called only once.
declare function acquireVsCodeApi(): {
  postMessage(message: FromPanel): void;
};

const vscode = acquireVsCodeApi();
const root = document.getElementById("panel");

if (root !== null) {
  const show = createPanelList(root, (message) => {
    vscode.postMessage(message);
  });
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    const message = parseToPanel(event.data);
    if (message !== undefined) {
      show(message);
    }
  });
  vscode.postMessage({ kind: "ready" });
}
