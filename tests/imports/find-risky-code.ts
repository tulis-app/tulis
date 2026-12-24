// Tulis starts one program, git, and never runs text as code. This helper
// finds product code that could do otherwise, so the guard test can block it.
import ts from "typescript";
import {
  callKind,
  forEachNode,
  isGlobalObject,
  isModule,
  namesGlobal,
  stringValue,
  type Position,
} from "../network/parse-code.js";

const RISKY_MODULES = [
  "child_process",
  "vm",
  "inspector",
  "repl",
  "cluster",
  "module",
] as const;

const CODE_GLOBALS = ["eval", "Function"] as const;

/** Members of `process` that load a module or start a program without an import. */
const PROCESS_MEMBERS = ["binding", "_linkedBinding", "dlopen", "execve"];

/** Test helpers: the test-support folders, and files named for it in the CLI. */
const TEST_SUPPORT = /(?:^|[/-])test-support(?:\/|\.[cm]?[jt]sx?$)/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

export type Rule =
  | (typeof RISKY_MODULES)[number]
  | (typeof CODE_GLOBALS)[number]
  | "computed import"
  | "process member"
  | "shell"
  | "test code";

export interface RiskyUse extends Position {
  rule: Rule;
}

export interface SourceFile {
  /** Repo-relative, with "/" separators. */
  path: string;
  text: string;
}

export interface Allowance {
  path: string;
  rule: Rule;
  reason: string;
}

/** True for the code a package ships: not tests, test helpers or the testkit. */
export function isProductFile(path: string): boolean {
  return (
    /^packages\/(?!testkit\/)[^/]+\/src\//.test(path) &&
    !TEST_FILE.test(path) &&
    !TEST_SUPPORT.test(path)
  );
}

function moduleRule(specifier: ts.Node): Rule | undefined {
  const name = stringValue(specifier);
  if (name === undefined) return undefined;
  // The text of a data: address is itself the code that runs.
  if (/^\s*data:/i.test(name)) return "eval";
  // Test code is not scanned, so product code must not lean on it.
  if (
    isModule(name, ["@tulis/testkit"]) ||
    TEST_FILE.test(name) ||
    TEST_SUPPORT.test(name)
  ) {
    return "test code";
  }
  return RISKY_MODULES.find((module) => isModule(name, [module]));
}

/** `import type` and `export type` load nothing. */
function isTypeOnly(
  node: ts.ImportDeclaration | ts.ExportDeclaration,
): boolean {
  if (ts.isExportDeclaration(node)) return node.isTypeOnly;
  return node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
}

function loadRule(node: ts.Node): Rule | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (isTypeOnly(node) || node.moduleSpecifier === undefined) {
      return undefined;
    }
    return moduleRule(node.moduleSpecifier);
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    !node.isTypeOnly &&
    ts.isExternalModuleReference(node.moduleReference)
  ) {
    return moduleRule(node.moduleReference.expression);
  }
  if (!ts.isCallExpression(node) || callKind(node) === undefined) {
    return undefined;
  }
  const argument = node.arguments[0];
  if (argument === undefined) return undefined;
  if (stringValue(argument) === undefined) return "computed import";
  return moduleRule(argument);
}

