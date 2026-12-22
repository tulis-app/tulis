export type Fields = Readonly<Record<string, unknown>>;

/** The own fields of a plain object with exactly these keys, or undefined. */
export function fieldsOf(
  value: unknown,
  keys: readonly string[],
): Fields | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries: [string, unknown][] = Object.entries(value);
  if (entries.length !== keys.length) {
    return undefined;
  }
  const fields: Record<string, unknown> = {};
  for (const [name, item] of entries) {
    if (!keys.includes(name)) {
      return undefined;
    }
    fields[name] = item;
  }
  return fields;
}

/** A whole number from `least` up that JSON can hold exactly. */
export function isCount(value: unknown, least: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= least;
}
