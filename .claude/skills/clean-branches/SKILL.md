---
name: clean-branches
description: 'Find the local branches and worktrees of MyCV work that are finished (the pull request is completed, the work reached main by another route, or the branch was never pushed and has nothing main lacks), show them as a table with the reasons for keeping the rest, list old branches in a table of their own, and delete only after the user agrees, including an empty leftover worktree folder. Use when asked to clean up branches or worktrees, when the session start hint reports branches with a deleted upstream, or after a pull request was completed.'
user-invocable: true
---

# Clean branches

Pull requests are squash-merged, so `git branch --merged` never recognises a finished branch, and `git branch -D` cannot be undone. This skill decides from the pull request and from what `origin/main` already contains, not from `git branch --merged`, and deletes nothing before the user says yes. It enforces the worktree lifecycle rule in *Remove The Worktree* in `create-pull-request/references/after-merge.md`. A session in the main checkout, the default, switches back to `main` after its merge and deletes its own branch on the user's yes (*In The Main Checkout* in `create-pull-request/references/after-merge.md`); this skill handles worktrees and whatever that left. Run it after a worktree's merge, from the main checkout or another session, because the session that did the work cannot remove its own folder. The table in step 5 is the only approval the removal needs, and it cannot be given in advance. The session start hook only counts branches whose upstream is `gone`; that is a hint and never proof.

A branch is deleted in only four cases, and each is checked in step 4: its latest pull request commit is its tip (path A), it was never pushed and has no commit that `origin/main` lacks (path B), every change after its last pull request is already in `main` (path C), or it is older than 30 days and the user chooses it from its own table (path D). Every other branch stays.

## Steps

1. **List.** Run `git fetch --prune origin`, so that `origin/main` is current, then `git worktree list --porcelain` and `git branch -vv`. Note the current branch (`git branch --show-current`) and the full tip of every local branch (`git rev-parse <branch>`).
2. **Skip at once** and list with the reason: `main`, the current branch, a branch checked out in the main checkout (even when merged: the session there switches to `main` first, as *In The Main Checkout* in `after-merge.md` says, and this skill never does it), and the worktree this session runs in (`git rev-parse --show-toplevel`; a detached HEAD there has no current branch, so compare the path), together with the branch whose tip its HEAD is. Also skip the main checkout itself, the first block of `git worktree list --porcelain`, whatever its HEAD is: it is never removed, and its HEAD may be detached at an ancestor of `origin/main` (the sync script does that), which would otherwise look like a candidate worktree.
3. **Look up the pull requests** of every other branch with one `devops` subagent (*Delegation* in `CLAUDE.md`, with its `general-purpose` fallback). Give it the branch names and tell it to call `repo_pull_request` for each (`action` `list`, `sourceRefName` `refs/heads/<branch>`, `status` `All`; project and repository `MyCV`) and to return, for every branch, ALL its pull requests, each with its id, title, status and `lastMergeSourceCommit.commitId` as the full hash, or `no pull requests` when the call succeeded and found none. It says which lookup failed or was cut off. The result drives deletion: a branch that is missing from the answer, or whose lookup failed or is incomplete (such as a shortened hash), is looked up again or kept. Consider all of a branch's pull requests, never only the one with the highest `pullRequestId`, because a reused branch name can have several and a newer abandoned or active one must not hide an older completed one. Compare the branch tip with each completed pull request's `lastMergeSourceCommit.commitId`. The git checks and the deletion stay in this session.
4. **Decide.** A branch with an `active` pull request is always kept, whatever the paths below say. Otherwise it is a candidate through one of the first three paths, or goes to the old branches table through path D:
   - **A. Pull request tip.** At least one pull request is `completed` and its `lastMergeSourceCommit` equals the branch tip.
   - **B. Never pushed, nothing to lose.** No pull request of any status is found, and all three hold: `git merge-base --is-ancestor <branch> origin/main` succeeds, so the branch has no commit of its own; `git config --get branch.<branch>.remote` prints nothing, so it has no upstream configured (a gone upstream still prints a remote, and the branch stays out of this path); and `git ls-remote --heads origin <branch>` prints nothing, so it is not on origin. A branch the desktop app created and never used ends here. A pull request of any status, an upstream, a branch on origin or a tip that is not an ancestor of `origin/main` rules the path out.
   - **C. The work reached main by another route.** At least one pull request is `completed`, the tip differs from the `lastMergeSourceCommit` of every one of them, and the tip is a descendant of one of them (`git merge-base --is-ancestor <LAST_MERGE_SOURCE> <tip>`; take the highest pull request id among those, and a tip that is not a descendant of any is a reused or rebased branch and stays). Every change after that commit must already be in `main`:
     1. Find the squash commits that may hold them with `git log origin/main --format='%H %s' --grep 'User Story <id>:' --grep 'US-<id>:'` (the work item id of the branch, and of the pull request titles; the colon keeps `US-23` from matching `US-233`).
     2. Compare `git diff <LAST_MERGE_SOURCE> <tip> | git patch-id --stable` with `git show <squash> | git patch-id --stable` for each candidate. A match means the change is in `main`.
     3. When no patch-id matches, compare the changed lines file by file: for every file in `git diff --name-only <LAST_MERGE_SOURCE> <tip>`, take the lines that begin with `+` or `-` in the branch diff of that file, without the `+++` and `---` headers, and check that every one of them occurs, with the same sign, among the lines of the same kind in the diff of the same file in `git show <squash> -- <file>`. A file that the squash does not touch counts as missing, and a line that occurs only in another file does not count. The path holds only when no line of any file is missing. A squash commit may contain more than the branch added, but never less. Show `git diff --stat <LAST_MERGE_SOURCE> <tip>` in the table row, so that the user sees what the match covers.
     4. Keep the branch, and say which line was missing, when any change is not found. Name the pull request that brought the changes to `main` for the table (the pull request of the matching squash commit, found from its commit title).
   - **D. Old branch.** The branch is not a candidate through A, B or C, and its latest commit is more than 30 days old (`git log -1 --format=%ct <branch>` against the current time). Do not list it as a candidate. It goes to the old branches table in step 5, with `git log --oneline origin/main..<branch>` (the commits that `main` lacks; empty means none) and the date of its latest commit, and the user decides about it separately.

   Keep the branch, with the reason, when:
   - no pull request is found and path B does not hold (an upstream that is `gone` is not enough),
   - any of its pull requests is `active`, even when an older one is completed,
   - none of its pull requests is `completed` (all `abandoned`) and path B does not hold,
   - the tip differs from the `lastMergeSourceCommit` of every completed pull request and path C does not hold, and the branch is not old enough for path D,
   - its worktree has uncommitted changes (`git -C <path> status --short` prints something),
   - its worktree is locked (`locked` in `git worktree list --porcelain`),
   - its worktree has a detached HEAD that is neither the tip of a candidate branch nor an ancestor of `origin/main` (`git merge-base --is-ancestor <HEAD> origin/main`),
   - its worktree contains a symbolic link or junction (check at least `node_modules`), because removing the folder could empty the link's target,
   - its worktree belongs to a live Claude desktop app session: archive that session after the user agrees (`archive_session`), or keep it and say why, instead of removing the folder under the session.

   These worktree reasons apply to a branch from every path, also path D, and to a detached worktree on its own.

   Archiving a desktop session detaches its worktree's HEAD at the branch tip, and the worktree folder stays (checked on a throwaway session with its own worktree, US-229). A detached worktree whose HEAD equals the tip of a candidate branch belongs to that branch, and an already archived session does not keep it: it is a candidate with the branch. A detached worktree whose HEAD is an ancestor of `origin/main` is a candidate too, on its own, when no reason above keeps it; the reason is that its commit is already in `main`.