/** The expression inside brackets, `as`, `satisfies`, `<Type>` and `!`. */
function unwrapped(node: ts.Expression): ts.Expression {
  let inner = node;
  while (
    ts.isParenthesizedExpression(inner) ||
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isTypeAssertionExpression(inner) ||
    ts.isNonNullExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

/** A global object, also in brackets, with a type, or as `globalThis.global`. */
function isGlobalValue(node: ts.Expression): boolean {
  const inner = unwrapped(node);
  if (isGlobalObject(inner)) return true;
  return (
    ts.isPropertyAccessExpression(inner) &&
    isGlobalObject(inner.name) &&
    isGlobalValue(inner.expression)
  );
}

/** `process`, by name or through a global object. */
function isProcess(node: ts.Expression): boolean {
  const inner = unwrapped(node);
  if (ts.isIdentifier(inner)) return inner.text === "process";
  return (
    ts.isPropertyAccessExpression(inner) &&
    inner.name.text === "process" &&
    isGlobalValue(inner.expression)
  );
}

/** Loading a module by a way that hides its name from `loadRule`. */
function hiddenLoadRule(node: ts.Node): Rule | undefined {
  if (ts.isIdentifier(node)) {
    const hides = node.text === "require" || node.text === "getBuiltinModule";
    if (!hides) return undefined;
    // `require("x")` and `process.getBuiltinModule("x")` show the name.
    const callee = node.text === "require" ? node : node.parent;
    const call = callee.parent;
    const shown =
      ts.isCallExpression(call) &&
      call.expression === callee &&
      callKind(call) !== undefined;
    return shown ? undefined : "computed import";
  }
  if (
    ts.isElementAccessExpression(node) &&
    ["require", "getBuiltinModule"].includes(accessedName(node) ?? "")
  ) {
    return "computed import";
  }
  return undefined;
}

function processRule(node: ts.Node): Rule | undefined {
  if (
    !ts.isPropertyAccessExpression(node) &&
    !ts.isElementAccessExpression(node)
  ) {
    return undefined;
  }
  const name = accessedName(node);
  return name !== undefined &&
    PROCESS_MEMBERS.includes(name) &&
    isProcess(node.expression)
    ? "process member"
    : undefined;
}

/** `eval` and `Function` as values, by name or through a global object. */
function codeRule(node: ts.Node): Rule | undefined {
  if (ts.isIdentifier(node)) {
    const parent = node.parent;
    const isType =
      ts.isTypeReferenceNode(parent) ||
      ts.isExpressionWithTypeArguments(parent) ||
      ts.isTypeQueryNode(parent);
    if (isType || !namesGlobal(node)) return undefined;
    return CODE_GLOBALS.find((name) => name === node.text);
  }
  if (
    (ts.isPropertyAccessExpression(node) && !isGlobalObject(node.expression)) ||
    ts.isElementAccessExpression(node)
  ) {
    if (!isGlobalValue(node.expression)) return undefined;
    const key = accessedName(node);
    // A computed name could be any global.
    if (key === undefined) return "eval";
    return CODE_GLOBALS.find((name) => name === key);
  }
  // Every function's constructor is `Function`.
  if (
    (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
    accessedName(unwrapped(node.expression)) === "constructor"
  ) {
    return "Function";
  }
  // `{ "eval": true }` makes a worker run its text as code.
  if (
    ts.isPropertyAssignment(node) &&
    !ts.isIdentifier(node.name) &&
    propertyName(node.name) === "eval"
  ) {
    return "eval";
  }
  return undefined;
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return stringValue(name.expression);
  return stringValue(name);
}

function accessedName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) {
    return stringValue(node.argumentExpression);
  }
  return undefined;
}

/**
 * `exec` and `execSync` always start a shell. An import of the whole module
 * could reach them under any name.
 */
function importsShell(node: ts.Node): boolean {
  const declaration = ts.findAncestor(node, ts.isImportDeclaration);
  if (declaration === undefined || isTypeOnly(declaration)) return false;
  if (moduleRule(declaration.moduleSpecifier) !== "child_process") return false;
  if (ts.isImportSpecifier(node)) {
    const name = (node.propertyName ?? node.name).text;
    return ["exec", "execSync", "default"].includes(name);
  }
  return (
    ts.isNamespaceImport(node) ||
    (ts.isImportClause(node) && node.name !== undefined)
  );
}

/** A `shell` key in an object, or set on one later. */
function setsShell(node: ts.Node): boolean {
  if (
    (ts.isPropertyAssignment(node) ||
      ts.isShorthandPropertyAssignment(node) ||
      ts.isGetAccessorDeclaration(node)) &&
    ts.isObjectLiteralExpression(node.parent)
  ) {
    return propertyName(node.name) === "shell";
  }
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
    accessedName(node.left) === "shell"
  );
}

export function findRiskyCode(
  fileName: string,
  sourceText: string,
): RiskyUse[] {
  const found: RiskyUse[] = [];
  forEachNode(fileName, sourceText, (node, at) => {
    const rule =
      loadRule(node) ??
      hiddenLoadRule(node) ??
      processRule(node) ??
      codeRule(node) ??
      (importsShell(node) || setsShell(node) ? "shell" : undefined);
    if (rule !== undefined) found.push({ ...at(), rule });
  });
  return found;
}

/**
 * What the product files do without leave, and the allow list entries that no
 * file needs any more.
 */
export function guardProblems(
  files: readonly SourceFile[],
  allowed: readonly Allowance[],
): string[] {
  const problems: string[] = [];
  const used = new Set<Allowance>();
  for (const file of files) {
    for (const use of findRiskyCode(file.path, file.text)) {
      const allowance = allowed.find(
        (entry) => entry.path === file.path && entry.rule === use.rule,
      );
      if (allowance === undefined) {
        problems.push(
          `${file.path}:${String(use.line)}:${String(use.column)} ${use.rule}`,
        );
      } else {
        used.add(allowance);
      }
    }
  }
  for (const entry of allowed) {
    if (!used.has(entry)) {
      problems.push(`unused allow list entry: ${entry.path} ${entry.rule}`);
    }
  }
  return problems;
}
