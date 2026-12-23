/** The fields `tulis dismiss --format json` prints for a saved dismissal. */
import { DISMISSALS_TO_HIDE } from "@tulis/pena";
import { plainCheckName } from "../messages.js";

/** `total` is the team's dismissals of this check, this one included. */
export function dismissSavedFields(
  checkId: string,
  total: number,
  fileName: string,
): Record<string, unknown> {
  return {
    status: "saved",
    checkId,
    name: plainCheckName(checkId),
    dismissals: total,
    hidesAt: DISMISSALS_TO_HIDE,
    hidden: total >= DISMISSALS_TO_HIDE,
    file: `.tulis/decisions/${fileName}`,
  };
}
