# 0149: Links in an HTML preview open from Review

**Status:** Accepted
**Date:** December 24, 2026

Builds on [0146: Review runs on @plannotator/ui 0.67](0146-review-on-plannotator-ui-067.md).
Recorded as CMT-129.

## Context

A link to another site, another artifact, or another page of the same version
did nothing in Review. The sandbox allows scripts only, so the page cannot open
a tab or navigate, and Review dropped what the viewer reported. A browser test
reproduced it. Markdown previews already followed their links.

## Decision

Review acts on the viewer's link report for every document, not only for
Markdown.

- An address on another origin opens in a new tab with `noopener,noreferrer`.
- An address that names a file of the same version selects that file in Review,
  so a site with several pages can be read there. An address on the version's
  own origin that names no file does nothing.
- Only `http:`, `https:`, and `mailto:` addresses are followed.
- The sandbox keeps `allow-scripts` alone. Nothing gives the page a right to
  open a window: the tab is opened by Review, after the viewer's link guard
  confirms that a person is clicking that very link.

The page decides first. The viewer's bridge cancels a link before the page's own
handlers run, which broke menus and client-side routers and would now also open
a tab for them. The script that already returned fragment links to the page does
the same for the others: the page's handlers run, and only a click they did not
cancel is followed.

## Consequences

- During a real click a page can change the address its link points to, as it can
  in an ordinary tab. It still cannot open anything without a click.
- A link to a place inside another page opens that page at its start.
- A click with a modifier in Annotate mode pins the link for a comment, as
  before.

## Alternatives considered

- **`allow-popups` in the sandbox.** Rejected: page scripts could open windows,
  and a window opened from the sandbox inherits its restrictions, so most sites
  would not work in it.
