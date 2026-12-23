/**
 * Whole percent, rounded to the nearest; "<1%" for a share above 0 but under
 * 1%. A share below the threshold never shows at or above the threshold
 * percent (0.796 with threshold 0.8 shows 79%, not 80%). Only a share of
 * exactly 1 shows "100%"; any smaller share that would round to it shows
 * ">99%".
 */
export function formatShare(share: number, threshold: number): string {
  const percent = Math.min(100, Math.max(0, share * 100));
  if (percent > 0 && percent < 1) return "<1%";
  // The small allowance absorbs float noise such as 0.58 * 100 = 57.999...
  let whole = Math.round(percent + 1e-9);
  // Only a unanimous share shows 100%.
  if (share < 1 && whole >= 100) return ">99%";
  if (share < threshold - 1e-9) {
    const highestBelow = Math.ceil(threshold * 100 - 1e-9) - 1;
    whole = Math.min(whole, highestBelow);
  }
  return `${String(whole)}%`;
}
