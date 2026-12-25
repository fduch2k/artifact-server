# 0155: MCP output schemas stay open to later fields

**Status:** Accepted
**Date:** December 25, 2026

Recorded as MCP-123.

## Context

A client reads each tool's output schema when it connects and checks every
result against that copy. Our schemas closed every object. When a release added
one field to the artifact record, sessions connected before the upgrade refused
every answer that carried it. The server had already done the work, so an agent
saw a failed publish or delete that had in fact succeeded.

## Decision

- **Clients are told that objects may carry more fields.** The advertised JSON
  Schema leaves out `additionalProperties: false`, at every depth.
- **The server stays strict.** It checks its own results against the closed
  schemas, so a field nobody declared is still an error in our tests.
- **Input schemas stay closed.** A misspelled argument should be refused.

A release may add a field. Removing or renaming one, changing its type, or
answering with a new enum value still breaks a connected client.

## Consequences

Sessions connected to a release before this one keep the closed schemas, so the
upgrade to it breaks them once more. Reconnecting fixes it.

## Alternatives considered

- **Announce the change with `tools/list_changed`.** Rejected: requests are
  stateless, and a restart drops any stream that could carry the notice.
- **Loosen the Zod schemas themselves.** Rejected: the server would stop
  noticing fields it did not mean to send.
