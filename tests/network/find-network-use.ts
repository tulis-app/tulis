// Tulis promises writers that nothing leaves their machine. This helper finds
// code that could use the network, so the network guard test can block it.
import ts from "typescript";
import {
  callKind,
  forEachNode,
  isGlobalObject,
  isModule,
  namesGlobal,
  stringValue,
  type Position,
} from "./parse-code.js";

export interface NetworkUse extends Position {
  what: string;
}

const NETWORK_MODULES: readonly string[] = [
  "http",
  "https",
  "http2",
  "net",
  "tls",
  "dgram",
  "dns",
  "undici",
];

const NETWORK_GLOBALS: readonly string[] = ["fetch", "WebSocket"];

// Strict on purpose: any identifier named like a network global is reported,
// even a local function called `fetch`. Only `obj.fetch` on other objects
// (for example `git.fetch()`) is allowed.
function isNetworkGlobalIdentifier(node: ts.Identifier): boolean {
  return NETWORK_GLOBALS.includes(node.text) && namesGlobal(node);
}

function isNetworkGlobalElementAccess(
  node: ts.ElementAccessExpression,
): string | undefined {
  if (!isGlobalObject(node.expression)) return undefined;
  const key = stringValue(node.argumentExpression);
  if (key !== undefined && NETWORK_GLOBALS.includes(key)) return key;
  return undefined;
}

function describeModule(node: ts.Node): string | undefined {
  const name = stringValue(node);
  if (name !== undefined && isModule(name, NETWORK_MODULES)) {
    return `imports "${name}"`;
  }
  return undefined;
}

function describeCall(call: ts.CallExpression): string | undefined {
  const kind = callKind(call);
  if (kind === undefined) return undefined;
  const argument = call.arguments[0];
  if (argument === undefined) return undefined;
  if (stringValue(argument) === undefined) {
    return `computed module name in ${kind}`;
  }
  return describeModule(argument);
}

function describeNode(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier
      ? describeModule(node.moduleSpecifier)
      : undefined;
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  ) {
    return describeModule(node.moduleReference.expression);
  }
  if (ts.isCallExpression(node)) return describeCall(node);
  if (ts.isIdentifier(node) && isNetworkGlobalIdentifier(node)) {
    return `uses global "${node.text}"`;
  }
  // `createRequire` makes a require function under any name, which the
  // guard can't follow, so any use of it is reported.
  if (ts.isIdentifier(node) && node.text === "createRequire") {
    return "uses createRequire";
  }
  if (ts.isElementAccessExpression(node)) {
    const key = isNetworkGlobalElementAccess(node);
    if (key !== undefined) return `uses global "${key}"`;
  }
  return undefined;
}

export function findNetworkUse(
  fileName: string,
  sourceText: string,
): NetworkUse[] {
  const found: NetworkUse[] = [];
  forEachNode(fileName, sourceText, (node, at) => {
    const what = describeNode(node);
    if (what !== undefined) found.push({ ...at(), what });
  });
  return found;
}
