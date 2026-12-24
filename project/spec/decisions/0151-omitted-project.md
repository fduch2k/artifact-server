# 0151: A request without a project uses the default one

**Status:** Accepted
**Date:** December 24, 2026

Changes the omission rule of [0015](0015-project-scoped-artifacts.md) and phase 8.
Recorded as PRJ-101.

## Context

With one active project a request could leave the project out. A second project
turned every such request into an error, including ones about an artifact whose
id already says which project it is in. Agents and scripts that had worked for
weeks stopped when somebody added a project.

## Decision

- **New artifacts and lists** without a project use the default project. The
  answer carries the project id, so a caller sees where the artifact went.
- **Work on an existing artifact** without a project uses the artifact's own
  project. This covers reads, versions, comments, tags, access, comparison,
  and publishing a new version.
- **A named project is kept.** An artifact in another project is not found
  there, as before.
- An artifact the principal may not see is looked up in the default project, so
  it answers exactly as a missing one.
- An upload made without a project waits in the default project, and its commit
  link names none. A new version still goes to its artifact's project.
- **The default project cannot be archived.** Where it was archived before this
  decision, the only active project is used, and several ask for a choice.
- Project lists mark the default project with `isDefault`.

Agent dispatches are named by dispatch and thread ids. Their requests keep the
earlier rule: the only active project, or a request to choose.

## Alternatives considered

- **Let a list without a project span every project.** Rejected: cursors,
  counts, and tag filters are defined for one project.
- **A default project per person or key.** Rejected for now: two callers would
  get different answers to one request, and nobody has asked for it.
