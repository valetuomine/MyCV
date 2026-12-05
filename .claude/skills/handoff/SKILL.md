---
name: handoff
description: 'Write the state of the current MyCV work to the work item as a Handoff comment and print a ready start message for a new chat, or start the new session with it when the environment allows. Use when the context limit stops the chat (context-budget hook), or when asked to hand off, continue in a new chat or save the work state.'
argument-hint: '[optional work item id]'
user-invocable: true
---

# Handoff

Moves a long task to a new chat with a small context. The context-budget hook (`.claude/hooks/context-budget.mjs`) stops the chat at the limit and tells you to run this skill. Do not commit or push in this skill, except in a cloud session (see the last paragraph). The new session is started by this skill, never by the usage-band plugin: the plugin deliberately does not start sessions (*Context stop* in `.claude/rules/hooks.md` gives the reasons).

## Steps

1. **Find the work item.** Use the id in the arguments, else the one the chat works on (the branch name `feat/US-<id>_...` or `feat/<id>_...`, or the id the user named). With none, skip step 3 and print the message without the `Implement ...` and work item lines.
2. **Collect the state** with `git branch --show-current` and `git status --short`: the branch, the uncommitted changes (file list, not diffs), what is done and what remains against the `Toteutus` steps and the `Valmis, kun` criteria, the decisions made that the work item does not record, open problems, the side notes that are not yet ticketed or rejected (*Sivuhuomiot* in `CLAUDE.md`) and the next step.
3. **Write the comment** in Finnish with `wit_work_item_comment_write` (`action: add`, `format: Markdown`), titled `Handoff` as its first line, with the headings `Haara`, `Commitoimattomat muutokset`, `Tehty`, `Jäljellä`, `Päätökset`, `Käsittelemättömät sivuhuomiot` (leave out when none) and `Seuraava askel`. When the work has an open pull request and this session has a merge check job (`CronList`), name the pull request and say under `Seuraava askel` that the merge check must be scheduled again (*Wake Up After The Merge* in `create-pull-request/references/after-merge.md`). Keep it short and concrete: file names and facts, no narration. Post it yourself, not through `devops`: you have just composed the text, and the context is nearly full.
4. **Print the start message** in English in its own `text` block, in the kickoff prompt form of `write-user-story` (`references/kickoff-prompt.md`): the role line, `Implement User Story <id>: <title>.` (or the Task form), a line `Read the work item in Azure DevOps and follow the Toteutusohje at the end of its description, then read its latest Handoff comment and continue from it.`, the `Branch:` line, the `Skills:` line when the chat used some, the line `When every Valmis, kun criterion holds, ship the change with /create-pull-request.` and the last line `Reply to me in Finnish, even though this prompt is in English.` Add `The changes are in the working tree of this checkout and belong to this work item: do not discard them.` when there are uncommitted changes.
5. **Start the new session.** Uncommitted changes do not stop it: most handoffs happen in the middle of code changes, and in the desktop app the new session continues on them in this same checkout (`use_worktree: false`). This chat only hands the work over and makes no more edits, commits or pushes after the call, so the two sessions never write at once. Do it when all of these hold, and otherwise skip to step 6:
   - `mcp__ccd_session__start_session` (desktop app) or `create_session` (cloud) is available. Load a deferred tool with `ToolSearch` first.
   - In the cloud, the work has left the container (committed and pushed to the `azure` remote, or the patch published, see the last paragraph).
   - The Handoff comment was written in step 3 (a work item exists and Azure DevOps was reachable), so the new session has it to continue from.

   Call `start_session` with:
   - `initiation: user_asked`: the user decided in US-219 that a handoff continues in a new session, also when the context limit runs `/handoff` and the user did not type it. If the app refuses that, retry once as `own_initiative`, so the user gets a session card to start.
   - `context: fresh`, and always `use_worktree: false`: the new session continues on this branch in this checkout, while a new worktree would be cut from the default branch.
   - a `title` of the form `US-<id>: <short title>` (a Task: `Task-<id>: ...`) under 60 characters, a short `background` of at least 80 characters, and the start message of step 4 as the `prompt`. The started session may hand off again by itself when it reaches its own context limit: every jump shows as a session card, so the user keeps the control.
   - no `wake_when_done`.

   In the cloud, `create_session` takes the title and the prompt as its own schema names them: the list above is `start_session`'s. The session card is the user's view of the jump. The app continues this chat anyway when the new session ends its turn: then only answer that the work continues in the new session, and run neither `/handoff` nor `start_session` again. When the call is refused or fails, go on to step 6.
6. **Tell the user** in Finnish what happened: the new session started (link it as the app shows it) and this chat can be closed, or the message is printed above and the user opens a new chat and pastes it, naming the reason (no work item, the Handoff comment could not be written, no session tool, a refused start, or in the cloud work that has not left the container). When the session started with uncommitted changes, say that it continues on them in this checkout and that this chat must not edit files any more.

In a cloud session the container and its commits are discarded, so unfinished work must leave it before the comment is written. Commit it on the feature branch (never `main`), then push the branch to the `azure` remote when the session runs in the `MyCV` environment (`.claude/skills/create-pull-request/references/cloud-session.md`), or otherwise publish the patch as steps 1–3 of `.claude/skills/create-pull-request/references/cloud-handoff.md` say. Put the pushed branch or the patch page URL in the Handoff comment and the start message.
