# Ideas Page

Part of the `write-user-story` skill. Read it before reading or writing the ideas page.

Ideas that are not ready to become User Stories, and drafts from cloud sessions that cannot reach Azure DevOps, go to the `ideas` collection of the private `MyCV-ideat` artifact with the `ArtifactData` tool. Find its URL with the `Artifact` tool (`action: list`); never write it into a tracked file, because the repository is mirrored publicly.

## Fields

| Field | Meaning |
| --- | --- |
| `title`, `summary` | The idea itself |
| `status` | `uusi` or `luonnos`; an idea is deleted once its story exists |
| `tags`, `parent`, `tasks` | Story tags, parent Feature and child Tasks |
| `descriptionHtml` | The story description, as in [description.md](description.md) |
| `handoffUrl` | The patch page of a cloud session, when there is one |
| `workItemId`, `source`, `createdAt`, `updatedAt` | Bookkeeping |

## Who Uses It

`/write-user-story` builds stories from these ideas and deletes them once the story exists (*Ideas Page* in [../SKILL.md](../SKILL.md)). `/check-ideas-artifact` goes through the whole collection and runs `/write-user-story` for every idea that still needs a story.
