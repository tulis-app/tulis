# Tulis

**Keep new docs in your team's house style, using the docs you've already shipped.**

_Tulis_ means "write" in Malay.

Every documentation team has a house style, even if nobody wrote it all down: "log in" or "login", sentence case or title case headings, how steps are numbered, how notes are written. Over time, new pages drift away from it. Tulis spots that drift.

## How it works

1. **It learns your style from your docs.** Tulis reads the Markdown docs on your main branch and counts how your team writes things.
2. **It only calls something a convention when the docs agree.** By default, one way of writing must win at least 80% of uses across at least 5 docs. Otherwise Tulis says there's no clear convention instead of guessing.
3. **It shows its proof.** Every convention comes with the numbers and links to real lines in your docs, so you can see exactly why.

Tulis is not a linter. You don't write rules: your own docs are the rules. Two teams can get opposite advice from Tulis, and both are right for their docs.

## What it looks like

Run `tulis report` in your docs repo for a short summary of your house style, or `tulis report --format markdown` for the full report:

| What                    | Your house style                                  | Share | Uses             |
| ----------------------- | ------------------------------------------------- | ----- | ---------------- |
| Heading end punctuation | No punctuation                                    | >99%  | 40,923 of 40,927 |
| Step numbering          | All ones (`1. 1. 1.`)                             | 100%  | 7,154 of 7,154   |
| Note syntax             | GitHub alert (`> [!note]`)                        | 99%   | 3,395 of 3,428   |
| Page title case         | No clear style: Title case 63%, Sentence case 37% | 63%   | 463 of 737       |

(Rows taken from Tulis's reports on the [GitLab and Kubernetes docs](#tested-on).) The report also lists the sections most pages of each doc type share, such as "Prerequisites" or "What's next".

## Set up and clean up

- `tulis init` finds your prod branch, docs folder and doc types and saves them in `.tulis/config.yaml`, which you can share with your team.
- `tulis clean` clears what Tulis saved on this computer, and `--all` clears the stats too. Run `tulis clean --all` in each repo before you uninstall Tulis.

What Tulis saves for itself is inside the repo's `.git` folder.

## Private by design

- Runs on your own machine, reading your local git checkout.
- No server, no account, no network calls. Your docs never leave your computer.
- No AI: Tulis counts and compares, so the same docs always give the same answer.

## How often it's right

We checked 600 Tulis flags across [six public doc sets](#tested-on) by hand, and 85% were right (likely between 82% and 87%). [Rerun the check yourself](scripts/precision/README.md).

## Tested on

Tulis is tested on the public docs of six projects, each at a fixed version. Thank you to the people who write them in the open. Tulis isn't affiliated with any of these projects.

| Docs       | Repo                                                                              | Licence of the docs                               |
| ---------- | --------------------------------------------------------------------------------- | ------------------------------------------------- |
| Kubernetes | [kubernetes/website](https://github.com/kubernetes/website)                       | CC BY 4.0                                         |
| GitLab     | [gitlab-org/gitlab](https://gitlab.com/gitlab-org/gitlab), `doc` folder           | CC BY-SA 4.0                                      |
| dbt        | [dbt-labs/docs.getdbt.com](https://github.com/dbt-labs/docs.getdbt.com)           | Apache 2.0                                        |
| GOV.UK     | [alphagov/govuk-developer-docs](https://github.com/alphagov/govuk-developer-docs) | MIT, Crown Copyright (Government Digital Service) |
| Grafana    | [grafana/grafana](https://github.com/grafana/grafana)                             | AGPL-3.0                                          |
| Medplum    | [medplum/medplum](https://github.com/medplum/medplum)                             | Apache 2.0                                        |

## Status

Tulis is in early development and free to use.

- **Works now:** `tulis init`, `tulis index`, `tulis report`, `tulis clean`, and `tulis check`, which checks a page against your house style and suggests a fix where it can. Tested on [six public doc sets](#tested-on).
- **Coming next:** learning from how your docs changed over time.
- **Later:** a VS Code extension, so writers see drift as they write.

Tulis isn't published to npm yet. Watch this repo for the first release.

Supports Markdown and MDX docs in English.

## Licence

[MIT](LICENSE)
