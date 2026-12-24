# Merge Review Workbench: Full Feature Model

## Purpose

Help a developer understand and resolve Git text conflicts with less repetitive work. The app can suggest a resolution strategy, but the developer reviews and approves every change. The existing stack remains React + Vite, FastAPI, scikit-learn, Git CLI, and optional MySQL.

## Primary user flow

1. Choose either **Paste a conflict** or **Review a GitHub pull request**.
2. Check the conflict input and see a clear explanation of the base and incoming sides.
3. Review model suggestions and their confidence or uncertainty indicator.
4. Select a per-hunk strategy or edit the complete file manually.
5. Preview the resulting file and inspect a diff against the unresolved version.
6. Validate the result, then explicitly apply it to the local checkout.
7. Review the staged file list and validation results; the developer commits and pushes using their normal Git process.
8. Optionally save a review record and later inspect the history.

## Feature areas

| Area | Existing capability | Full feature target | Priority |
| --- | --- | --- | --- |
| Conflict intake | Paste conflict markers; open a same-repository PR merge in an existing local checkout | Validate marker structure; show parsed hunk count and labels; allow reset/reload; explain unsupported inputs | P0 |
| Conflict understanding | Show two sides and strategy suggestion | Three-way view when base is available; numbered hunks; context lines; clear side labels; navigate between hunks | P0 |
| Suggestions | Random Forest strategy and score | Show per-hunk suggestions, score meaning, uncertainty state, and a manual-review recommendation for weak scores | P0 |
| Resolution | Whole-file manual edit or one strategy applied to all hunks | Choose a strategy per hunk; editable merged result; undo/reset; preserve line endings and file encoding where possible | P0 |
| Preview | Candidate text preview in pasted-conflict mode | Unified diff, changed-file summary, marker check, and explicit preview-before-write step | P0 |
| Safety | Checks the selected checkout before opening a merge; explicit confirmation; no commit or push | Recheck branch/head/worktree before writes; stage only reviewed files; detect changed files before apply; clear recovery instructions | P0 |
| Validation | Check that textual conflict markers are removed | Run optional user-selected local validation command (build/test/lint); report command and exit status; never imply a passing build proves semantic correctness | P1 |
| History | Save decision metadata to MySQL and list recent records | Filter/search/sort; show predicted vs chosen strategy and review status; export CSV; never store source code by default | P1 |
| Reliability | Health indicator for API and database | Helpful API errors; loading/progress state; retry when safe; keep pasted analysis usable when MySQL is down; restore session guidance after API restart | P1 |
| Research evidence | Preliminary saved model metrics | Reproducible split and baseline comparisons; feature ablation; per-class scores; grouped evaluation; workflow outcome log with privacy controls | P1 |
| Accessibility and usability | Basic form labels and status messages | Keyboard-friendly hunk navigation, visible focus, readable diff colors, responsive layout, concise help and empty states | P1 |
| Larger integrations | None | Fork PR support, binary conflicts, rename/delete workflows, team accounts, hosted deployment | Later / out of scope for current project |

## P0: Complete the core workflow

These are the first features to implement because they reduce mistakes and repetitive work without changing the architecture.

### 1. Make conflicts easier to read

- Split a file into individually navigable conflict hunks.
- Show stable labels: **Base**, **Incoming PR**, and **Current merged file**. Avoid ambiguous left/right labels.
- Include nearby unchanged context and line numbers when available.
- Display the number of unresolved hunks and update it after each resolution.
- Keep a hunk-level suggestion beside the hunk it describes.

### 2. Resolve each hunk independently

- Offer **Keep base**, **Keep incoming**, **Keep both**, and **Edit this hunk** for each hunk.
- Build a complete-file preview from the selected hunk decisions.
- Allow the developer to edit the assembled file and reset a hunk without losing other decisions.
- Keep the current manual complete-file editor as a fallback.

### 3. Add a safe preview and apply sequence

- Before writing, show a unified diff against the unresolved file and list every target path.
- Check for remaining conflict markers and report exact file/line locations.
- Before apply, verify that the checkout is still on the expected branch and has not changed since inspection.
- Stage only files represented in the preview; show the staged-file list after applying.
- Give clear recovery guidance if validation or writing fails. Do not discard developer changes automatically.

### 4. Improve suggestion presentation

- Present the model result as a recommendation, never as an automatic decision.
- Display the top strategy and a simple uncertainty label. Until scores are calibrated, label the numeric value as an uncalibrated model score.
- If the score is low or the input is unsupported, highlight manual review and avoid preselecting a potentially misleading resolution.
- Record the predicted strategy and the developer's final choice separately.

## P1: Improve efficiency and evidence

### Useful review history

- Add text search and filters for repository, PR, file, strategy, status, and date.
- Add pagination rather than returning only the most recent fixed set.
- Add a CSV export of review metadata for analysis.
- Keep source text and GitHub tokens out of saved history by default.

### Optional project validation

- Let the developer enter a local validation command or select a saved command for that checkout.
- Show what command ran, its duration, and its exit code.
- Never run a command without explicit user action; do not run arbitrary commands from PR contents.
- Treat validation as supporting evidence, not a guarantee that the merge is correct.

### Reproducible model evaluation

- Keep simple scikit-learn models and establish majority and Logistic Regression baselines.
- Compare text, category, and structural feature groups with an ablation study.
- Use a documented split; group by project or merge scenario if multiple examples may be related.
- Report macro-F1 and per-class precision/recall alongside accuracy.
- Measure suggestion coverage versus accuracy for an abstain/manual-review threshold.
- Save dataset version, split seed, model settings, and results with each run.

### Small workflow study

- Define a fixed set of conflict scenarios and record workflow completion, unresolved markers, incorrect writes, manual corrections, and time to reach a reviewed result.
- Separate mechanical success (the app completed the requested operation) from semantic correctness (the result matches the developer resolution).
- Use only cases with a trustworthy expected resolution for correctness measurements.
- Keep repository and source identifiers private unless the study explicitly needs and is authorized to publish them.

## Not in the current scope

The project does not need a new ML platform, LLM dependency, cloud service, microservices, or a new database. Keep advanced integrations as future work unless evaluation shows a concrete need. Fork PRs, binary conflicts, and complex rename/delete conflicts should be clearly reported as unsupported until they have dedicated handling and evaluation.

## Definition of a complete first version

The core version is complete when a developer can:

- paste a valid conflict or inspect a supported PR merge;
- understand the base and incoming sides and navigate all hunks;
- choose and edit a resolution per hunk;
- review the assembled file diff and remaining-marker check;
- explicitly apply only the reviewed files to the unchanged expected checkout;
- see what was staged and recover safely from a failed operation;
- save and find review metadata when MySQL is available; and
- reproduce the model evaluation from documented data and settings.

## Suggested implementation order

1. Per-hunk parsing, display, and navigation.
2. Per-hunk decisions and assembled-file preview.
3. Diff, marker-location feedback, and pre-write repository rechecks.
4. Clear staged-file summary and recovery states.
5. History filters and export.
6. Optional validation command with explicit user action.
7. Reproducible evaluation and workflow study.

