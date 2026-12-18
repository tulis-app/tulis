/**
 * Words that are never variants of each other. A word pair is not suggested
 * as a group when both words are in one of these sets. Lower case; compared
 * in swap spelling.
 */

/** Opposite values: a switch is on or off, a claim true or false. */
const TRUE_FALSE = ["true", "false"];
const YES_NO = ["yes", "no"];
const ON_OFF = ["on", "off"];
const ENABLED_DISABLED = ["enabled", "disabled"];
const ENABLE_DISABLE = ["enable", "disable"];

/** Release stages of a feature: each names a different stage. */
const FEATURE_STATES = [
  "alpha",
  "beta",
  "stable",
  "ga",
  "deprecated",
  "preview",
  "experimental",
];

/** Number words: each names a different number. */
const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
];

/** Ordinal words: each names a different place in a list. */
const ORDINAL_WORDS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
];

/** Days of the week (full names). */
const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

/** Months of the year (full names). */
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** Labels of note boxes: each box says something different to the reader. */
const NOTE_BOXES = [
  "note",
  "tip",
  "info",
  "warning",
  "caution",
  "danger",
  "important",
  "alert",
];

/** Opposites: each pair means the reverse of the other, so swapping one for the other changes the meaning. */
const OPPOSITES: readonly (readonly string[])[] = [
  ["open", "close"],
  ["create", "delete"],
  ["add", "remove"],
  ["show", "hide"],
  ["start", "stop"],
  ["before", "after"],
  ["increase", "decrease"],
  ["upload", "download"],
  ["import", "export"],
  ["allow", "deny"],
  ["input", "output"],
  ["read", "write"],
  ["left", "right"],
  ["top", "bottom"],
  ["first", "last"],
  ["install", "uninstall"],
  ["lock", "unlock"],
  ["include", "exclude"],
  ["public", "private"],
  ["internal", "external"],
  ["primary", "secondary"],
  ["success", "failure"],
  ["less", "more"],
  ["greater", "less"],
  ["minimum", "maximum"],
  ["min", "max"],
  ["older", "newer"],
];

/** Every set; a pair is left out when both words are in one of them. */
export const FIXED_WORD_SETS: readonly (readonly string[])[] = [
  TRUE_FALSE,
  YES_NO,
  ON_OFF,
  ENABLED_DISABLED,
  ENABLE_DISABLE,
  FEATURE_STATES,
  NUMBER_WORDS,
  ORDINAL_WORDS,
  WEEKDAYS,
  MONTHS,
  NOTE_BOXES,
  ...OPPOSITES,
];
