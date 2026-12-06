# Work Estimate

Part of the `write-user-story` skill. Read it when estimating a story or a Task, when writing the `Tokenien säästö` part of a `Toteutusohje`, and when the user asks for small stories to work on.

Every User Story, and every Task that has its own `Toteutusohje`, gets a work estimate: a size class, the tokens its implementation chat is expected to use, and the model and effort level to run that chat with. The user reads it to pick small stories when their usage limit is running low, so it has to be readable from the work item alone.

## What A Chat Costs

The implementation chat runs from the kickoff prompt to an open pull request, `/create-pull-request` included. Every turn sends the whole context again, so the tokens grow with the number of turns times the size of the context. Estimate from what drives those two:

| Driver | Why it costs |
| --- | --- |
| Exploring the code | Every file the agent reads stays in the context for the rest of the chat. A `Lähtötilanne` that names the exact files keeps this small. |
| Areas touched | Each area adds its checks from `/create-pull-request`: .NET build and tests, the migration check, lint and build. Their output lands in the context. |
| Browser checks | The largest single cost of a UI story. Every Playwright snapshot or screenshot adds thousands of tokens, and the checklist repeats them for desktop and mobile, both themes and reduced motion. A signed-in view runs as the Playwright test users with their saved sessions, and a lapsed Microsoft or Google session renews itself, so it waits for the user only when the automatic sign-in stops or the view needs `CvAdmin`. The checks run in a background browser subagent, so the snapshots stay in its context and only its short report reaches the chat; each re-check after review fixes starts a new subagent. |
| Open decisions | Every `Avoimet kysymykset` item, and every choice the `Toteutus` leaves to the agent, costs a round trip with the full context. |
| Iteration risk | Animation tuning, unfamiliar libraries, migrations and flaky tests tend to need several rounds. |
| Fixed overhead | `CLAUDE.md`, the named skills and `/create-pull-request` (work item, review subagent, browser subagent for UI checks, `code-review` pass, commits, pull request) cost about the same in every chat. |

## Size Classes

| Size | `Effort` | Typical work | Tokens | Model | Effort level |
| --- | --- | --- | --- | --- | --- |
| XS | 1 | Text in a skill, doc, setting or pipeline variable. 1–2 files, no build, no browser. | under 2 M | Sonnet; Haiku only when the change is purely mechanical, see *Model* below | `low` (none for Haiku) |
| S | 2 | A small change in one area. 1–3 files, that area's checks, at most one view in the browser. | 2–5 M | Sonnet | `medium` |
| M | 3 | A feature in one area, or a small change across two. 4–8 files, new tests, or the full browser checklist for one or two views. | 5–12 M | Sonnet; Opus when the `Toteutus` leaves design choices to the agent | `medium` |
| L | 5 | Backend and frontend together, a migration, several views, or a signed-in view. | 12–30 M, plan and implementation together | Plan with Opus, implement with Sonnet, see *Plan And Implement Separately* | `high` for the plan, `medium` for the implementation |
| XL | 8 | More than L. | over 30 M | Split it, see *Split Large Stories*; each Task is sized by this table | Set per Task |

