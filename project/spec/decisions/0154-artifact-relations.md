# 0154: Artifacts can be related to each other

**Status:** Accepted
**Date:** December 24, 2026

Recorded as ART-119. Not to be confused with linked artifacts
([0023](0023-linked-artifacts-are-captured-snapshots.md)), which are files on disk.

## Context

A new analysis after a fix is a new artifact: the earlier one was true when it
was written. The two then drift apart. Whoever opens the earlier one does not
learn that a later one exists.

## Decision

- **Two kinds.** An artifact *continues* an earlier one, or two are *related*
  and neither comes first. Read from the earlier artifact, the first kind says
  *continued by*.
- **One relation for two artifacts,** whichever of them it was made from.
  Saying something else replaces it; saying the same again changes nothing.
- **Whoever manages an artifact relates it** to any artifact they can see, in
  any project. The managers of either one can end the relation.
- **An unseen artifact leaves no trace.** The relation is left out for a reader
  who may not see the other end, and naming an unseen artifact answers as
  naming a missing one.
- **The action history does not mention relations,** because everyone who reads
  the artifact reads its history. The relation itself keeps who made it, who
  ended it, and when. Ended relations stay in the database.
- **Archiving and moving change nothing.** A deleted artifact leaves the list.

## Alternatives considered

- **Find links in the page.** Rejected: an HTML page may link to anything, and
  a link does not say which of the two is newer.
- **More kinds, such as "replaces" or "blocks".** Rejected: a replacement is a
  new version, and work items belong in a tracker.
- **Ask the other owner first.** Rejected: the relation changes nothing in the
  other artifact, and its managers can end it.
