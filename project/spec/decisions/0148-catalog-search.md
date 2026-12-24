# 0148: One catalog field finds artifacts by words and tags

**Status:** Accepted
**Date:** December 24, 2026

Extends [the product spec](../artifact-server-product-spec.html) for ART-009.
Recorded as ART-113 to ART-116.

## Context

On an installation with about a hundred artifacts people could not find a page
again. Search matched one phrase inside a name or one whole tag. The tag menu
knew only the tags of the pages already loaded and joined tags with OR, so
adding a tag made the list longer.

## Decision

`GET /api/v1/catalog` answers one catalog question, and Review and the MCP tool
`artifact_list` ask it.

- **Words.** Text is folded like tags and split at everything that is not a
  letter or a digit. Every word must start some word of the name or of a tag, in
  any order; `web_app` stands for `web` and `app`. Page contents are not
  searched. An artifact that carries a typed issue key exactly comes first.
- **Tags.** Every `allTag` must be on the artifact. The answer names tags that
  would narrow the result, with the number of artifacts each would leave. Tags
  used once and issue keys have to be typed.
- **A typed word that matches tags.** Those tags come first and are counted
  without that word, because choosing the tag replaces it. `replaces` says which
  words a tag takes the place of.
- **Properties.** `has=mine`, `has=public`, `has=commented`, and later `has=archived`
  ([0152](0152-artifact-archive.md)) are derived by
  the server. Nobody assigns them, and access never depends on a tag.
- **Order.** `updated` orders by the newest saved version and is the default;
  `newest` and `comments` stay available.

`GET /api/v1/artifacts` keeps its substring search and the OR of repeated `tag`
parameters for the clients that use them.

## In Review

- One field takes both words and tags. Chosen tags stay in it as chips; the
  choices sit under it, in one row until asked for more. A tag on a card
  narrows the list too, so the tag part of a card does not open it.
- Words, tags, properties, and the order live in the address: a narrowed list
  survives a reload and can be sent to somebody. The recipient sees only what
  they may see.
- Narrowing never changes the open artifact, version, or file. The list stays
  on screen until its answer arrives.
- A card shows its owner by name, "you" for the viewer, three tags with chosen
  and matching ones first, and the date of the newest version. An artifact
  without an owner shows none.
- The "No comments" filter left Review with the old menu. The artifact listing
  keeps `comments=without`.
- The rail starts wider, 280 or 340 pixels instead of 248 or 260, so that names
  and three tags fit. A width somebody chose stays.

## How it is answered

Storage returns a narrow record of each artifact the reader may see, and one
pure function matches, counts, orders, and pages them. SQLite, Postgres, and D1
therefore cannot disagree about words or counts, and restricted artifacts are
filtered out before anything is counted.

The cost grows with the size of a project. On 10,900 artifacts the function took
about 35 ms on a laptop, plus the read. An index in each database would have to
express the same word rules three times; it is worth adding when a project
reaches tens of thousands of artifacts.

## Alternatives considered

- **Typed tags such as `team:` and `service:`.** Rejected: people assign plain
  tags today, and the server already knows the owner and access.
- **A drop-down with suggestions.** Rejected: it covers the list it filters.
