const countFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

/** A whole number with commas in a fixed English format: "1,727". */
export function formatCount(n: number): string {
  return countFormat.format(n);
}

/** "1 doc", "2 docs", "1,727 docs". */
export function formatPlural(
  n: number,
  singular: string,
  plural: string = `${singular}s`,
): string {
  return `${formatCount(n)} ${n === 1 ? singular : plural}`;
}
