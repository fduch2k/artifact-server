# 0152: An artifact can be archived

**Status:** Accepted
**Date:** December 24, 2026

Recorded as ART-118.

## Context

A list fills up with reports that were useful once. Deleting them breaks the
links people have shared, so nobody deletes them, and the list keeps growing.
Only a whole project could be archived.

## Decision

- **Archiving takes an artifact out of the default list and search.** It
  changes nothing else: links, versions, comments, tags, access, and new
  versions work as before. A public link stays public, and Review says so
  before archiving.
- **Archived artifacts stay findable.** The catalog counts those that match the
  question and offers them as the `archived` property. With it the list holds
  only archived artifacts. They are never mixed into ordinary results.
- **Whoever manages the artifact archives it** and brings it back. Readers who
  may not see an artifact learn nothing about it from the archive either.
- `GET /api/v1/artifacts` takes `archived=include` for callers that need
  everything, such as a project export.
- The change is recorded in the action history. Repeating it changes nothing.
- A new version does not bring an artifact back: a script that keeps publishing
  should not undo what a person decided.

## Alternatives considered

- **Archive by age.** Left for later. A rule has to be told what is still in
  use, and nothing records that yet.
- **A tag for archived artifacts.** Rejected: anyone replacing the tags would
  bring the artifact back without meaning to.
- **Close the public link when archiving.** Rejected: access is a separate
  decision with its own control, and a silent change would break shared links.
