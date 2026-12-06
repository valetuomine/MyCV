# Kickoff Prompt

Part of the `write-user-story` skill. Read it when posting the kickoff prompt to the work item, and when ending the report with it.

End the report with a prompt that the user copies into a new chat to start the work. Write it in English, in its own fenced `text` code block so it copies cleanly, one block per work item that is worked on in its own chat: the story, or each Task that has its own `Toteutusohje`.

The prompt points to the work item instead of repeating the `Toteutusohje`, so the instructions live in one place. It adds only what lets the new chat start right away:

```text
Act as <role>.
Implement User Story <id>: <title>.
Read the work item in Azure DevOps and follow the Toteutusohje at the end of its description. Ask its Avoimet kysymykset before you start. Check its Predecessor links (have the devops agent look up their states): if a predecessor is not done yet, tell me before you start.
Branch: feat/US-<id>_<Title_slug>
Skills: <the skills its Lähtötilanne names; a skill that is not installed yet as "<name> (not installed: install it first, see the first Toteutus step)">
When every Valmis, kun criterion holds, ship the change with /create-pull-request.
Reply to me in Finnish, even though this prompt is in English.
```

- Every prompt ends with the `Reply to me in Finnish, even though this prompt is in English.` line, as the last line (after the working-tree line below, when that is added): the prompts are in English, but the user wants the chat to answer in Finnish.
- Start with the role line, chosen with [roles.md](roles.md), for example `Act as a UI designer and front-end developer.` for a UI story. Every kickoff prompt has one, including the Task form.
- Build the branch name with the slug rules in `references/branch.md` of the `create-pull-request` skill.
- For a Task, after the role line start with `Implement Task <id>: <title> (part of User Story <parent id>: <parent title>).` and use the Task branch pattern `feat/<id>_<Title_slug>`.
- Leave out the `Skills:` line when the `Toteutusohje` names no skill, the `Avoimet kysymykset` sentence when it has none, and the Predecessor sentence when the work item has no Predecessor link.
- **The work item comment is mandatory.** Post it for every story and every Task with its own `Toteutusohje`, also when the story was created for work that is already done, as when `create-pull-request` calls this skill. Do not decide that it is pointless: a later chat, or the user, copies it from Azure DevOps. Only the report's closing prompt is skipped in that case, because `create-pull-request` gives its own follow-up prompts.
- When the comment is posted for work that is already in the working tree (not when the work is done in a later chat), add one line to the prompt in the comment: `The changes may already be in the working tree: compare them with the Toteutus steps and finish whatever is missing.`
- Give the kickoff prompt even when the work continues in the same chat, so the work item carries it for a later chat.
- Put the `Työmäärä` line right above each prompt in the report, and recommend starting a new chat with that model and effort level: a new chat carries none of the context of writing the story. See [estimate.md](estimate.md).

## Work Item Comment

Always also have each kickoff prompt posted to the discussion of the work item it starts, so it can be copied from Azure DevOps later. Write the comment, with the work estimate, a Finnish heading and the same `text` block, to a scratchpad file, with `<id>` placeholders for IDs that do not exist yet. `devops` posts it with `wit_work_item_comment_write` (`action: add`, `format: Markdown`) in the call that creates the work item (step 8 of `SKILL.md`):

````markdown
**Työmäärä:** <koko>, noin <x–y> milj. tokenia. Aloita uusi chat mallilla <Sonnet|Opus|Haiku> ja effort-tasolla <low|medium|high> ennen komennon liittämistä, paikallisesti komennolla `claude --model <sonnet|opus|haiku> --effort <low|medium|high>`.

**Kopioi tämä komento uuteen chattiin, jotta saat parhaiten toteutettua halutun lopputuloksen:**

```text
<the kickoff prompt>
```
````

For an L story (*Plan And Implement Separately* in [estimate.md](estimate.md)) the comment starts with a planning block before the implementation block above: `**Suunnittelu:** aloita uusi chat mallilla Opus ja effort-tasolla high, ja siirry plan modeen (Shift+Tab) ennen komennon liittämistä.`, then a `text` block whose prompt reads the work item, makes the design choices, has the `devops` agent write them into the `Toteutusohje` and the `Avoimet kysymykset`, and ends without editing code. The implementation block follows with the heading `**Toteutus (uusi chat, kun suunnitelma on valmis):**`.

When the prompt or the estimate later changes, for example because the branch, the skills or the scope change, have `devops` add a new comment that starts with `Päivitetty aloituskomento` and keep the old one.
