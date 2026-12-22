function twoDigits(n: number): string {
  return String(n).padStart(2, "0");
}

/** The writer's local day as "YYYY-MM-DD". */
export function localDay(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}
