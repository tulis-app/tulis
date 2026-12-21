# House style report

Learned from your prod branch, main, as it was on 1 Jan 2026 (3 days ago). Source: main, commit d339cac.

Every page counts the same: this clone's history is too short to tell which pages are newer.

Tulis learned 15 conventions from 12 docs.

A convention is a style your docs use at least 80% of the time, in at least 5 docs.

## Terminology

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Sign in | No clear style: log in 58%, login 42% | 58% | 7 of 12 | 7 | [guides/configure.md line 16](guides/configure.md#L16), [reference/limits.md line 12](reference/limits.md#L12), [tutorials/first.md line 16](tutorials/first.md#L16), [guides/backup.md line 16](guides/backup.md#L16), [reference/api.md line 12](reference/api.md#L12), [reference/cli.md line 12](reference/cli.md#L12) |

## Headings

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Page title case | No clear style: Sentence case 58%, Title case 42% | 58% | 7 of 12 | 7 | [guides/backup.md line 1](guides/backup.md#L1), [tutorials/first.md line 1](tutorials/first.md#L1), [guides/configure.md line 1](guides/configure.md#L1), [reference/api.md line 1](reference/api.md#L1), [reference/cli.md line 1](reference/cli.md#L1), [reference/config.md line 1](reference/config.md#L1) |
| Lower heading case | Sentence case | 100% | 7 of 7 | 7 | [guides/backup.md line 3](guides/backup.md#L3), [tutorials/first.md line 3](tutorials/first.md#L3), [guides/configure.md line 3](guides/configure.md#L3) |
| Heading end punctuation | No punctuation | 100% | 31 of 31 | 12 | [guides/backup.md line 1](guides/backup.md#L1), [reference/api.md line 1](reference/api.md#L1), [tutorials/first.md line 1](tutorials/first.md#L1) |

## Procedures

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Procedure introduction | Heading only | 100% | 7 of 7 | 7 | [guides/backup.md line 7](guides/backup.md#L7), [tutorials/first.md line 7](tutorials/first.md#L7), [guides/configure.md line 7](guides/configure.md#L7) |
| Step numbering | Sequential (`1. 2. 3.`) | 100% | 7 of 7 | 7 | [guides/backup.md line 9](guides/backup.md#L9), [tutorials/first.md line 9](tutorials/first.md#L9), [guides/configure.md line 9](guides/configure.md#L9) |
| Step end punctuation | Period | 100% | 14 of 14 | 7 | [guides/backup.md line 9](guides/backup.md#L9), [tutorials/first.md line 9](tutorials/first.md#L9), [guides/configure.md line 9](guides/configure.md#L9) |
| Step opening | Imperative verb | 100% | 14 of 14 | 7 | [guides/backup.md line 9](guides/backup.md#L9), [tutorials/first.md line 9](tutorials/first.md#L9), [guides/configure.md line 9](guides/configure.md#L9) |

## Notes and warnings

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Note label format | Title case with colon (`Note:`) | 100% | 7 of 7 | 7 | [guides/backup.md line 5](guides/backup.md#L5), [tutorials/first.md line 5](tutorials/first.md#L5), [guides/configure.md line 5](guides/configure.md#L5) |
| Note syntax | Blockquote label (`> **Note:**`) | 100% | 7 of 7 | 7 | [guides/backup.md line 5](guides/backup.md#L5), [tutorials/first.md line 5](tutorials/first.md#L5), [guides/configure.md line 5](guides/configure.md#L5) |

## Code blocks

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Code fence style | Backticks (```` ``` ````) | 100% | 12 of 12 | 12 | [guides/backup.md line 12](guides/backup.md#L12), [reference/api.md line 8](reference/api.md#L8), [tutorials/first.md line 12](tutorials/first.md#L12) |
| Language name for `shell` | `bash` | 100% | 7 of 7 | 7 | [guides/backup.md line 12](guides/backup.md#L12), [tutorials/first.md line 12](tutorials/first.md#L12), [guides/configure.md line 12](guides/configure.md#L12) |
| Language tag on code blocks | Present | 100% | 12 of 12 | 12 | [guides/backup.md line 12](guides/backup.md#L12), [reference/api.md line 8](reference/api.md#L8), [tutorials/first.md line 12](tutorials/first.md#L12) |
| Shell prompt | No prompt | 100% | 7 of 7 | 7 | [guides/backup.md line 12](guides/backup.md#L12), [tutorials/first.md line 12](tutorials/first.md#L12), [guides/configure.md line 12](guides/configure.md#L12) |

Tulis shows the language tag habit but never flags a block without a tag: leaving the tag off is often a fair choice for that block, and Tulis can't tell it from a slip.

## UI labels

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| UI label format | Bold | 100% | 7 of 7 | 7 | [guides/backup.md line 10](guides/backup.md#L10), [tutorials/first.md line 10](tutorials/first.md#L10), [guides/configure.md line 10](guides/configure.md#L10) |

## Page shape

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Heading level jumps | No skips | 100% | 12 of 12 | 12 | [guides/backup.md line 3](guides/backup.md#L3), [reference/api.md line 3](reference/api.md#L3), [tutorials/first.md line 3](tutorials/first.md#L3) |
| Intro paragraph after the title | No | 100% | 12 of 12 | 12 | [guides/backup.md line 3](guides/backup.md#L3), [reference/api.md line 3](reference/api.md#L3), [tutorials/first.md line 3](tutorials/first.md#L3) |

Tulis left out 1 more check because too few docs use it to tell your style. Run tulis report --format json to see it.

## Common sections

- Before you begin: 7 of 12 docs (58%)
- Steps: 7 of 12 docs (58%)
- Options: 5 of 12 docs (42%)

## Doc types

| Doc type | Docs | How Tulis knew the type | Compared with |
| --- | --- | --- | --- |
| guides | 6 | Folder name (6) | Docs of this type |
| reference | 5 | Folder name (5) | Docs of this type |
| tutorials | 1 | Folder name (1) | All your docs (this type has fewer than 5) |

### guides

Where these docs differ from the rest of your docs:

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Page title case | Sentence case | 100% | 6 of 6 | 6 | [guides/backup.md line 1](guides/backup.md#L1), [guides/configure.md line 1](guides/configure.md#L1), [guides/install.md line 1](guides/install.md#L1) |
| Sign in | log in | 83% | 5 of 6 | 5 | [guides/configure.md line 16](guides/configure.md#L16), [guides/install.md line 16](guides/install.md#L16), [guides/monitor.md line 16](guides/monitor.md#L16) |

Common sections:

- Before you begin: 6 of 6 docs (100%)
- Steps: 6 of 6 docs (100%)

### reference

Where these docs differ from the rest of your docs:

| What | Your house style | Share | Uses | Docs | Examples |
| --- | --- | --- | --- | --- | --- |
| Page title case | Title case | 100% | 5 of 5 | 5 | [reference/api.md line 1](reference/api.md#L1), [reference/cli.md line 1](reference/cli.md#L1), [reference/config.md line 1](reference/config.md#L1) |

Common sections:

- Options: 5 of 5 docs (100%)