5. **Show the tables.**
   - **Candidates:** branch or `(irrotettu)` for a detached worktree, the path and the reason (`pull request N`, `ei pull requestia, kärki on origin/mainissa, ei pushattu` for path B, `kärki on origin/mainissa` for a detached worktree, or `muutokset mainissa pull requestin N kautta` for path C), and the worktree path or none. For path A give the completed pull request whose `lastMergeSourceCommit` equals the tip, as its id, and the highest id when several match.
   - **Old branches (path D):** branch, date of its latest commit, the commits that `main` lacks, and the worktree path or none.
   - **Kept branches** with the reason.

   For every candidate and old branch worktree also run `git -C <path> status --short --ignored` and list the ignored local files it would lose (such as `.env.local`, `.playwright-mcp/` and `graphify-out/`), because `git worktree remove` deletes them even when the working tree is clean. Ask the user which candidates to delete. Ask about the old branches as a separate question, showing the commits `main` lacks, and never in the same answer as the candidates: agreeing to the candidates does not cover an old branch. If there are no candidates and no old branches, say so and stop.
6. **Delete after the user agrees**, one candidate at a time (an old branch only when the user chose it from its own table):
   1. Its worktree, if any: `git worktree remove <path>`, never with `--force`, and only when the working tree is clean. If git refuses, keep the branch too and report why.
   2. Then the branch: `git branch -D <branch>` (`-d` refuses squash-merged branches).

   **Exception: `git worktree remove` fails with "Permission denied".** A live session, an open window or a terminal holds the folder, and git has often already dropped the worktree. Keep the branch for now, report it and ask the user to close the session or window. After the user has closed it, check `git worktree list`:
   - The worktree is no longer listed and the folder is empty: delete the folder (without `-Recurse` or `-Force`) and then the branch. The approval in step 5 covers this.
   - The folder is not empty or the worktree is still listed: keep both and report it.
7. **Report** what was deleted and what was kept.

## Never

- Delete `main`, the current branch, a branch with an active pull request, or a branch that no path in step 4 covers. A branch with no pull request is deleted only through path B, or path D with the user's separate yes.
- Treat a deleted upstream, a branch name or a `claude/` prefix as a reason to delete.
- Use `--force` with `git worktree remove`, or remove a worktree whose working tree is not clean.
- Delete anything before the user has agreed to the table. The agreement cannot be given in advance, and no wake-up, hook or other session gives it for the user. An old branch needs its own yes.
- Change the main checkout's branch, or delete remote branches.
- Use the desktop app's `clean_up_worktrees` instead of this check; it does not look at the pull request or at `origin/main`.
