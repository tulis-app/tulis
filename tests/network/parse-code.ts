// What the source guards share: reading a code file into a syntax tree and
// recognising module loads and globals in it.
import ts from "typescript";

export interface Position {
  line: number; // 1-based
  column: number; // 1-based
}

const GLOBAL_OBJECTS: readonly string[] = [
  "globalThis",
  "global",
  "self",
  "window",
];

function scriptKindFor(fileName: string): ts.ScriptKind {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (
    lower.endsWith(".js") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs")
  ) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

/** Calls `report` for every node of the file, with where the node starts. */
export function forEachNode(
  fileName: string,
  sourceText: string,
  report: (node: ts.Node, at: () => Position) => void,
): void {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(fileName),
  );
  const visit = (node: ts.Node): void => {
    report(node, () => {
      const position = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile),
      );
      return { line: position.line + 1, column: position.character + 1 };
    });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

/** True for `name` and its subpaths, with or without "node:". */
export function isModule(name: string, modules: readonly string[]): boolean {
  const bare = name.startsWith("node:") ? name.slice("node:".length) : name;
  return modules.some(
    (module) => bare === module || bare.startsWith(`${module}/`),
  );
}

export function stringValue(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return undefined;
}

type CallKind = "require" | "import" | "getBuiltinModule";

/** Which way of loading a module this call is, if it is one. */
export function callKind(call: ts.CallExpression): CallKind | undefined {
  const callee = call.expression;
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return "import";
  if (ts.isIdentifier(callee) && callee.text === "require") return "require";
  if (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "process" &&
    callee.name.text === "getBuiltinModule"
  ) {
    return "getBuiltinModule";
  }
  return undefined;
}

export function isGlobalObject(node: ts.Node): boolean {
  return ts.isIdentifier(node) && GLOBAL_OBJECTS.includes(node.text);
}

/**
 * False for the name in `other.name`, which belongs to `other`. True for every
 * other use of the identifier, `globalThis.name` included.
 */
export function namesGlobal(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return isGlobalObject(parent.expression);
  }
  return true;
}
