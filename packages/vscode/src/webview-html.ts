// The HTML of Tulis's own pages: an empty place for the page's script to fill,
// under a policy that lets nothing else run or load.
import { Uri, type Webview } from "vscode";

/**
 * `name` is the page's: its place is <main id="name">, and its script and
 * style sheet are name.js and name.css in `folder`.
 */
export function webviewHtml(
  webview: Webview,
  folder: Uri,
  name: "panel" | "report",
): string {
  const nonce = crypto.randomUUID();
  const address = (file: string) =>
    webview.asWebviewUri(Uri.joinPath(folder, file)).toString();
  const policy = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<title>Tulis</title>
<link rel="stylesheet" href="${address(`${name}.css`)}">
</head>
<body><main id="${name}"></main><script nonce="${nonce}" src="${address(`${name}.js`)}"></script></body>
</html>
`;
}
