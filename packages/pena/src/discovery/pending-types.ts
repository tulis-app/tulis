import type { SwapEvidence } from "../history/history-model.js";

/**
 * Pending groups: word pairs Tulis suggests as new variant groups, from
 * common sentence patterns that differ by one word and from swaps in the
 * history. They stay in the cache and never cause a flag until a writer
 * accepts one.
 */

/** Templates with more words than this are not compared for one-word differences. */
export const MAX_TEMPLATE_VARIANT_WORDS = 30;

/**
 * At most this many templates share one "same words but one" slot; the rest
 * of the slot is left out, so one crafted pattern can't make the pairing
 * quadratic.
 */
export const MAX_TEMPLATES_PER_SLOT = 50;

/** At most this many distinct word pairs are kept from the templates. */
export const MAX_TEMPLATE_VARIANT_PAIRS = 20_000;

/** Example template pairs kept per word pair. */
export const MAX_TEMPLATE_VARIANT_EXAMPLES = 3;

/** A word pair needs at least this many template pairs, or MIN_PENDING_SWAP_COMMITS commits, to become a pending group. */
export const MIN_PENDING_TEMPLATE_PAIRS = 2;

/** A word pair needs at least this many commits that swapped it, or MIN_PENDING_TEMPLATE_PAIRS template pairs. */
export const MIN_PENDING_SWAP_COMMITS = 2;

/** At most this many pending groups are kept, strongest first. */
export const MAX_PENDING_GROUPS = 500;

/** Two settled template texts that differ only by the pair's words. */
export interface TemplateVariantExample {
  /** The template that uses words[0]. */
  readonly first: string;
  /** The template that uses words[1]. */
  readonly second: string;
}

/** Two words that common templates use in the same place, with everything else the same. */
export interface TemplateVariantPair {
  /** Template word keys (templateWordKey), sorted (code unit order), never equal. */
  readonly words: readonly [string, string];
  /** Pairs of saved templates that differ only by these words, in one position. */
  readonly templatePairs: number;
  /** Over those template pairs, the sum of the smaller doc count of the two. */
  readonly docs: number;
  /** Up to MAX_TEMPLATE_VARIANT_EXAMPLES, strongest template pairs first. */
  readonly examples: readonly TemplateVariantExample[];
}

/** What comparing the saved templates gives back. */
export interface TemplateVariantResult {
  /** Most template pairs first, then most docs, then by words. */
  readonly pairs: readonly TemplateVariantPair[];
  /** Template pairs not counted because they made a new word pair after MAX_TEMPLATE_VARIANT_PAIRS were kept. */
  readonly pairsOverLimit: number;
  /** Templates left out of a slot because it already held MAX_TEMPLATES_PER_SLOT. */
  readonly slotOverflow: number;
}

/** Template evidence for a pending group. */
export interface PendingTemplateEvidence {
  readonly templatePairs: number;
  readonly docs: number;
  readonly examples: readonly TemplateVariantExample[];
}

/** A suggested variant group, waiting for a writer's answer. */
export interface PendingGroup {
  /** Valid as a variants.yaml group ID, unique among pending groups and the groups in use. */
  readonly id: string;
  /** In swap spelling, sorted (code unit order), never equal. */
  readonly words: readonly [string, string];
  /** Undefined when no template pair links the words. */
  readonly templates: PendingTemplateEvidence | undefined;
  /** Undefined when no stored swap links the words. */
  readonly history: SwapEvidence | undefined;
}

/** The pending groups of one `tulis index` run, as saved in the cache. */
export interface PendingGroups {
  /** Both kinds of evidence first, then the strongest, then by words. At most MAX_PENDING_GROUPS. */
  readonly groups: readonly PendingGroup[];
  /** Groups that passed every rule but were not kept because MAX_PENDING_GROUPS were. */
  readonly overLimit: number;
}
