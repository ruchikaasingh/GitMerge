# Merge Review Workbench

A local research prototype for resolving GitHub pull request conflicts in a developer's existing local checkout. It combines React, FastAPI, the current Random Forest model, local Git operations, and optional MySQL review history. It writes reviewed resolutions into the selected checkout and stages them. It does not commit or push.

## What works

- Paste and analyze one Git conflict, compare both sides, preview a selected strategy, and save the reviewer decision to MySQL.
- Enter an open same-repository GitHub PR URL and the path to the root of its local checkout. Before changing files, the backend verifies the checkout's `origin`, clean worktree, source branch, and current PR head SHA. It then fetches the base branch and opens the merge in that checkout.
- View model suggestions per hunk, choose a PR/base/both resolution or edit a hunk, and inspect the complete-file preview. After explicit confirmation, the app verifies that textual markers are removed and stages that file in the selected checkout.
- After all conflicts are resolved, optionally run an explicitly selected npm build/test, Maven test, Gradle test, or pytest profile in the local checkout. Results and limited command output are shown in the review; passing checks do not prove semantic correctness.
- Close the review while leaving the merge and staged changes for the developer to inspect and commit, or explicitly abort the merge. The app has no commit or push command.

Private repositories require `GITHUB_TOKEN` in the backend `.env` with read access to pull requests and repository contents. The token is used for the GitHub API request and base-branch fetch; it is not stored in MySQL or Git configuration. Do not commit `.env`.

## Run locally on Windows

### Prerequisites

- Git for Windows on `PATH`
- Python 3.11 or newer (3.13 is suitable)
- Node.js 20.19 or newer
- MySQL Server 8.x (only needed for saved review history)

### First-time setup

From the project root in PowerShell:

```powershell
Copy-Item .env.example .env
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python train_model.py
```

For persistent review history, create the database and local development user using `database/setup.sql`, then run:

```powershell
alembic upgrade head
```

Edit `DATABASE_URL` in `.env` if your local MySQL username, password, host, or database differs. For a private PR, add `GITHUB_TOKEN=...` to `.env`.

Start the API from the project root:

```powershell
uvicorn main:app --reload
```

In a second PowerShell window:

```powershell
Set-Location frontend
npm ci
npm run dev
```

Open <http://localhost:5173>. The API is at <http://localhost:8000>, health at `/health`, and interactive API docs at `/docs`. If port 8000 is occupied, set `VITE_API_BASE_URL` in `frontend/.env.local` to the chosen local API address and restart Vite.

## Project structure

```text
backend/                 MySQL helpers, migrations, in-place GitHub PR workflow
data/raw/                original benchmark and source datasets
data/processed/          training_data.csv used by the current model
database/                local MySQL setup script
frontend/                React + Vite user interface
research/evaluation/     model comparison scripts, snapshot, and recorded outputs
project updates/         project summaries and authored status documents
main.py                  FastAPI application and HTTP routes
conflict_resolver.py     model loading, conflict parsing, and prediction
features.py              shared model feature transformer
train_model.py           Random Forest training and evaluation
prepare_dataset.py       builds processed training records from ConflictBench
```

## Research status and novelty boundary

This is an implementation prototype, not evidence of a novel prediction algorithm. RPredictor already predicts keep-left, keep-right, and manual strategies and evaluates Random Forest among familiar classifiers. Other work evaluates merge tools and automated or semi-structured conflict resolution. Do not claim that this project is the first conflict-strategy predictor, that Random Forest itself is novel, or that model confidence makes automatic merging safe.

A candidate contribution to evaluate is the **end-to-end, human-approved local PR workflow**: per-hunk model suggestions are linked to a real PR merge context and an approved resolution is written into the developer's actual checkout. The developer still controls the commit and push, so the team can review changes through its normal process. This workflow integration is not automatically a novel research contribution; a stronger claim needs a documented comparison, reproducible task set, measures of correctness and failure, and a literature review current at submission time.

The feasible two-person artifact evaluation, measures, claim templates, and evidence limits are documented in [`research/evaluation-plan.md`](research/evaluation-plan.md). It needs no cloud deployment or recruited participants. No human workflow evaluation has been conducted, so developer benefit claims are not supported. A human study is an optional future extension.

The checked-in preliminary evaluation snapshot in `research/evaluation/` uses 135 records and a 27-record held-out split. The saved run reports Random Forest accuracy 0.481 and macro-F1 0.323, versus Logistic Regression accuracy 0.444 and macro-F1 0.308; five-fold RF accuracy is 0.370 ± 0.052. RF recalled none of the three held-out “accept both sides” cases. These are weak, small-sample preliminary results, not a claim of superior performance. Re-run `compare_models.py` and `selective_analysis.py` from `research/evaluation/` to reproduce the recorded comparison; do not present the results as final until the dataset provenance, split design, and evaluation protocol have been verified.

Related work to discuss (verify publication versions and add a full bibliography in the paper):

- RPredictor, *Automatic Prediction of Developers’ Resolutions for Software Merge Conflicts*, Journal of Systems and Software, 2023: https://doi.org/10.1016/j.jss.2023.111836
- ConflictBench, *A Benchmark to Evaluate Software Merge Tools*, Journal of Systems and Software, 2024: https://doi.org/10.1016/j.jss.2024.112084
- MergeBot, *A platform of semi-structured merge conflict resolution for C/C++ code*, SoftwareX, 2025: https://doi.org/10.1016/j.softx.2025.102144
- WizardMerge, *Save Us from Merging without Any Clues*, ACM Transactions on Software Engineering and Methodology, 35(1), Article 22, 2026: https://doi.org/10.1145/3731751
- Merge-Bench, ICPR 2026: https://homes.cs.washington.edu/~mernst/pubs/merge-bench-icpr2026-abstract.html

## Important limitations

- The selected local branch must exactly match the PR head SHA and have no uncommitted or untracked files. The app currently supports same-repository textual PR conflicts, not fork PRs, binary conflicts, or all rename/delete cases.
- The app does not commit or push, and build/test results do not prove semantic behavior. Validation is explicitly started by the reviewer, supports a small set of project-native profiles, and stops after five minutes. Other team members see the resolution after a developer commits and pushes it through the team's normal workflow.
- Model probabilities are uncalibrated; all suggestions require human review. Combining text can create duplicate declarations or invalid code.
- Review-session metadata is held in API process memory. If the API stops during an open merge, the Git merge remains in the selected checkout; inspect `git status` and finish it or run `git merge --abort` there.
- MySQL is only required for review history. No pasted code or GitHub token is saved to the database.
- This local demo has no user authentication. Keep the API bound to localhost and do not expose it to a public network.

## Database

There was no SQLite database to migrate. MySQL is the first persistent store. Alembic manages the `conflict_reviews` table, which stores decision metadata and optional repository/PR/file references, not source code.
