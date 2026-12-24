import { useCallback, useEffect, useMemo, useState } from "react";
import ConflictEditor from "./components/ConflictEditor.jsx";
import ReviewHistory from "./components/ReviewHistory.jsx";
import { api } from "./services/api.js";

const SAMPLE_CONFLICT = `<<<<<<< HEAD
public int available(int sku) {
    return stock.get(sku);
}
=======
public Optional<Integer> available(int sku) {
    return Optional.ofNullable(stock.get(sku));
}
>>>>>>> feature/inventory`;

const STRATEGIES = ["only left", "only right", "accept both sides", "other"];

function makeCandidate(strategy, leftCode, rightCode) {
  if (strategy === "only left") return leftCode;
  if (strategy === "only right") return rightCode;
  if (strategy === "accept both sides") return `${leftCode}\n\n${rightCode}`;
  return "Manual resolution required. The model did not produce a merge candidate for this strategy.";
}

function parseConflictHunks(content) {
  const pattern = /^<<<<<<<[^\r\n]*\r?\n([\s\S]*?)^=======[ \t]*\r?\n([\s\S]*?)^>>>>>>>[^\r\n]*(?:\r?\n|$)/gm;
  return [...content.matchAll(pattern)].map((match, index) => ({
    index,
    start: match.index,
    end: match.index + match[0].length,
    raw: match[0],
    prCode: match[1],
    baseCode: match[2],
    newline: match[0].includes("\r\n") ? "\r\n" : "\n",
  }));
}

function resolveHunk(hunk, choice) {
  if (!choice || choice.mode === "unresolved") return hunk.raw;
  if (choice.mode === "keep-pr") return hunk.prCode;
  if (choice.mode === "keep-base") return hunk.baseCode;
  if (choice.mode === "manual") return choice.manual || "";
  if (choice.mode === "both") {
    const pr = hunk.prCode.replace(/(?:\r?\n)+$/, "");
    const base = hunk.baseCode.replace(/^(?:\r?\n)+/, "");
    const combined = pr && base ? `${pr}${hunk.newline}${base}` : pr || base;
    return hunk.raw.endsWith("\n") && combined && !combined.endsWith("\n") ? `${combined}${hunk.newline}` : combined;
  }
  return hunk.raw;
}

function buildFilePreview(content, choices) {
  const hunks = parseConflictHunks(content);
  let cursor = 0;
  let preview = "";
  hunks.forEach((hunk, index) => {
    preview += content.slice(cursor, hunk.start);
    preview += resolveHunk(hunk, choices?.[index]);
    cursor = hunk.end;
  });
  return { hunks, content: preview + content.slice(cursor) };
}

function containsConflictMarkers(content) {
  return /^<<<<<<<[^\r\n]*\r?\n[\s\S]*?^=======[ \t]*\r?\n[\s\S]*?^>>>>>>>[^\r\n]*(?:\r?\n|$)/m.test(content);
}

function readableStrategy(strategy) {
  if (strategy === "only left") return "Keep PR branch";
  if (strategy === "only right") return "Keep base branch";
  if (strategy === "accept both sides") return "Keep both sides";
  if (strategy === "other") return "Manual review";
  return "No model suggestion";
}

