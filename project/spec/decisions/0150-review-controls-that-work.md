# 0150: Review offers only controls that do something

**Status:** Accepted
**Date:** December 24, 2026

Recorded as CMT-130, CMT-131, and DSP-119.

## Context

Three reports from Review share one cause: the interface offered less, or more,
than the reader could use. The number and label of a comment marker were white
on a near-white fill in the light theme. A card of a sent thread offered to show
its place on the page, where it has no marker. The send menu listed stale
agents, but only Settings could remove one.

## Decision

### Markers have one color in both themes

The viewer writes on markers and labels in white and takes their fill from two
theme tokens. Review gave it surface colors meant for dark text. Both tokens now
carry one violet, `--as-marker`, in both themes: a page keeps its own canvas
whatever the Review theme (CMT-123), so the fill must hold white text and stand
out on a white and on a dark page alike.

### A card points at the page only while there is a marker

Markers are drawn for open threads still in the reviewer's hands. Only those
cards can select one. Every other card with a file offers **Open file**.

### The send menu removes agents

Each agent in the menu, the remembered destination included, carries **Remove**
when the reader may forget it: their own, or any for an administrator. The
dialog, the request, and the refusals are the ones Settings uses (0142).

## Consequences

- A page that opts into the host theme and paints with `--accent` or
  `--focus-highlight` gets the violet instead of a surface color.
- An agent that is not a possible destination, such as a disconnected live one,
  is not in the menu and is removed in Settings.

## Alternatives considered

- **Draw a marker for a selected sent thread.** Rejected: the page would show a
  number the reviewer cannot act on, and Open leaves sent threads out on purpose.
