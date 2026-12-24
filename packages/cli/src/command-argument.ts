/**
 * How a value from the repo or the command line goes into a command that Tulis
 * prints for the writer to copy.
 */
import { toSafeText } from "@tulis/pena";

/** A value that can be typed in a shell command without quotes. */
const PLAIN_ARGUMENT = /^[A-Za-z0-9._/\\-]*$/;
/**
 * A value that stays plain text inside double quotes in sh, bash, zsh,
 * PowerShell and cmd. An allow list, so a character nobody thought of is out.
 * "&" is out too: PowerShell can pass a value on to a .cmd file without its
 * quotes, and cmd would then run what follows the "&" as a command.
 */
const QUOTABLE_ARGUMENT = /^[\p{L}\p{M}\p{Nd} ._/\\();,'+=@#[\]{}~:-]*$/u;
/** A longer value is cut when printed, so a command could not carry it. */
const ARGUMENT_OPTIONS = { maxLength: 300 };

/**
 * The value as it is, in double quotes when it needs them, or `placeholder`
 * when a pasted command could not carry it safely.
 */
export function commandArgument(value: string, placeholder: string): string {
  // A value that is changed to print it would not work in a command. A last
  // backslash would take the closing quote or the next space with it.
  if (toSafeText(value, ARGUMENT_OPTIONS) !== value || value.endsWith("\\")) {
    return placeholder;
  }
  if (PLAIN_ARGUMENT.test(value)) return value;
  return QUOTABLE_ARGUMENT.test(value) ? `"${value}"` : placeholder;
}
