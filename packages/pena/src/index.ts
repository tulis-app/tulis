// Placeholder that proves the package wiring, to be replaced by real code.
export const engineName = "Pena";

export {
  findGit,
  resolveGitPath,
  parseGitVersion,
  isSupportedGitVersion,
  GitSetupError,
  MIN_GIT_VERSION,
} from "./git/find-git.js";
export type {
  GitExecutable,
  GitVersion,
  GitSetupProblem,
  FindGitOptions,
} from "./git/find-git.js";
export {
  createGitRunner,
  buildGitArgs,
  isGitCommand,
  GIT_COMMANDS,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  GIT_CONFIG_QUERIES,
  GitCommandError,
  isNotFoundExit,
} from "./git/git-runner.js";
export type {
  GitCommand,
  GitRunOptions,
  GitStartOptions,
  GitRunner,
  GitProcess,
  GitExit,
  GitFailure,
  GitConfigQuery,
} from "./git/git-runner.js";
export { findRepoRoot } from "./git/repo-root.js";
export type { RepoRootResult } from "./git/repo-root.js";
export {
  isValidBranchName,
  checkBranchName,
  isObjectId,
  checkObjectId,
  parseSingleCommitId,
} from "./git/ref-name.js";
export { listBranches } from "./git/list-branches.js";
export { resolveBaseCommit, BaseCommitError } from "./git/base-commit.js";
export type { BaseCommitProblem } from "./git/base-commit.js";
export {
  resolveProdRef,
  prodRefCandidates,
  NoProdRefError,
  PROD_REMOTE,
} from "./git/prod-ref.js";
export type { ProdRef, ProdRefSource } from "./git/prod-ref.js";
export {
  listTree,
  parseLsTree,
  parseLsTreeRecords,
  isSafeTreePath,
} from "./git/list-tree.js";
export {
  openBlobReader,
  DEFAULT_MAX_BLOB_BYTES,
  DEFAULT_READ_TIMEOUT_MS,
} from "./git/blob-reader.js";
export type {
  BlobReader,
  BlobReaderOptions,
  BlobResult,
} from "./git/blob-reader.js";
export type {
  TreeListing,
  TreeFile,
  SkippedTreeEntry,
  SkipReason,
  LsTreeRecord,
} from "./git/list-tree.js";
export { toSafeText } from "./git/safe-text.js";
export type { SafeTextOptions } from "./git/safe-text.js";
export { classifyTreeMode, TREE_ENTRY_OBJECT_TYPE } from "./git/tree-entry.js";
export type { TreeEntryKind } from "./git/tree-entry.js";
export { diffTrees, parseDiffTree } from "./git/diff-tree.js";
export type { TreeDiff, TreeChange, TreeChangeKind } from "./git/diff-tree.js";
export { resolveHead, findMergeBase } from "./git/merge-base.js";
export { readCommitDate } from "./git/commit-date.js";
export { describeCommitAge, formatCommitDay } from "./report/commit-age.js";
export type { MergeBaseResult } from "./git/merge-base.js";
export { readFileAtCommit } from "./git/read-at-commit.js";
export type { FileAtCommit } from "./git/read-at-commit.js";
export {
  detectCloneKind,
  isShallowRepository,
  isPartialClone,
  parsePromisorRemotes,
} from "./git/clone-kind.js";
export type { CloneKind } from "./git/clone-kind.js";
export {
  loadConfig,
  formatIssue,
  ConfigError,
  CONFIG_FILE,
  MAX_CONFIG_BYTES,
} from "./config/load-config.js";
export type { LoadedConfig } from "./config/load-config.js";
export { checkConfig, MAX_ISSUES } from "./config/check-config.js";
export type { ConfigCheckResult } from "./config/check-config.js";
export {
  parseYaml,
  parseYamlDocument,
  serializeYamlDocument,
  YamlParseError,
  DEFAULT_MAX_YAML_BYTES,
  DEFAULT_MAX_YAML_ALIASES,
  DEFAULT_MAX_YAML_DEPTH,
} from "./config/parse-yaml.js";
export type {
  LineEnding,
  ParsedYaml,
  ParsedYamlDocument,
  ParseYamlOptions,
  SerializeYamlOptions,
  YamlPath,
} from "./config/parse-yaml.js";
export {
  DEFAULT_CONFIG,
  DEFAULT_EXCLUDES,
  LANGUAGE_CODES,
  effectiveExcludes,
} from "./config/config-defaults.js";
export {
  parseFileSize,
  KILOBYTE,
  MEGABYTE,
  MIN_MAX_FILE_SIZE,
  MAX_MAX_FILE_SIZE,
  DEFAULT_MAX_FILE_SIZE,
} from "./config/file-size.js";
export { CONFIG_FORMAT_VERSION } from "./config/config-types.js";
export { formatTeamIssue, TeamFileUseError } from "./config/team-issue.js";
export type { TeamIssue } from "./config/team-issue.js";
export {
  readFileVersion,
  MISSING_VERSION_MESSAGE,
  INVALID_VERSION_MESSAGE,
  newerVersionMessage,
} from "./config/file-version.js";
export type { FileVersion } from "./config/file-version.js";
export type {
  TulisConfig,
  DocTypesConfig,
  DocTypeRule,
  TuningConfig,
  ConfidenceWeights,
  ConfigIssue,
  ConfigPath,
  LineLookup,
} from "./config/config-types.js";
export {
  TULIS_FOLDER,
  TeamFileError,
  readTeamFile,
  listTeamFiles,
  writeTeamFile,
} from "./config/team-file.js";
export type {
  TeamPath,
  TeamFileRead,
  WriteTeamFileOptions,
} from "./config/team-file.js";
export {
  VARIANTS_FORMAT_VERSION,
  EMPTY_TEAM_VARIANTS,
} from "./config/variants-types.js";
export type {
  VariantSource,
  SynonymGroup,
  VerbNounGroup,
  VariantGroup,
  RejectedGroup,
  SeedPreference,
  TeamVariants,
} from "./config/variants-types.js";
export { checkVariants, rejectedKey } from "./config/check-variants.js";
export type { VariantsCheckResult } from "./config/check-variants.js";
export {
  VARIANTS_FILE,
  MAX_VARIANTS_BYTES,
  readVariantsFile,
  loadVariants,
} from "./config/load-variants.js";
export type { LoadedVariants, VariantsFile } from "./config/load-variants.js";
export {
  decisionsFileName,
  isDecisionsFileName,
} from "./config/writer-file.js";
export {
  DECISIONS_FORMAT_VERSION,
  DECISIONS_FOLDER,
} from "./config/decisions-types.js";
export type { Dismissal, WriterDecisions } from "./config/decisions-types.js";
export { checkDecisions } from "./config/check-decisions.js";
export type { DecisionsCheckResult } from "./config/check-decisions.js";
export {
  loadDecisions,
  readDecisionsFile,
  DECISIONS_FILE_PREFIX,
  MAX_DECISIONS_BYTES,
  MAX_DECISIONS_FILES,
  MAX_DECISIONS_WARNINGS,
} from "./config/load-decisions.js";
export type {
  LoadedDecisions,
  DecisionsFile,
} from "./config/load-decisions.js";
export type { TeamFileEditOutcome } from "./config/edit-team-file.js";
export { addConfirmedGroup, addRejectedGroup } from "./config/edit-variants.js";
export type { ConfirmedGroup } from "./config/edit-variants.js";
export { recordDismissal } from "./config/edit-decisions.js";
export { setProdBranch } from "./config/edit-config.js";
export { setPreferredTerm } from "./config/edit-preferred.js";
export { sumDismissals } from "./config/sum-dismissals.js";
export { dismissCheck } from "./config/dismiss-check.js";
export type { DismissOutcome } from "./config/dismiss-check.js";
export { readGitUserName } from "./git/writer-name.js";
export { knownCheckNames } from "./extract/known-check-names.js";
export { prepareDoc } from "./prepare/prepare-doc.js";
export type {
  PrepareOptions,
  PreparedSentence,
  PreparedBlock,
  PreparedTitle,
  PrepareWarning,
  PreparedDoc,
  SkippedDoc,
  PrepareResult,
} from "./prepare/prepare-doc.js";
export type { PrepareSkipReason } from "./prepare/prepare-doc.js";
export {
  createDocPreparer,
  PREPARE_TIME_LIMIT_MS,
} from "./prepare/doc-preparer.js";
export type {
  DocPreparer,
  DocPreparerOptions,
} from "./prepare/doc-preparer.js";
export { sentenceTags } from "./prepare/sentence-tags.js";
export { syntaxForPath } from "./markdown/parse-markdown.js";
export type {
  MarkdownSyntax,
  ParsedMarkdown,
  Frontmatter,
} from "./markdown/parse-markdown.js";
export { createProductNameMatcher } from "./markdown/product-names.js";
export type { ProductNameMatcher } from "./markdown/product-names.js";
export {
  LANGUAGE_FIELDS,
  MAX_FRONTMATTER_BYTES,
  MAX_FRONTMATTER_FIELDS,
  MAX_FRONTMATTER_VALUE_LENGTH,
} from "./markdown/frontmatter-data.js";
export type {
  FrontmatterData,
  FrontmatterWarning,
  FrontmatterWarningCode,
} from "./markdown/frontmatter-data.js";
export type {
  MaskedText,
  MaskedSegment,
  Placeholder,
  PlaceholderKind,
} from "./markdown/masked-text.js";
export type {
  SourceRange,
  IgnoredRange,
  IgnoreWarning,
  IgnoreWarningCode,
} from "./markdown/ignored-ranges.js";
export { MAX_IGNORE_CHECKS } from "./markdown/ignore-comment.js";
export type { LineColumn } from "./markdown/source-lines.js";
export type { ProseUnitKind } from "./markdown/prose-units.js";
export type { MaskableBlock } from "./markdown/mask-block.js";
export type { Token, TokenKind } from "./language/tokens.js";
export type {
  TaggedToken,
  PartOfSpeech,
  VerbForm,
} from "./language/tag-tokens.js";
export {
  MAX_OBSERVATION_VALUE_LENGTH,
  MAX_EVIDENCE_LENGTH,
  MAX_OBSERVATIONS_PER_EXTRACTOR,
} from "./extract/observation.js";
export type { Finding, Observation } from "./extract/observation.js";
export type {
  ExtractorScope,
  BlockContext,
  SentenceContext,
  DocumentExtractor,
  BlockExtractor,
  SentenceExtractor,
  Extractor,
} from "./extract/extractor.js";
export {
  createExtractorRegistry,
  ExtractorRegistryError,
} from "./extract/registry.js";
export type { ExtractorRegistry } from "./extract/registry.js";
export { runExtractors } from "./extract/run-extractors.js";
export type {
  ExtractionProblemKind,
  ExtractionProblem,
  ExtractionResult,
} from "./extract/run-extractors.js";
export { compileGlob, findGlobProblem, GlobError } from "./globs/glob.js";
export type { CompiledGlob, GlobProblem } from "./globs/glob.js";
export { isDocTypeName } from "./doc-types/doc-type-name.js";
export { createDocTypeResolver } from "./doc-types/resolve-doc-type.js";
export type { DocType, DocTypeResolver } from "./doc-types/resolve-doc-type.js";
export {
  parseSeedGroups,
  loadSeedGroups,
  SeedListError,
} from "./terms/seed-groups.js";
export { resolveVariantGroups } from "./terms/resolve-groups.js";
export type { ResolvedGroups } from "./terms/resolve-groups.js";
export { termKey } from "./terms/term-key.js";
export { chosenTermFor, groupForDimension } from "./terms/chosen-term.js";
export { listTermChoices } from "./terms/term-choices.js";
export type { TermChoice } from "./terms/term-choices.js";
export { inflectedForms } from "./terms/word-forms.js";
export { createTermMatcher } from "./terms/term-matcher.js";
export type {
  TermEntry,
  TermMatch,
  TermMatcher,
} from "./terms/term-matcher.js";
export { createSynonymExtractor } from "./terms/synonym-extractor.js";
export { createVerbNounExtractor } from "./terms/verb-noun-extractor.js";
export { rewriteTerm } from "./terms/term-rewrite.js";
export { termRole } from "./terms/verb-noun-role.js";
export type { TermRole } from "./terms/verb-noun-role.js";
export { findPurposeClause } from "./phrasing/purpose-clause.js";
export type {
  PurposeClause,
  PurposePosition,
} from "./phrasing/purpose-clause.js";
export { createPurposeClauseExtractor } from "./phrasing/purpose-clause-extractor.js";
export { headingCase } from "./headings/heading-case.js";
export type { HeadingCase } from "./headings/heading-case.js";
export { headingEndPunct } from "./headings/heading-end-punct.js";
export type { HeadingEndPunct } from "./headings/heading-end-punct.js";
export { createHeadingCaseExtractor } from "./headings/heading-case-extractor.js";
export type { HeadingCaseOptions } from "./headings/heading-case-extractor.js";
export {
  MAX_DOC_WORD_KEYS,
  MAX_TOTAL_WORD_KEYS,
  MAX_PROPER_NOUNS,
  MAX_PROPER_NOUN_KEY_LENGTH,
  PROPER_NOUN_MIN_USES,
  PROPER_NOUN_MIN_SHARE,
  PROPER_NOUN_MIN_DOCS,
  properNounKey,
  countWordCase,
  sumWordCase,
  learnProperNouns,
} from "./headings/proper-nouns.js";
export type { WordCaseCount, WordCaseTotal } from "./headings/proper-nouns.js";
export { createHeadingEndPunctExtractor } from "./headings/heading-end-punct-extractor.js";
export { findProcedures } from "./procedures/procedure-lists.js";
export type { Procedure, ProcedureStep } from "./procedures/procedure-lists.js";
export { stepStart } from "./procedures/step-start.js";
export type { StepStart } from "./procedures/step-start.js";
export { procedureNumbering } from "./procedures/numbering.js";
export type { ProcedureNumbering } from "./procedures/numbering.js";
export { stepEndPunct } from "./procedures/step-end-punct.js";
export type { StepEndPunct } from "./procedures/step-end-punct.js";
export { procedureIntro } from "./procedures/procedure-intro.js";
export type { ProcedureIntro } from "./procedures/procedure-intro.js";
export { createProcedureNumberingExtractor } from "./procedures/procedure-numbering-extractor.js";
export { createStepStartExtractor } from "./procedures/step-start-extractor.js";
export { createStepEndPunctExtractor } from "./procedures/step-end-punct-extractor.js";
export { createProcedureIntroExtractor } from "./procedures/procedure-intro-extractor.js";
export { createBuiltInExtractors } from "./extract/built-in-extractors.js";
export type { BuiltInExtractorOptions } from "./extract/built-in-extractors.js";
export { findAdmonitions } from "./admonitions/find-admonitions.js";
export type {
  Admonition,
  AdmonitionSyntax,
  AdmonitionLabel,
} from "./admonitions/find-admonitions.js";
export type { AdmonitionLabelFormat } from "./admonitions/label-format.js";
export { labelFormat } from "./admonitions/label-format.js";
export { createAdmonitionSyntaxExtractor } from "./admonitions/admonition-syntax-extractor.js";
export { createAdmonitionLabelFormatExtractor } from "./admonitions/admonition-label-format-extractor.js";
export { findCodeBlocks, codeFence } from "./code-blocks/find-code-blocks.js";
export type {
  BlockBefore,
  CodeBlock,
  CodeFence,
} from "./code-blocks/find-code-blocks.js";
export {
  LANGUAGE_GROUPS,
  languageGroup,
} from "./code-blocks/language-groups.js";
export type { LanguageGroup } from "./code-blocks/language-groups.js";
export {
  isOutputBlock,
  mixesCommandsAndOutput,
} from "./code-blocks/command-output.js";
export { shellPrompt } from "./code-blocks/shell-prompt.js";
export type { ShellPrompt } from "./code-blocks/shell-prompt.js";
export { createCodeFenceExtractor } from "./code-blocks/code-fence-extractor.js";
export { createCodeLangTagExtractor } from "./code-blocks/code-lang-tag-extractor.js";
export { createCodeLangNameExtractor } from "./code-blocks/code-lang-name-extractor.js";
export { createCodeShellPromptExtractor } from "./code-blocks/code-shell-prompt-extractor.js";
export { findUiLabels, UI_LABEL_VERBS } from "./ui-labels/ui-label-format.js";
export type { UiLabel, UiLabelFormat } from "./ui-labels/ui-label-format.js";
export { createUiFormatExtractor } from "./ui-labels/ui-format-extractor.js";
export { findIntro } from "./doc-shape/intro.js";
export type { IntroValue } from "./doc-shape/intro.js";
export { findHeadingSkip } from "./doc-shape/heading-skip.js";
export type { HeadingSkipValue } from "./doc-shape/heading-skip.js";
export { sectionName } from "./doc-shape/section-name.js";
export {
  createShapeIntroExtractor,
  createShapeHeadingSkipExtractor,
  createShapeSectionsExtractor,
} from "./doc-shape/shape-extractors.js";
export { CacheError } from "./cache/cache-error.js";
export type { CacheProblem } from "./cache/cache-error.js";
export { findCacheLocation } from "./cache/cache-location.js";
export type { CacheLocation } from "./cache/cache-location.js";
export {
  CACHE_FORMAT_VERSION,
  ANALYSIS_VERSION,
  createCacheKey,
} from "./cache/cache-key.js";
export type { CacheKey } from "./cache/cache-key.js";
export { openCache } from "./cache/open-cache.js";
export type { OpenCache } from "./cache/open-cache.js";
export type { CacheRead } from "./cache/cache-file.js";
export {
  writeBlobEntry,
  readBlobEntry,
  MAX_ENTRY_BYTES,
} from "./cache/blob-entries.js";
export {
  writeManifest,
  readManifest,
  MAX_MANIFEST_FILES,
  MAX_MANIFEST_BYTES,
} from "./cache/manifests.js";
export type { Manifest } from "./cache/manifests.js";
export { loadTeamSetup } from "./setup/load-team-setup.js";
export type { TeamSetup } from "./setup/load-team-setup.js";
export { buildIndex, MAX_INDEX_WARNINGS } from "./indexer/build-index.js";
export type {
  BuildIndexOptions,
  BuiltIndex,
  IndexedDoc,
  IndexedDocOutcome,
  IndexWarning,
  IndexStats,
  IndexProgress,
  IndexFreshness,
} from "./indexer/build-index.js";
export type { PruneResult } from "./cache/prune.js";
export type {
  IndexCounts,
  ScopeCounts,
  DocTypeCounts,
  DocTypeAssignment,
  DimensionCounts,
  ValueCount,
} from "./indexer/aggregate.js";
export { parseDocAnalysis } from "./indexer/analysis-entry.js";
export {
  settleHeadingCase,
  isStillTitle,
} from "./indexer/settle-heading-case.js";
export type {
  DocAnalysis,
  AnalysedDoc,
  SkippedAnalysis,
  StoredFrontmatter,
  TitleHeading,
  WordCaseEntry,
} from "./indexer/doc-analysis.js";
export {
  createDocSelector,
  listDocs,
  selectDocs,
} from "./indexer/list-docs.js";
export type {
  DocFile,
  DocListing,
  DocListingWarning,
  DocSelectionConfig,
} from "./indexer/list-docs.js";
export { checkPage } from "./checker/check-page.js";
export type { CheckPageOptions, PageCheck } from "./checker/check-page.js";
export { loadProdCopy } from "./checker/prod-copy.js";
export type { LoadProdCopyOptions } from "./checker/prod-copy.js";
export { findChangedLines } from "./checker/changed-lines.js";
export type { FindChangedLinesOptions } from "./checker/changed-lines.js";
export { limitToChangedLines } from "./checker/check-scope.js";
export type {
  ProdCopy,
  ProdCopyResult,
  NoProdCopyReason,
  ProdCopyProblem,
  WholeFileReason,
  ChangedLines,
} from "./checker/scope-model.js";
export { checkObservations } from "./checker/check-observations.js";
export { levelFor, scoreRewrite, scoreVerdict } from "./checker/confidence.js";
export type { ConfidenceContext } from "./checker/confidence.js";
export {
  DEFAULT_LEVEL_CUTOFFS,
  DISMISSALS_TO_HIDE,
  DISMISSAL_SCORE_FACTOR,
} from "./checker/confidence-model.js";
export type {
  Confidence,
  ConfidenceInput,
  ConfidenceInputName,
  ConfidenceLevel,
  DismissalTotals,
  HistoryFix,
  LevelCutoffs,
} from "./checker/confidence-model.js";
export { chooseVerdict } from "./checker/choose-verdict.js";
export type {
  CheckOutcome,
  CheckFlag,
  CheckVerdict,
  UndecidedCheck,
  CountsScope,
  RepoFallbackReason,
  PagePosition,
  PageRange,
  TemplateRewrite,
} from "./checker/check-model.js";
export { TEMPLATE_REWRITE_CHECK } from "./checker/check-model.js";
export { locatePageFile, readPageFile } from "./checker/read-page-file.js";
export { writePageFile } from "./checker/write-page-file.js";
export type {
  PageFileWrite,
  WritePageFileOptions,
} from "./checker/write-page-file.js";
export type {
  FixEdit,
  FixHunk,
  FixItem,
  FixLeftReason,
  PageFixPlan,
} from "./fix/fix-model.js";
export { planPageFixes } from "./fix/plan-page-fixes.js";
export { flagFixEdits } from "./fix/flag-fixes.js";
export { planFlagFix } from "./fix/plan-flag-fix.js";
export { applyFixEdits } from "./fix/apply-fix-edits.js";
export { fixDiffHunks } from "./fix/fix-diff.js";
export { createPageLocator } from "./checker/page-locator.js";
export {
  ALL_DOC_TYPES_NOTE,
  TEAM_CHOICE_NOTE,
  checkDocsMessage,
  checkSentenceText,
  checkUsedInMessage,
  describeFlag,
  plainCheckName,
  safeValueText,
  usesAllDocTypes,
} from "./checker/flag-text.js";
export type { FlagText } from "./checker/flag-text.js";
export { formatCount, formatPlural } from "./report/format-count.js";
export type {
  PageFilePlace,
  PageFileRead,
  ReadPageFileOptions,
} from "./checker/read-page-file.js";
export {
  ignoreCommentMessage,
  moreIgnoreCommentsMessage,
  moreWarningsMessage,
  prodCopyUnavailableMessage,
  unmatchedDisabledMessage,
  unusedPreferenceMessage,
  wholePageFallbackMessage,
} from "./checker/check-notes.js";
export {
  checkSessionPage,
  openPageCheckSession,
} from "./checker/page-session.js";
export type {
  PageCheckRepo,
  PageCheckSession,
  PageNotCheckedReason,
  PageToCheck,
  SessionPageCheck,
} from "./checker/page-session.js";
export { collectCheckEvidence } from "./checker/collect-check-evidence.js";
export {
  collectFlagEvidence,
  countValues,
  evidenceSubjectFor,
  readExampleDoc,
} from "./checker/flag-evidence.js";
export type {
  EvidenceCount,
  EvidenceExample,
  EvidenceSubject,
  ExampleDoc,
  ExampleDocOptions,
  FlagEvidenceOptions,
} from "./checker/flag-evidence.js";
export type { CollectCheckEvidenceOptions } from "./checker/collect-check-evidence.js";
export { evidenceRequestsFor } from "./checker/pick-evidence.js";
export {
  readLastChangedDates,
  DEFAULT_LAST_CHANGED_TIME_LIMIT_MS,
  DEFAULT_LAST_CHANGED_MAX_COMMITS,
} from "./git/last-changed.js";
export type { ReadLastChangedOptions } from "./git/last-changed.js";
export { MAX_CHECK_EVIDENCE } from "./checker/evidence-model.js";
export type {
  CheckEvidence,
  CheckEvidenceRequest,
  EvidenceLine,
  LastChangedDates,
} from "./checker/evidence-model.js";
export {
  CATEGORY_ORDER,
  categoryOf,
  categoryTitle,
  plainDimensionLabel,
  plainDimensionName,
  plainValueLabel,
} from "./report/display-names.js";
export type { ReportCategory } from "./report/display-names.js";
export { formatShare } from "./report/format-share.js";
export { createHouseStyleReport } from "./report/create-report.js";
export type { CreateReportOptions } from "./report/create-report.js";
export {
  buildHouseStyleReport,
  decideDimension,
  listEvidenceRequests,
  attachEvidence,
} from "./report/build-report.js";
export type { ConventionSettings } from "./report/build-report.js";
export { collectEvidence } from "./report/collect-evidence.js";
export type { CollectEvidenceOptions } from "./report/collect-evidence.js";
export { renderReportMarkdown } from "./report/render-markdown.js";
export { buildReportBlocks } from "./report/report-blocks.js";
export type { ReportBlock } from "./report/report-blocks.js";
export type { ReportPart } from "./report/report-parts.js";
export { cleanReportText } from "./report/markdown-escape.js";
export { renderReportJson } from "./report/render-json.js";
export type { JsonReportMeta } from "./report/render-json.js";
export {
  REPORT_SCHEMA_VERSION,
  MAX_EVIDENCE_PER_VALUE,
  MAX_VALUES_SHOWN,
  MAX_SECTIONS_SHOWN,
  MIN_SECTION_SHARE,
  SECTIONS_DIMENSION,
} from "./report/report-model.js";
export type {
  EvidencePointer,
  ConventionStatus,
  ReportValue,
  ReportDimension,
  CommonSection,
  ReportScope,
  DocTypeRuleAssignment,
  ReportDocType,
  ReportTotals,
  HouseStyleReport,
  TeamTerm,
  TeamTermPlace,
  EvidenceScope,
  EvidenceRequest,
  CollectedEvidence,
} from "./report/report-model.js";
export {
  countSpellings,
  createSpellingTally,
} from "./discovery/count-spellings.js";
export { findCandidates } from "./discovery/find-candidates.js";
export { collectRepoSpellings } from "./discovery/collect-repo-spellings.js";
export { exampleKey, readExampleLines } from "./discovery/example-lines.js";
export {
  MAX_SPELLINGS_PER_DOC,
  MAX_SPELLINGS_PER_REPO,
  MAX_SPELLING_LENGTH,
  MAX_EXAMPLES_PER_SPELLING,
  MAX_EXAMPLE_LINE_LENGTH,
  DEFAULT_MIN_USES,
  DEFAULT_MIN_DOCS,
  DEFAULT_MIN_KEY_LENGTH,
} from "./discovery/discovery-types.js";
export type {
  DocSpelling,
  DocSpellings,
  ExampleRef,
  SpellingTally,
  RepoSpellings,
  SpellingTallyBuilder,
  CandidateKind,
  RepoCount,
  CandidateForm,
  CandidateSpelling,
  CandidateGroup,
  CandidateOptions,
  CollectRepoOptions,
  CollectedRepo,
} from "./discovery/discovery-types.js";
export {
  buildReview,
  renderReviewFile,
  parseReviewFile,
  carryDecisions,
} from "./discovery/review-file.js";
export {
  readReviewText,
  writeReviewText,
  ReviewFileError,
} from "./discovery/review-file-io.js";
export { mergeIntoSeeds } from "./discovery/seed-merge.js";
export {
  REVIEW_FORMAT_VERSION,
  MAX_REVIEW_BYTES,
  MAX_REVIEW_ENTRIES,
} from "./discovery/review-types.js";
export type {
  ReviewDecision,
  ProposedGroup,
  ReviewRepo,
  ReviewExample,
  ReviewSpellingRepo,
  ReviewSpelling,
  ReviewCandidate,
  Review,
  BuildReviewInput,
  ReviewedCandidate,
  ReviewDecisions,
  ReviewParseResult,
  CarriedReview,
  SeedSkipReason,
  SeedMergeResult,
} from "./discovery/review-types.js";
export {
  MIN_TEMPLATE_WORDS,
  MAX_TEMPLATE_LENGTH,
  MAX_TEMPLATES_PER_DOC,
  MIN_SAVED_TEMPLATE_DOCS,
  MAX_SAVED_TEMPLATES,
  MAX_SAVED_TEMPLATE_TYPE_ROWS,
  MAX_TEMPLATE_CANDIDATES,
  MAX_RANKED_WORD_EDITS,
} from "./templates/template-types.js";
export type {
  StoredTemplate,
  ProductNames,
  TemplateCount,
  TemplateCounts,
  TemplateDoc,
  IndexedTemplate,
  TemplatePosting,
  TemplateWordIndex,
  TemplateCandidate,
  KeptWords,
  NearMatchOptions,
  NearMatch,
  NearMatchResult,
  TemplateSlot,
  PageSentenceTemplate,
} from "./templates/template-types.js";
export {
  buildTemplates,
  createTemplateTerms,
  groupPlaceholder,
} from "./templates/build-templates.js";
export type { TemplateTerms } from "./templates/build-templates.js";
export {
  countTemplates,
  settleTemplate,
  templateHash,
} from "./templates/count-templates.js";
export { templateWords, templateWordKey } from "./templates/template-words.js";
export {
  buildTemplateWordIndex,
  findTemplateCandidates,
} from "./templates/template-index.js";
export {
  isPlaceholderKey,
  wordEditDistance,
  compareKeptWords,
} from "./templates/word-compare.js";
export { countOwnTemplates, findNearMatch } from "./templates/near-match.js";
export { buildPageTemplates } from "./templates/page-templates.js";
export { fillBackTemplate } from "./templates/fill-back.js";
export type { SlotValue } from "./templates/fill-back.js";
export { readHistoryState } from "./cache/history-state.js";
export type { HistoryState } from "./cache/history-state.js";
export type {
  CandidatePair,
  GroupSwaps,
  SwapDirection,
  SwapEvidence,
  SwapPlace,
  SwapResult,
} from "./history/history-model.js";
export { runHistoryPass, usableHistoryState } from "./history/history-pass.js";
export type {
  HistoryPassOptions,
  HistoryPassResult,
  HistorySkipReason,
} from "./history/history-pass.js";
export { updatePendingGroups } from "./discovery/pending-pass.js";
export type { PendingPassOptions } from "./discovery/pending-pass.js";
export {
  readPendingGroups,
  readSavedPendingGroups,
} from "./cache/pending-state.js";
export { findTemplateVariants } from "./templates/template-variants.js";
export { findPendingGroups } from "./discovery/pending-groups.js";
export { findPairsOnPage } from "./discovery/pairs-on-page.js";
export {
  currentPendingGroups,
  isSettledPair,
  seedGroupsSwitchedOff,
  toConfirmedGroup,
} from "./discovery/pending-review.js";
export type { PendingGroupInput } from "./discovery/pending-groups.js";
export {
  MAX_PENDING_GROUPS,
  MAX_TEMPLATES_PER_SLOT,
  MAX_TEMPLATE_VARIANT_EXAMPLES,
  MAX_TEMPLATE_VARIANT_PAIRS,
  MAX_TEMPLATE_VARIANT_WORDS,
  MIN_PENDING_SWAP_COMMITS,
  MIN_PENDING_TEMPLATE_PAIRS,
} from "./discovery/pending-types.js";
export type {
  PendingGroup,
  PendingGroups,
  PendingTemplateEvidence,
  TemplateVariantExample,
  TemplateVariantPair,
  TemplateVariantResult,
} from "./discovery/pending-types.js";
export { readStats, recordStats } from "./stats/stats-file.js";
export { checkStatsEvent, shownLevel } from "./stats/check-stats-event.js";
export { localDay } from "./stats/local-day.js";
export type { StatsRead } from "./stats/stats-file.js";
export type {
  LocalStats,
  CheckStats,
  StatsEvent,
} from "./stats/stats-model.js";
export { detectSetup } from "./setup/detect-setup.js";
export { configFileExists, writeSetup } from "./setup/write-setup.js";
export { UnclearProdBranchError } from "./setup/setup-model.js";
export type { DetectedDocTypes, DetectedSetup } from "./setup/setup-model.js";
export { clearSavedData } from "./cache/clear-saved-data.js";
export type { ClearedData } from "./cache/clear-saved-data.js";
