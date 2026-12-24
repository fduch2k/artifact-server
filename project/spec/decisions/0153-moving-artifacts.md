# 0153: An artifact can move to another project

**Status:** Accepted
**Date:** December 24, 2026

Extends [0015](0015-project-scoped-artifacts.md), which gave every artifact a
project and no way to change it. Recorded as PRJ-102.

## Context

Everything published before a team made its own project is in the default one.
Publishing again would lose the links, the comments, and the history.

## Decision

- **An artifact moves with everything that is its own:** versions, comments,
  sharing, action history, retry records, and open viewing sessions. Its id and
  links do not change.
- **It moves whole or stays.** All records change in one transaction. A request
  may name up to 100 artifacts; each one moves on its own, and the answer says
  which stayed and why.
- **Whoever manages the artifact moves it,** into any active project. It may
  leave an archived project.
- **A link that names the old project opens the artifact.** Review asks for the
  artifact without a project and corrects the address. An API request that names
  the old project still answers not found (PRJ-101).
- **A move is refused while an agent holds its comments.** The agent's work is
  recorded in the project it was sent from. Finished work stays there.
- **A move is refused where Git history is on** in either project, or for the
  artifact itself: its repository belongs to a project.
- **Retry keys are unique within a project.** Where both projects have used the
  same key, the target project's record keeps it, and the moved record gets a
  key no request can send. A retry in the target project therefore still
  answers with its own result.
- An upload stays in the project it was made in. It is not part of the artifact.

The databases used to refuse any change of project. They now let a record
follow its artifact and nothing else.

## Alternatives considered

- **Copy and delete.** Rejected: it changes the id and breaks every link.
- **Let several projects show one artifact.** Rejected: a project would no
  longer say where an artifact is.
- **Move the agent's work too.** Rejected for now: one request may hold
  comments of several artifacts.