function App() {
  const [conflictText, setConflictText] = useState(SAMPLE_CONFLICT);
  const [repository, setRepository] = useState("");
  const [prNumber, setPrNumber] = useState("");
  const [filePath, setFilePath] = useState("");
  const [result, setResult] = useState(null);
  const [selectedStrategy, setSelectedStrategy] = useState("");
  const [reviews, setReviews] = useState([]);
  const [apiState, setApiState] = useState({ loading: true, connected: false, database: "unknown" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pullUrl, setPullUrl] = useState("");
  const [localRepoPath, setLocalRepoPath] = useState("");
  const [pullReview, setPullReview] = useState(null);
  const [pullBusy, setPullBusy] = useState(false);
  const [pullFileIndex, setPullFileIndex] = useState(0);
  const [hunkChoices, setHunkChoices] = useState({});
  const [resolvedFiles, setResolvedFiles] = useState([]);
  const [confirmAllHunks, setConfirmAllHunks] = useState(false);
  const [validationProfile, setValidationProfile] = useState("");
  const [validationResult, setValidationResult] = useState(null);

  const databaseAvailable = apiState.database === "connected";
  const candidate = useMemo(() => {
    if (!result || !selectedStrategy) return "";
    return makeCandidate(selectedStrategy, result.left_code, result.right_code);
  }, [result, selectedStrategy]);

  const refreshReviews = useCallback(async () => {
    try {
      setReviews(await api.listReviews());
    } catch {
      setReviews([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api.health()
      .then((health) => {
        if (!active) return;
        setApiState({ loading: false, connected: true, database: health.database || "unknown" });
        if (health.database === "connected") refreshReviews();
      })
      .catch(() => {
        if (active) setApiState({ loading: false, connected: false, database: "unknown" });
      });
    return () => { active = false; };
  }, [refreshReviews]);

  async function analyzeConflict(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    setResult(null);
    try {
      const analysis = await api.analyzeConflict(conflictText);
      setResult(analysis);
      setSelectedStrategy(analysis.predicted_strategy || "other");
      setMessage("Suggestion ready. Review both sides before saving a decision.");
    } catch (requestError) {
      setError(requestError.message || "Could not analyze this conflict.");
    } finally {
      setBusy(false);
    }
  }

  async function saveDecision() {
    if (!result || !selectedStrategy) return;
    setBusy(true);
    setError("");
    setMessage("");
    const status = selectedStrategy === "other"
      ? "deferred"
      : selectedStrategy === result.predicted_strategy ? "accepted" : "edited";
    try {
      await api.saveReview({
        repository_full_name: repository.trim() || null,
        pr_number: prNumber ? Number(prNumber) : null,
        file_path: filePath.trim() || null,
        predicted_strategy: result.predicted_strategy || "unknown",
        selected_strategy: selectedStrategy,
        review_status: status,
      });
      setMessage("Decision saved to MySQL. No GitHub branch was changed.");
      await refreshReviews();
    } catch (requestError) {
      setError(requestError.message || "Could not save the decision. Check the MySQL connection.");
    } finally {
      setBusy(false);
    }
  }

  async function inspectPull(event) {
    event.preventDefault();
    setPullBusy(true); setError(""); setPullReview(null); setConfirmAllHunks(false); setHunkChoices({}); setResolvedFiles([]); setValidationResult(null);
    try {
      const review = await api.inspectPullRequest(pullUrl.trim(), localRepoPath.trim());
      setPullReview(review); setPullFileIndex(0);
      const initialChoices = {};
      for (const file of review.files || []) {
        initialChoices[file.path] = parseConflictHunks(file.content).map(() => ({ mode: "unresolved", manual: "" }));
      }
      setHunkChoices(initialChoices);
      setMessage(review.conflict_count ? "Merge opened in your selected checkout. Resolutions will be written into those repository files." : "No text conflicts found. The base merge is open in your selected checkout for review.");
    } catch (requestError) { setError(requestError.message || "Could not inspect this pull request."); }
    finally { setPullBusy(false); }
  }

  async function applyPullResolution() {
    const file = pullReview?.files?.[pullFileIndex];
    if (!file || !confirmAllHunks) return;
    const choices = hunkChoices[file.path] || [];
    const preview = buildFilePreview(file.content, choices);
    if (!preview.hunks.length || choices.length !== preview.hunks.length || choices.some((choice) => choice.mode === "unresolved") || containsConflictMarkers(preview.content)) {
      setError("Resolve every hunk in this file and remove any conflict markers before applying it.");
      return;
    }
    setPullBusy(true); setError("");
    try {
      const resolved = await api.resolvePullRequest(pullReview.workspace_id, "manual", preview.content, file.path);
      setPullReview({ ...pullReview, files: resolved.files, conflict_count: resolved.remaining_conflicts });
      setResolvedFiles((paths) => [...paths, file.path]); setPullFileIndex(0); setConfirmAllHunks(false); setValidationResult(null);
      setMessage(`Reviewed resolution applied and staged: ${file.path}. Remaining conflict hunks: ${resolved.remaining_conflicts}.`);
    } catch (requestError) { setError(requestError.message || "Could not update the selected repository."); }
    finally { setPullBusy(false); }
  }

  function updateHunkChoice(filePath, hunkIndex, field, value) {
    setHunkChoices((current) => {
      const next = [...(current[filePath] || [])];
      next[hunkIndex] = { ...(next[hunkIndex] || { mode: "unresolved", manual: "" }), [field]: value };
      return { ...current, [filePath]: next };
    });
    setValidationResult(null);
  }

  async function runValidation() {
    if (!pullReview || pullReview.files.length > 0 || !validationProfile) return;
    setPullBusy(true); setError(""); setValidationResult(null);
    try {
      setValidationResult(await api.validatePullRequest(pullReview.workspace_id, validationProfile));
    } catch (requestError) { setError(requestError.message || "Could not run validation."); }
    finally { setPullBusy(false); }
  }

  async function closePullWorkspace() {
    if (!pullReview) return;
    setPullBusy(true);
    try { const result = await api.closePullRequest(pullReview.workspace_id); setPullReview(null); setConfirmAllHunks(false); setMessage(result.message); }
    catch (requestError) { setError(requestError.message || "Could not close the review session."); }
    finally { setPullBusy(false); }
  }

  async function abortLocalMerge() {
    if (!pullReview) return;
    if (!window.confirm("Abort this merge and discard its changes in the selected checkout? The app checked that the repository was clean before starting.")) return;
    setPullBusy(true); setError("");
    try { const result = await api.abortPullRequest(pullReview.workspace_id); setPullReview(null); setConfirmAllHunks(false); setMessage(result.message); }
    catch (requestError) { setError(requestError.message || "Could not abort the local merge."); }
    finally { setPullBusy(false); }
  }

  const activePullFile = pullReview?.files?.[pullFileIndex];
  const activeChoices = activePullFile ? hunkChoices[activePullFile.path] || [] : [];
  const activePreview = activePullFile ? buildFilePreview(activePullFile.content, activeChoices) : null;
  const canApplyFile = Boolean(activePullFile && activePreview?.hunks.length && activeChoices.length === activePreview.hunks.length
    && activeChoices.every((choice) => choice.mode !== "unresolved") && !containsConflictMarkers(activePreview.content));

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#workbench" aria-label="Merge Review Workbench home">
          <span className="brand-mark" aria-hidden="true">M</span>
          <span>Merge Review Workbench</span>
        </a>
        <div className="topbar-status" aria-live="polite">
          <span className={`status-dot ${apiState.connected ? "is-online" : "is-offline"}`} />
          {apiState.loading ? "Connecting to API…" : apiState.connected ? "API connected" : "API unavailable"}
          <span className="status-divider">·</span>
          {databaseAvailable ? "MySQL connected" : "MySQL not connected"}
        </div>
      </header>

      <main className="main-content" id="workbench">
        <section className="intro-row">
          <div>
            <p className="eyebrow">Pull request conflict review</p>
            <h1>Review a merge suggestion</h1>
            <p className="intro-copy">Analyze a conflict, compare the proposed strategies, and record your choice.</p>
          </div>
          <span className="phase-badge">Edits the selected local repo · no push</span>
        </section>

        <section className="notice" aria-label="Demo limitation">
          <span className="notice-icon" aria-hidden="true">i</span>
          <p>Choose your existing PR checkout. After checking the repository, branch, head commit, and clean working tree, the app opens the base merge there. Approved resolutions update and stage those actual files. It never commits or pushes.</p>
        </section>

        <section className="surface pr-panel">
          <div className="section-heading"><div><p className="eyebrow">Repository workflow</p><h2>Resolve conflicts in your repository</h2></div><span className="review-badge">Local write · no push</span></div>
          <form className="pr-connect-form" onSubmit={inspectPull}>
            <label className="field"><span className="field-label">Pull request URL</span><input type="url" required value={pullUrl} onChange={(event) => setPullUrl(event.target.value)} placeholder="https://github.com/owner/repository/pull/42" /></label>
            <label className="field"><span className="field-label">Path to the existing local repository checkout</span><input required value={localRepoPath} onChange={(event) => setLocalRepoPath(event.target.value)} placeholder="D:\\repos\\your-project" /></label>
            <label className="confirm-review"><input type="checkbox" checked={confirmAllHunks} onChange={(event) => setConfirmAllHunks(event.target.checked)} /><span>I authorize opening the merge in this local checkout. It must be clean and checked out on the PR’s latest source branch.</span></label>
            <button className="button button-primary" type="submit" disabled={pullBusy || !apiState.connected || !confirmAllHunks}>{pullBusy ? "Opening merge…" : "Open PR merge in this repo"}</button>
          </form>
          <p className="field-hint">The selected path must be the repository root, its origin must match the PR URL, and its current branch/head must match the PR. Fork PRs are not supported yet. Private repositories require a read-only GITHUB_TOKEN in the backend .env.</p>
          {pullReview && <div className="pr-review">
            <div className="pr-summary"><strong>{pullReview.repository} · PR #{pullReview.pull_number}</strong><span>{pullReview.title}</span><span>Local branch: {pullReview.head_branch} · merging base: {pullReview.base_branch} · conflicts: {pullReview.conflict_count}</span><code>Head {pullReview.head_sha.slice(0, 10)} · base {pullReview.base_sha.slice(0, 10)}</code></div>
            {activePullFile ? <>
              <label className="field"><span className="field-label">Conflicting file</span><select value={pullFileIndex} onChange={(event) => { setPullFileIndex(Number(event.target.value)); setConfirmAllHunks(false); }}>
                {pullReview.files.map((file, index) => <option key={file.path} value={index}>{file.path} · {file.conflicts} unresolved hunk(s)</option>)}
              </select></label>
              <p className="inline-warning">For each hunk, choose what to keep or edit it. The PR branch is the incoming side; the base branch is the target branch. Nothing is written until you approve the complete file preview.</p>
              {activePreview.hunks.map((hunk, index) => {
                const choice = activeChoices[index] || { mode: "unresolved", manual: "" };
                const suggestion = activePullFile.suggestions?.[index];
                return <section className="hunk-card" key={`${activePullFile.path}-${index}`}>
                  <div className="hunk-card-heading"><strong>Hunk {index + 1} of {activePreview.hunks.length}</strong><span>{suggestion?.strategy ? `Model suggests ${readableStrategy(suggestion.strategy)}` : "No model suggestion"}{suggestion?.confidence != null ? ` · ${Math.round(suggestion.confidence * 100)}% uncalibrated score` : ""}</span></div>
                  <div className="hunk-sides">
                    <div className="code-pane"><div className="code-pane-title"><span>PR branch</span></div><pre>{hunk.prCode || "(empty side)"}</pre></div>
                    <div className="code-pane"><div className="code-pane-title"><span>Base branch</span></div><pre>{hunk.baseCode || "(empty side)"}</pre></div>
                  </div>
                  <label className="field"><span className="field-label">Decision for this hunk</span><select value={choice.mode} onChange={(event) => updateHunkChoice(activePullFile.path, index, "mode", event.target.value)}>
                    <option value="unresolved">Choose a resolution…</option><option value="keep-pr">Keep PR branch</option><option value="keep-base">Keep base branch</option><option value="both">Keep both sides</option><option value="manual">Edit this hunk</option>
                  </select></label>
                  {choice.mode === "manual" && <label className="field"><span className="field-label">Resolved hunk text</span><textarea className="manual-file-editor hunk-manual-editor" value={choice.manual} onChange={(event) => updateHunkChoice(activePullFile.path, index, "manual", event.target.value)} spellCheck="false" /></label>}
                </section>;
              })}
              <div className="candidate-pane"><div className="code-pane-title"><span>Complete file preview</span><span>{containsConflictMarkers(activePreview.content) ? "Unresolved hunks remain" : "No conflict markers"}</span></div><pre>{activePreview.content}</pre></div>
              <label className="confirm-review"><input type="checkbox" checked={confirmAllHunks} onChange={(event) => setConfirmAllHunks(event.target.checked)} /><span>I reviewed this complete file preview and authorize writing and staging this file in the selected checkout.</span></label>
              <div className="pr-actions"><button className="button button-primary" type="button" disabled={pullBusy || !confirmAllHunks || !canApplyFile} onClick={applyPullResolution}>Apply and stage this file</button><button className="button button-quiet" type="button" disabled={pullBusy} onClick={abortLocalMerge}>Abort local merge</button></div>
              {!canApplyFile && <p className="field-hint">Choose a resolution for every hunk. Manual hunk text must not contain Git conflict markers.</p>}
            </> : <>
              {resolvedFiles.length > 0 && <p className="validation-summary">Resolved and staged: {resolvedFiles.join(", ")}</p>}
              <section className="validation-panel">
                <div><p className="eyebrow">Semantic-aware check</p><h3>Run the project’s existing validation</h3><p className="field-hint">This runs only after you click the button. Build and test profiles can execute code defined by the repository, so run them only for projects you trust. Passing checks are evidence, not a guarantee that the merge preserves intended behavior.</p></div>
                <label className="field"><span className="field-label">Validation profile</span><select value={validationProfile} onChange={(event) => { setValidationProfile(event.target.value); setValidationResult(null); }}><option value="">Choose based on this project…</option><option value="npm-build">npm build</option><option value="npm-test">npm test</option><option value="maven-test">Maven test</option><option value="gradle-test">Gradle test</option><option value="pytest">pytest</option></select></label>
                <div className="pr-actions"><button className="button button-primary" type="button" disabled={pullBusy || !validationProfile} onClick={runValidation}>{pullBusy ? "Running validation…" : "Run validation"}</button><button className="button button-quiet" type="button" disabled={pullBusy} onClick={closePullWorkspace}>Keep staged changes and close review</button><button className="button button-quiet" type="button" disabled={pullBusy} onClick={abortLocalMerge}>Abort local merge</button></div>
                {validationResult && <div className={`validation-result ${validationResult.success ? "is-pass" : "is-fail"}`} role="status"><strong>{validationResult.label}: {validationResult.success ? "passed" : validationResult.timed_out ? "timed out" : "failed"}</strong><span>{validationResult.message} {validationResult.duration_seconds}s{validationResult.exit_code != null ? ` · exit code ${validationResult.exit_code}` : ""}</span>{validationResult.output && <pre>{validationResult.output}</pre>}</div>}
              </section>
            </>}
          </div>}
        </section>

        <div className="workbench-grid">
          <form className="surface input-panel" onSubmit={analyzeConflict}>
            <div className="section-heading">
              <div>
                <p className="eyebrow">Step 1</p>
                <h2>Conflict input</h2>
              </div>
              <button className="button button-quiet" type="button" onClick={() => setConflictText(SAMPLE_CONFLICT)}>
                Load example
              </button>
            </div>

            <div className="field-grid">
              <label className="field">
                <span className="field-label">Repository (optional reference)</span>
                <input value={repository} onChange={(event) => setRepository(event.target.value)} placeholder="owner/repository" />
              </label>
              <label className="field">
                <span className="field-label">PR number</span>
                <input type="number" min="1" value={prNumber} onChange={(event) => setPrNumber(event.target.value)} placeholder="e.g. 42" />
              </label>
            </div>
            <label className="field file-field">
              <span className="field-label">File path (optional)</span>
              <input value={filePath} onChange={(event) => setFilePath(event.target.value)} placeholder="src/InventoryService.java" />
            </label>
            <ConflictEditor value={conflictText} onChange={setConflictText} disabled={busy} />
            <div className="form-footer">
              <span className="field-hint">The model and UI run locally; source code is not saved in MySQL.</span>
              <button className="button button-primary" type="submit" disabled={busy || !apiState.connected}>
                {busy ? "Working…" : "Analyze conflict"}
              </button>
            </div>
          </form>

          <section className="surface result-panel" aria-labelledby="result-title" aria-live="polite">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Step 2</p>
                <h2 id="result-title">Suggestion and review</h2>
              </div>
              {result && <span className="review-badge">Human review required</span>}
            </div>

            {!result ? (
              <div className="result-empty">
                <div className="empty-symbol" aria-hidden="true">⇄</div>
                <strong>Your candidate will appear here</strong>
                <span>Analyze a conflict to compare the two sides and the model’s suggestion.</span>
              </div>
            ) : (
              <>
                <div className="suggestion-summary">
                  <div>
                    <span className="field-hint">Model suggestion</span>
                    <strong>{result.predicted_strategy || "Needs manual review"}</strong>
                  </div>
                  <div className="confidence-box">
                    <span className="field-hint">Model score · uncalibrated</span>
                    <strong>{Math.round((result.confidence || 0) * 100)}%</strong>
                  </div>
                </div>

                <div className="strategy-picker">
                  <span className="field-label">Choose the strategy to preview</span>
                  <div className="strategy-options" role="group" aria-label="Resolution strategy">
                    {STRATEGIES.map((strategy) => (
                      <button
                        className={`strategy-button ${selectedStrategy === strategy ? "is-selected" : ""}`}
                        type="button"
                        key={strategy}
                        aria-pressed={selectedStrategy === strategy}
                        onClick={() => setSelectedStrategy(strategy)}
                      >
                        {strategy === "only left" ? "Keep base" : strategy === "only right" ? "Keep incoming" : strategy === "accept both sides" ? "Combine" : "Manual"}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="diff-grid">
                  <div className="code-pane">
                    <div className="code-pane-title"><span>Base / left</span><span>HEAD</span></div>
                    <pre>{result.left_code || "(empty side)"}</pre>
                  </div>
                  <div className="code-pane">
                    <div className="code-pane-title"><span>Incoming / right</span><span>PR branch</span></div>
                    <pre>{result.right_code || "(empty side)"}</pre>
                  </div>
                </div>

                <div className="candidate-pane">
                  <div className="code-pane-title"><span>Candidate preview</span><span>Not applied</span></div>
                  <pre>{candidate}</pre>
                </div>

                <button className="button button-primary save-button" type="button" onClick={saveDecision} disabled={busy || !databaseAvailable}>
                  {busy ? "Saving…" : "Save review decision"}
                </button>
                {!databaseAvailable && <p className="field-hint save-hint">Start the MySQL service to save decisions. Analysis remains available.</p>}
              </>
            )}
            {message && <p className="feedback success-feedback" role="status">{message}</p>}
            {error && <p className="feedback error-feedback" role="alert">{error}</p>}
          </section>
        </div>

        <ReviewHistory reviews={reviews} databaseAvailable={databaseAvailable} onRefresh={refreshReviews} />
      </main>
      <footer className="footer">Merge Review Workbench <span>·</span> edits the selected local checkout · reviewer decides · no push</footer>
    </div>
  );
}

export default App;