- **Tokens** are the total the chat processes, including the context read again from the cache on every turn, which is most of it. They are starting values: the order of the classes matters more than the exact numbers. When the user reports what a chat actually used and the class was wrong, adjust this table, as `CLAUDE.md` says for corrections.
- **Pick the larger class** when the work falls between two. When the limit is close, an underestimate hurts more than an overestimate.
- **Model:** Sonnet uses less of the usage limit than Opus and is enough when the `Toteutusohje` already makes the decisions. Recommend Opus only when the agent has to design something or debug something unfamiliar. For an L the design happens in the planning chat, so its `Työmäärä` line names the implementation model (Sonnet), see *Plan And Implement Separately*. The user picks the model in the new chat before pasting the kickoff prompt, so the recommendation goes where they see it then (see *Where It Goes*). It covers the implementation. The frontmatter of `/write-user-story` and `/create-pull-request` sets `model: sonnet`, but only for the turn the skill is invoked in: after the user's next message, such as the code review decision, the chat's own model and effort level resume. The code review subagent of `/create-pull-request` gets its own model and effort level from the size (see its `references/code-review.md`).
- **Haiku:** the cheapest model, and the `Työmäärä` line may name it (`malli Haiku`), but only for an XS story or Task whose `Toteutusohje` already gives every edit word for word, such as a renamed term or a copied value, with no design choice and no debugging. Anything else is Sonnet at least. Whether Haiku supports an effort level has not been verified, so a Haiku `Työmäärä` line leaves out `effort-taso` (the `usage-band` reader treats it as optional) and its command has no `--effort`. Haiku is mainly for mechanical subagents, see *Mechanical Subagents* in `references/checks.md` of `create-pull-request`.
- **Effort level:** how long the model thinks on every turn, set with `/effort`. It is not the `Effort` field, which holds the size class, so the description writes it out as `effort-taso <level>`. A higher level uses more of the limit on every turn, so recommend the lowest one that does the work: `low` for mechanical text changes, `medium` (the default of the current Sonnet and Opus) when the `Toteutusohje` makes the decisions, and `high` when the agent designs or debugs across areas. Never recommend `xhigh` or `max`: they cost the most, and work that would need them is an XL to split.
- **Set them for the new chat only**, so the user's saved defaults stay put: locally `claude --model <sonnet|opus> --effort <level>` (for Haiku `claude --model haiku`, with no `--effort`), and in a running chat `s` in the `/model` picker or the `/effort` slider. A level typed as `/effort <level>`, or picked with `Enter`, becomes the default for later chats as well.

## Plan And Implement Separately

Applies to L stories and to an XL story's Tasks that are themselves L. Design choices are where a strong model pays off, and the implementation of a settled plan is not, so split the chat in two:

1. **Plan:** a new chat on Opus with effort level `high`, in plan mode (`EnterPlanMode`). It reads the code, decides and has `devops` (*Delegation* in `CLAUDE.md`) write the plan into the work item's `Toteutusohje` (and its `Avoimet kysymykset`), then ends without editing code.
2. **Implement:** a new chat on Sonnet with effort level `medium`, started from the kickoff prompt, which reads the settled `Toteutusohje` and ships with `/create-pull-request`.

- Two chats start from a small context each, so the split also costs less than one long Opus chat.
- Skip the split when the `Toteutusohje` already makes every decision: the story is then an M, not an L.
- The `Työmäärä` line of an L names the implementation chat (`malli Sonnet, effort-taso medium`), because that is the chat the `usage-band` bar reads at the start. The sentence after it says that the plan comes first, on Opus with effort level `high`, in plan mode.
- The kickoff prompt comment gets a second block for the planning chat, see [kickoff-prompt.md](kickoff-prompt.md).

## Split Large Stories

Several short chats cost less than one long one, because each starts from a small context.

- **XL:** always split into child Tasks, each with its own `Toteutusohje`, estimate and chat. See [child-tasks.md](child-tasks.md).
- **L:** suggest a split in the draft when the work has a natural seam, such as the backend API first and the UI in a second Task.

The story's estimate then covers all its Tasks, and each Task with its own `Toteutusohje` gets its own estimate.

## Where It Goes

1. **Description:** a `Työmäärä` line after `Muutokset:` and `Lisäksi`, before the `Toteutusohje` rule. After the class, tokens, model and effort level, one sentence names what drives the size, so the user can judge it:

   ```html
   <div><br></div>
   <div><b>Työmäärä:</b> S, noin 2–5 milj. tokenia, malli Sonnet, effort-taso medium. Kaksi komponenttia frontendissä ja yksi näkymä selaimessa.</div>
   ```

   The `usage-band` plugin (`.claude/skills/usage-band/`) reads this line when a chat starts and shows it above the prompt, so keep the wording `malli <Sonnet|Opus|Haiku>, effort-taso <level>` exactly.

2. **`Microsoft.VSTS.Scheduling.Effort`** on a User Story and on a Task: the class number from the table. It makes the size queryable and can be shown on the board cards. The field was added to the Task type in the `CustomWorkflow` process, so one `Effort` column sorts stories and Tasks together. The description's `Työmäärä` line stays the full estimate.
3. **Draft preview and report:** the `Työmäärä` line, see *Draft Preview* in `SKILL.md`.
4. **Kickoff prompt comment:** the same line above the prompt, with the model and effort level to start the chat with. See [kickoff-prompt.md](kickoff-prompt.md).

