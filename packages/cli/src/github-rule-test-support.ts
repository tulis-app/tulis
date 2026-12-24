/** GitHub's rule for the commands in a step's log, for tests of what Tulis prints. */

export interface Command {
  readonly name: string;
  readonly properties: Readonly<Record<string, string>>;
}

function unescapeProperty(text: string): string {
  return text
    .replaceAll("%0D", "\r")
    .replaceAll("%0A", "\n")
    .replaceAll("%3A", ":")
    .replaceAll("%2C", ",")
    .replaceAll("%25", "%");
}

/**
 * The commands GitHub's runner would find in a step's output: `::name ...::`
 * at the start of a line after white space, else `##[name]` anywhere in it.
 * Stricter than the runner, which only acts on the names it knows.
 */
export function commandsIn(output: string): Command[] {
  const found: Command[] = [];
  for (const line of output.split(/\r\n|\r|\n/)) {
    const start = line.replace(/^[\s\u0085]+/, "");
    const end = start.indexOf("::", 2);
    if (start.startsWith("::") && end >= 0) {
      const head = start.slice(2, end);
      const space = head.indexOf(" ");
      const properties: Record<string, string> = {};
      const listed = space < 0 ? [] : head.slice(space + 1).split(",");
      for (const entry of listed) {
        const at = entry.indexOf("=");
        properties[entry.slice(0, at)] = unescapeProperty(entry.slice(at + 1));
      }
      const name = space < 0 ? head : head.slice(0, space);
      found.push({ name, properties });
    } else if (line.includes("##[")) {
      found.push({ name: `old form in: ${line}`, properties: {} });
    }
  }
  return found;
}
