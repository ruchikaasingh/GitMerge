"""Review and resolve PR conflicts in the developer's selected local checkout.

The service can fetch and merge, but it never commits or pushes. The local repo
must be clean and checked out at the PR head before the merge begins.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import time
import uuid
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from conflict_resolver import parse_git_conflict, resolve_conflict


_sessions: dict[str, dict] = {}
_PR_URL = re.compile(r"^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/pull/(\d+)/?(?:\?.*)?$")
_CONFLICT = re.compile(
    r"(?m)^<<<<<<<[^\r\n]*\r?\n.*?^=======[ \t]*\r?\n.*?^>>>>>>>[^\r\n]*(?:\r?\n|$)", re.DOTALL
)
_STRATEGIES = {"only left", "only right", "accept both sides"}
_VALIDATION_PROFILES = {"maven-test", "gradle-test", "npm-test", "npm-build", "pytest"}


def _run(args: list[str], cwd: Path | None = None, *, env: dict | None = None, timeout: int = 90) -> str:
    try:
        result = subprocess.run(
            args, cwd=cwd, env=env, check=False, capture_output=True, text=True,
            timeout=timeout, encoding="utf-8", errors="replace",
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"Could not run Git ({exc}). Install Git and ensure it is on PATH.") from exc
    if result.returncode:
        detail = (result.stderr or result.stdout).strip().splitlines()
        raise RuntimeError(detail[-1][:400] if detail else "Git operation failed.")
    return result.stdout.strip()


def _git_env(token: str | None = None) -> dict[str, str]:
    env = os.environ.copy()
    if token:
        credential = base64.b64encode(f"x-access-token:{token}".encode()).decode()
        env.update({
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": "http.https://github.com/.extraheader",
            "GIT_CONFIG_VALUE_0": f"AUTHORIZATION: basic {credential}",
        })
    return env


def _github_json(url: str, token: str | None) -> dict:
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "Merge-Review-Workbench"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        with urlopen(Request(url, headers=headers), timeout=20) as response:
            return json.loads(response.read())
    except HTTPError as exc:
        if exc.code in (401, 403, 404):
            raise RuntimeError("GitHub could not read this pull request. Check access and your local token/credentials.") from exc
        raise RuntimeError(f"GitHub request failed with HTTP {exc.code}.") from exc
    except (URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise RuntimeError("Could not reach GitHub. Check your internet connection and try again.") from exc


def _remote_slug(remote: str) -> str | None:
    remote = remote.strip()
    if remote.startswith("git@github.com:"):
        path = remote.removeprefix("git@github.com:")
    else:
        parsed = urlparse(remote)
        if parsed.hostname != "github.com":
            return None
        path = parsed.path.lstrip("/")
    if path.endswith(".git"):
        path = path[:-4]
    return path.rstrip("/").lower()


def _repo_root(path_text: str) -> Path:
    if not path_text.strip():
        raise ValueError("Enter the folder path of your existing local repository checkout.")
    try:
        selected = Path(path_text).expanduser().resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        raise ValueError("The selected local repository folder does not exist.") from exc
    if not selected.is_dir() or not (selected / ".git").exists():
        raise ValueError("Select the root folder of an existing Git checkout (the folder containing .git).")
    actual = Path(_run(["git", "rev-parse", "--show-toplevel"], selected)).resolve()
    if actual != selected:
        raise ValueError("Select the repository root folder, not a subfolder within the repository.")
    return actual


def _git_path(repo_dir: Path, path_name: str) -> Path:
    path = Path(_run(["git", "rev-parse", "--git-path", path_name], repo_dir))
    return path if path.is_absolute() else repo_dir / path


def _unmerged_paths(repo_dir: Path) -> list[str]:
    return _run(["git", "diff", "--name-only", "--diff-filter=U"], repo_dir).splitlines()


def _conflict_files(repo_dir: Path) -> list[dict]:
    found = []
    root = repo_dir.resolve()
    for relative in _unmerged_paths(repo_dir):
        file_path = (repo_dir / relative).resolve()
        if not file_path.is_relative_to(root) or not file_path.is_file():
            continue
        try:
            content = file_path.read_bytes().decode("utf-8")
        except UnicodeDecodeError:
            continue
        hunks = list(_CONFLICT.finditer(content))
        if not hunks:
            continue
        suggestions = []
        for hunk in hunks:
            parsed = parse_git_conflict(hunk.group())
            try:
                analysis = resolve_conflict(parsed["left_code"], parsed["right_code"])
                suggestions.append({"strategy": analysis["predicted_strategy"], "confidence": analysis["confidence"]})
            except Exception:
                suggestions.append({"strategy": None, "confidence": None})
        found.append({"path": relative.replace("\\", "/"), "conflicts": len(hunks),
                      "content": content, "suggestions": suggestions})
    return found


def inspect_pull_request(url: str, local_repo_path: str) -> dict:
    match = _PR_URL.fullmatch(url.strip())
    if not match:
        raise ValueError("Enter a GitHub pull request URL such as https://github.com/owner/repository/pull/42.")
    owner, repo, number = match.groups()
    slug = f"{owner}/{repo}"
    repo_dir = _repo_root(local_repo_path)
    token = os.getenv("GITHUB_TOKEN") or None
    pr = _github_json(f"https://api.github.com/repos/{slug}/pulls/{number}", token)
    if pr.get("state") != "open":
        raise ValueError("This pull request is not open.")
    head = pr.get("head", {})
    base = pr.get("base", {})
    base_branch = base.get("ref")
    if (base.get("repo") or {}).get("full_name", "").lower() != slug.lower():
        raise ValueError("Fork-based pull requests are not supported yet.")
    if (head.get("repo") or {}).get("full_name", "").lower() != slug.lower():
        raise ValueError("This version supports a PR branch from the same repository, not a fork.")

    remote = _run(["git", "remote", "get-url", "origin"], repo_dir)
    if _remote_slug(remote) != slug.lower():
        raise ValueError("The selected checkout's origin does not match the repository in the pull request URL.")
    if _run(["git", "status", "--porcelain", "--untracked-files=all"], repo_dir):
        raise ValueError("The selected checkout has uncommitted or untracked changes. Commit or save them elsewhere, then retry.")
    if _git_path(repo_dir, "MERGE_HEAD").exists():
        raise ValueError("This checkout already has a merge in progress. Finish it or run git merge --abort first.")
    branch = _run(["git", "branch", "--show-current"], repo_dir)
    if branch != head.get("ref"):
        raise ValueError(f"Check out the PR source branch '{head.get('ref')}' in the selected repository, then retry.")
    head_sha = head.get("sha", "")
    if not head_sha or _run(["git", "rev-parse", "HEAD"], repo_dir) != head_sha:
        raise ValueError("The local PR branch is not at the latest PR head. Fetch/pull that branch, then retry.")
    if not base_branch:
        raise ValueError("GitHub did not provide the PR base branch.")

    env = _git_env(token)
    base_ref = f"refs/merge-review/{number}/base"
    fetch_url = f"https://github.com/{slug}.git"
    _run(["git", "fetch", "--no-tags", fetch_url, f"+refs/heads/{base_branch}:{base_ref}"], repo_dir, env=env)
    base_sha = _run(["git", "rev-parse", base_ref], repo_dir)
    merge = subprocess.run(
        ["git", "merge", "--no-commit", "--no-ff", base_ref], cwd=repo_dir, env=env,
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    unmerged = _unmerged_paths(repo_dir)
    if merge.returncode and not unmerged:
        if _git_path(repo_dir, "MERGE_HEAD").exists():
            _run(["git", "merge", "--abort"], repo_dir)
        detail = (merge.stderr or merge.stdout).strip().splitlines()
        raise RuntimeError(detail[-1][:400] if detail else "Git could not merge the base branch into the selected PR checkout.")

    conflicts = _conflict_files(repo_dir)
    text_paths = {item["path"] for item in conflicts}
    if any(path.replace("\\", "/") not in text_paths for path in unmerged):
        _run(["git", "merge", "--abort"], repo_dir)
        raise RuntimeError("This PR has a binary, rename, or unsupported conflict. The local merge was aborted; only textual conflicts are supported.")

    workspace_id = uuid.uuid4().hex
    _sessions[workspace_id] = {"repo": repo_dir, "head_sha": head_sha, "base_sha": base_sha}
    return {
        "workspace_id": workspace_id, "repository": slug, "pull_number": int(number),
        "title": pr.get("title", ""), "base_branch": base_branch, "head_branch": branch,
        "head_sha": head_sha, "base_sha": base_sha,
        "conflict_count": sum(item["conflicts"] for item in conflicts), "files": conflicts,
        "message": "The merge is open in the selected local checkout. Resolutions will be written there; nothing was pushed.",
    }


def _session_repo(workspace_id: str) -> tuple[dict, Path]:
    session = _sessions.get(workspace_id)
    if not session or not session["repo"].is_dir():
        raise ValueError("This review session is no longer active. Inspect the pull request again.")
    repo_dir = session["repo"]
    if _run(["git", "rev-parse", "--verify", "HEAD"], repo_dir) != session["head_sha"]:
        raise ValueError("The PR branch changed during review. Stop and inspect the pull request again.")
    if _run(["git", "rev-parse", "--verify", "MERGE_HEAD"], repo_dir) != session["base_sha"]:
        raise ValueError("The expected merge is no longer active in this repository.")
    return session, repo_dir


def resolve_local_workspace(workspace_id: str, strategy: str, manual_code: str | None = None,
                            manual_path: str | None = None) -> dict:
    _, repo_dir = _session_repo(workspace_id)
    if strategy not in _STRATEGIES | {"manual"}:
        raise ValueError("Choose keep PR side, keep base side, combine, or provide a manual file resolution.")
    if strategy == "manual" and (manual_code is None or not manual_path):
        raise ValueError("Choose a file and enter its complete resolved content for a manual choice.")

    updated = []
    for item in _conflict_files(repo_dir):
        if strategy == "manual" and item["path"] != manual_path:
            continue
        path = (repo_dir / item["path"]).resolve()
        original = path.read_bytes().decode("utf-8")
        if strategy == "manual":
            newline = "\r\n" if "\r\n" in original else "\n"
            content = re.sub(r"\r?\n", newline, manual_code)
        else:
            def replace(match: re.Match) -> str:
                parts = re.match(
                    r"^<<<<<<<[^\r\n]*\r?\n(.*?)^=======[ \t]*\r?\n(.*?)^>>>>>>>[^\r\n]*(?:\r?\n|$)",
                    match.group(), re.DOTALL | re.MULTILINE,
                )
                if not parts:
                    raise ValueError("Could not parse a conflict hunk. Use manual file resolution.")
                left, right = parts.groups()
                if strategy == "only left":
                    return left
                if strategy == "only right":
                    return right
                newline = "\r\n" if "\r\n" in match.group() else "\n"
                return left.rstrip("\r\n") + newline + right.lstrip("\r\n")
            content = _CONFLICT.sub(replace, original)
        if _CONFLICT.search(content):
            raise ValueError(f"Conflict markers remain in {item['path']}; edit the complete file manually.")
        path.write_text(content, encoding="utf-8", newline="")
        _run(["git", "add", "--", item["path"]], repo_dir)
        updated.append(item["path"])
    remaining = _conflict_files(repo_dir)
    return {
        "resolved_files": updated, "remaining_conflicts": sum(item["conflicts"] for item in remaining),
        "files": remaining,
        "message": "Resolution was written and staged in the selected local repository. The merge remains open for you to review and commit. Nothing was pushed.",
    }


def run_workspace_validation(workspace_id: str, profile: str) -> dict:
    """Run one explicitly selected, repository-native build/test profile."""
    _, repo_dir = _session_repo(workspace_id)
    if profile not in _VALIDATION_PROFILES:
        raise ValueError("Choose one of the supported validation profiles.")
    if _unmerged_paths(repo_dir):
        raise ValueError("Resolve all conflict files before running validation.")

    if profile == "maven-test":
        wrapper = repo_dir / ("mvnw.cmd" if os.name == "nt" else "mvnw")
        if wrapper.is_file():
            command = [str(wrapper), "test"]
        else:
            executable = shutil.which("mvn")
            if not executable:
                raise ValueError("Maven was not found. Add the Maven wrapper or install Maven, then try again.")
            command = [executable, "test"]
        label = "Maven tests"
    elif profile == "gradle-test":
        wrapper = repo_dir / ("gradlew.bat" if os.name == "nt" else "gradlew")
        if wrapper.is_file():
            command = [str(wrapper), "test"]
        else:
            executable = shutil.which("gradle")
            if not executable:
                raise ValueError("Gradle was not found. Add the Gradle wrapper or install Gradle, then try again.")
            command = [executable, "test"]
        label = "Gradle tests"
    elif profile in {"npm-test", "npm-build"}:
        package_file = repo_dir / "package.json"
        if not package_file.is_file():
            raise ValueError("package.json was not found in the repository root.")
        try:
            package = json.loads(package_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ValueError("Could not read the root package.json.") from exc
        script = "test" if profile == "npm-test" else "build"
        if not (package.get("scripts") or {}).get(script):
            raise ValueError(f"The root package.json does not define an npm {script} script.")
        executable = shutil.which("npm")
        if not executable:
            raise ValueError("npm was not found on the API server's PATH.")
        command = [executable, "run", script]
        label = f"npm {script}"
    else:
        if not any((repo_dir / name).exists() for name in ("pyproject.toml", "pytest.ini", "setup.cfg", "tests")):
            raise ValueError("No Python project or tests folder was found in the repository root.")
        executable = shutil.which("pytest")
        if not executable:
            raise ValueError("pytest was not found on the API server's PATH.")
        command = [executable]
        label = "pytest"

    started = time.monotonic()
    try:
        completed = subprocess.run(
            command, cwd=repo_dir, check=False, capture_output=True, text=True,
            timeout=300, encoding="utf-8", errors="replace", shell=False,
        )
    except subprocess.TimeoutExpired as exc:
        output_parts = []
        for part in (exc.stdout, exc.stderr):
            if isinstance(part, bytes):
                part = part.decode("utf-8", errors="replace")
            if part:
                output_parts.append(part)
        output = "\n".join(output_parts)
        return {
            "profile": profile, "label": label, "success": False, "timed_out": True,
            "exit_code": None, "duration_seconds": round(time.monotonic() - started, 1),
            "output": output[-16000:],
            "message": "Validation stopped after the 5 minute time limit.",
        }
    except OSError as exc:
        raise RuntimeError(f"Could not start {label}: {exc}") from exc

    output = "\n".join(part for part in (completed.stdout, completed.stderr) if part)
    return {
        "profile": profile, "label": label, "success": completed.returncode == 0,
        "timed_out": False, "exit_code": completed.returncode,
        "duration_seconds": round(time.monotonic() - started, 1),
        "output": output[-16000:],
        "message": "Validation passed." if completed.returncode == 0 else "Validation failed. Review the output before deciding what to do next.",
    }


def close_workspace(workspace_id: str) -> None:
    _, repo_dir = _session_repo(workspace_id)
    if _unmerged_paths(repo_dir):
        raise ValueError("Conflicts remain. Resolve them or abort the merge before closing this review session.")
    _sessions.pop(workspace_id, None)


def abort_workspace(workspace_id: str) -> None:
    _session_repo(workspace_id)
    repo_dir = _sessions[workspace_id]["repo"]
    _run(["git", "merge", "--abort"], repo_dir)
    _sessions.pop(workspace_id, None)
