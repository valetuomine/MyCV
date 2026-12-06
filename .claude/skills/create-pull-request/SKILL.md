---
name: create-pull-request
description: 'Ship finished MyCV work as an Azure DevOps pull request end to end: create or reuse the work item, create the branch, run the pipeline checks, review the code and let the user pick the fixes, split the changes into commits, push, and open the PR linked to the work item. Use when the user asks to create a PR, ship, open a pull request, or "make this ready for review".'
argument-hint: '[work item ID, or what the change is about]'
user-invocable: true
model: sonnet
---

# Create A Pull Request

Use this workflow to take changes in the working tree all the way to an open pull request in the `MyCV` repository (Azure DevOps project `MyCV`). `<project url>` below is `projectUrl` in `.claude/azure-devops.json`. The user's manual steps are to decide which code review findings to fix, to comment on the code before it is committed, and to review and complete the pull request, so every other step happens here without asking for approval in between. Stop and ask only when something below says so.

## Role

Act as a senior developer, code reviewer and release engineer: review the diff critically, keep the commits focused, and leave a pull request that is easy to review. If the chat began with an `Act as ...` line for the implementation work, that role still applies to the code; this role leads the review, commit and PR steps. Roles never override `CLAUDE.md`. See `references/roles.md` in the `write-user-story` skill.

## Never Commit On `main`

Every change reaches `main` through a pull request, however small: a one-line fix, a typo, a skill or README tweak. No commit is ever made on local `main`, not even one you plan to move to a branch later.

- Run `git branch --show-current` right before **every** `git commit`, including follow-up commits to a pull request that is already open. The user may have completed the PR, switched branches or pulled `main` since your last step.
- If it prints `main`, do not commit. Go through [references/branch.md](references/branch.md): it creates a feature branch and the uncommitted changes carry over.
- If it prints a feature branch that has a pull request, have `devops` (*Delegation* in `CLAUDE.md`) confirm that it is still active before committing. If the PR was completed or abandoned, the new commits need a new branch and a new pull request: run the whole workflow again.

## Workflow

Each step has its rules in a reference file. Read a file when you reach its step, and skip the files of steps that do not apply, such as `pull-request.md` when the branch already has an active pull request.

In a cloud session (`CLAUDE_CODE_REMOTE` is `true`), read [references/cloud-session.md](references/cloud-session.md) before step 1. `origin` is the public GitHub mirror there, so the branch, the checks and the push follow that file.

1. **Inspect the changes.** Run `git status` and `git diff` (including untracked files) and understand what the change does. If there is nothing to commit, stop and tell the user. If the change adds something production needs, such as a new setting or secret, an external service, a migration that drops or moves data, a redirect URI or origin, or a runtime dependency, add it to the local-only production notes `docs/azure-deployment.md` and their Finnish copy `docs/azure-deployment.fi.md`, with a change log row in both. Put the public-safe part, without IDs or personal data, in `README.md`.
2. **Resolve the work item.** Read [references/work-item.md](references/work-item.md).
3. **Check the current branch and create the feature branch.** Work happens in the main checkout by default: if the current branch is wrong for this work, switch to `main` and pull from `origin` first. A worktree is the exception for parallel sessions: there, branch from `origin/main` without touching the main checkout. Read [references/branch.md](references/branch.md).
4. **Run the checks.** Read [references/checks.md](references/checks.md) and run only the parts for the areas the change touches, in a `qa` subagent that only reports. Fix anything that fails before continuing, giving the fixes to the agent of the area.
5. **Review the code**, then wait for the user to choose which findings to fix and to give their own comments on the code. A follow-up push to an active pull request, and each round of fixes for the user's comments or edits, gets a delta review of only the new changes, never a second full review. Read [references/code-review.md](references/code-review.md).
6. **Commit** the changes as several focused commits. Read [references/commits.md](references/commits.md). Before the first commit, if the change touches code under `src` and `graphify-out/graph.json` exists, refresh the local code graph; see *Code graph* in [references/checks.md](references/checks.md).
7. **Push** the branch: `git push -u origin <branch>`. The `origin` remote pushes only to Azure DevOps; the pipeline copies `main` to GitHub after the merge, so feature branches never go to GitHub. In a cloud session, push as `cloud-session.md` says instead.
8. **Open the pull request** and post the reviewer comment. Read [references/pull-request.md](references/pull-request.md). If the branch already has an active pull request, as when fixing review comments, the push updates it: skip creating a new one. Then delete the cloud handoff page if the change came from one; see *Cloud Handoff* below. In the desktop app (`CLAUDE_CODE_ENTRYPOINT` is `claude-desktop`), in the main checkout and in a worktree, also schedule the merge check, after `CronList` shows that this pull request has none yet (*Wake Up After The Merge* in [references/after-merge.md](references/after-merge.md)).
9. **Report** the PR link, the work item link, the commit list and the check results to the user, and end with the follow-up prompts. See *Report* below and [references/follow-up-prompts.md](references/follow-up-prompts.md).

How the pipelines move the work items after the merge, what to do when they did not move, how the session wakes up after the merge, how the main checkout returns to `main`, and how a worktree is removed, is in [references/after-merge.md](references/after-merge.md). Read it when the user says the pull request was completed or asks about work item states after a merge.

## Cloud Handoff

The handoff page is the fallback for a cloud session that cannot push: another environment, or a push that failed. Such a session publishes its patch on a private page (an artifact linked from the work item's discussion, or from an idea's `handoffUrl`). How a cloud session makes the patch and posts the handoff comment, and how a local chat applies it, is in [references/cloud-handoff.md](references/cloud-handoff.md). Once the pull request is open, the branch and the pull request hold everything the page carried, so delete it:

- Delete it with the `Artifact` tool (`action: delete`, the page's `url`). The user confirms the delete.
- If an idea on the ideas page still points to it in `handoffUrl`, remove that field with `ArtifactData` (`action: update`, `{"handoffUrl": {"__delete__": true}}`).
- The work item's discussion still links to the deleted page. That is expected: the pull request replaces it.
- Keep the page if the patch did not apply in full or the pull request was not opened, and say why in the report.

## Report

End with:

- The PR link: `<project url>/_git/MyCV/pullrequest/<id>`
- The work item link, whether it was created or reused, and whether its description or `Toteutusohje` was added or updated
- The branch name and the list of commits
- The check results
- The code review findings that were fixed and those left as they are, and the user's own comments that were fixed
- Any changes left uncommitted because they were unrelated
- What was added to the production notes, if anything
- Whether a cloud handoff page was deleted
- In a cloud session, the result of the `git ls-remote` checks
- In the main checkout, what happens after the merge: in the desktop app, that an hourly check scheduled with `CronCreate` (it lives only as long as this session) will see the merge, switch the checkout back to an up-to-date `main` and ask whether to delete the branch, and that the session is archived as its very last step only in the turn after the user answers that question (the app asks the user to approve), never by the check alone; in the CLI, that the user says when the pull request was completed (*In The Main Checkout* in [references/after-merge.md](references/after-merge.md))
- In a worktree session, what happens after the merge: in the desktop app, that an hourly check scheduled with `CronCreate` (it lives only as long as this session) will see the merge, report and archive this session, that archiving only detaches the worktree's HEAD, and that the user runs `/clean-branches` from the main checkout or another session to remove the folder and the branch with one approval; in the CLI, the `git worktree remove` command (*Wake Up After The Merge* and *Remove The Worktree* in [references/after-merge.md](references/after-merge.md))
- The follow-up prompts, last
