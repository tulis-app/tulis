# Rerun the precision check

Precision is how often a Tulis flag is right. We checked 600 flags by hand, 100 from each of six public doc sets, and published our answers in [`labels.json`](labels.json). The file holds each flag's key and the answer only, never text from the docs.

These steps rebuild the same 600 flags on your machine and score them with our answers.

## What you need

- Node 22.12 or later and pnpm
- About 300 MB of disk space for the doc sets
- About 30 minutes for the sample

## Steps

1. Get Tulis and build it:

   ```sh
   git clone https://github.com/tulis-app/tulis.git
   cd tulis
   pnpm install
   pnpm typecheck
   ```

2. Download the [six doc sets](../../README.md#tested-on) at the versions we checked:

   ```sh
   pnpm corpora
   ```

3. Make the sample. It holds text from the docs, so it must go outside the Tulis folder:

   ```sh
   pnpm precision:sample ../precision-sample.yaml
   ```

4. Fill in our answers:

   ```sh
   pnpm precision:import ../precision-sample.yaml
   ```

5. Score it:

   ```sh
   pnpm precision:score ../precision-sample.yaml
   ```

You should see:

```
Precision on 600 labelled flags: 82%, likely between 79% and 85%.
Right 494, wrong 106, not sure 0, not labelled yet 0.
```

The score also breaks the number down by how sure Tulis was, by doc set and by check. Add `--cutoffs` to see what precision would be if flags under a given score were hidden.

## Watch it run on GitHub

The same steps run on GitHub's own machines in the "Precision rerun" job, started by hand. Anyone can [see the runs](https://github.com/tulis-app/tulis/actions/workflows/precision.yml) and whether each one passed. The full logs need a free GitHub account. Each run fails if its score differs from the one above. The job reuses a saved copy of the six doc sets, made earlier on GitHub's machines, and every run still checks the exact version of each. To run it yourself without downloading anything:

1. Fork the repo on GitHub.
2. Open the Actions tab of your fork and turn on workflows.
3. Choose "Precision rerun", then "Run workflow". It takes about half an hour.

## What the answers mean

- **Right:** a writer on that team would want to be shown this.
- **Wrong:** it's noise. The house style claim is wrong, this place is a fair exception, or the flag points at the wrong thing.
- **Not sure:** it counts as neither.

Precision is right divided by right plus wrong. Each answer follows the doc set's own habits, not the labeller's taste: a flag is right when the page breaks a habit the rest of that doc set keeps.

## Check our answers

The sample file shows every flag with the flagged line, the house style, the counts, two examples and a link to the line, next to our answer. If you think an answer is wrong, open an issue with the flag's key.