When an update changes the scope of a story or Task, update its `Työmäärä` line and `Effort` in the same update.

When `create-pull-request` calls this skill, the work is already done: set the class from the actual diff and the checks that ran, and leave out the `Tokenien säästö` part.

## Tokenien Säästö

The `Toteutusohje` gets a `Tokenien säästö` part (see [implementation-prompt.md](implementation-prompt.md)): instructions specific to this story that let the agent finish in fewer turns and with a smaller context. Write only what holds for this story, usually one to four bullets:

- **What to read.** Which `Lähtötilanne` files are enough to start from, and which areas need no reading because they do not change ("Backendiä ei tarvitse avata: rajapinta ei muutu."). For a large file, name the component or function; for a large skill, the section.
- **Which checks.** The check areas that apply and the ones that do not, as `CLAUDE.md` already scopes them by area ("Backend ei muutu, joten aja vain frontend-tarkistukset.").
- **What to check in the browser.** The exact views, states and interactions, and whether a signed-in view is needed. A signed-in view is checked on the test users' CVs (`/playwright-microsoft` and `/playwright-google`); name any view that needs `CvAdmin`, because only it needs the user's own sign-in. Ask for all UI changes to be done before the browser check, so the views are gone through once.
- **UI tuning.** Work that tunes how something looks (light, shadows, spacing, wrapping) has been the slowest kind in past work, often over ten sessions or two hours. Split it into smaller stories or Tasks, one look-and-feel aspect each, or try the change in the browser first (on a throwaway branch with the Vite server) and write the `Toteutusohje` from what worked.
- **What is already known.** A fact that the agent would otherwise spend turns finding out, such as a command that is blocked in a cloud session, or a file that looks relevant but is not.

Never drop or weaken a check that `Valmis, kun` or `CLAUDE.md` requires. The browser checklist still covers both viewports, both themes, reduced motion and the console for every view it names; the saving comes from not exploring and from not browsing views that did not change.

The writing chat saves tokens for the next chat too:

- Ask the user the questions you can while writing the story, and leave in `Avoimet kysymykset` only what the user wants to decide later.
- Recommend starting the work in a new chat with the recommended model and effort level, since a new chat carries none of the context of writing the story.

## Finding Small Stories And Tasks

When the user asks for small stories or Tasks to work on, for example because their usage limit is running low, a `devops` subagent (*Delegation* in `CLAUDE.md`, with its `general-purpose` fallback) makes the listing, and the main session handles everything after it.

**The subagent's part** (paste it into the prompt): run this query with `wit_query` (`action: wiql`), read the titles, tags and descriptions of the results with `wit_work_item` (`action: get_batch`) and return the list. Save the descriptions of the items without `Effort` to a scratchpad file. It changes nothing.

```sql
SELECT [System.Id] FROM WorkItems
WHERE [System.TeamProject] = 'MyCV'
  AND [System.WorkItemType] IN ('User Story', 'Task')
  AND [System.State] = 'Ready for Development'
  AND [Microsoft.VSTS.Scheduling.Effort] <= 2
ORDER BY [Microsoft.VSTS.Scheduling.Effort]
```

- Raise the limit to `3` when the user also wants medium ones.
- Tasks have `Effort` too, so the query lists stories and Tasks together. A Task with its own `Työmäärä` line but no `Effort` is not in the result, because an empty `Effort` never matches `<= 2`: find those with the same query without the `Effort` condition and read their size from the `Työmäärä` line.
- Stories written before this estimate have no `Effort`: list them separately.
- The list gives each story or Task with its ID, title, size, model and effort level, smallest first.

**The main session's part:** show the list and point to the kickoff prompt in each discussion. Offer to estimate the stories without `Effort`; estimate them yourself from the saved descriptions, and with the user's approval have `devops` add the `Työmäärä` line, `Effort` and a `Tokenien säästö` part, in one update per item and one call for all of them.
