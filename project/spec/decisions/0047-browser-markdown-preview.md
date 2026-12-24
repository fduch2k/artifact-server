# 0047: Review renders Markdown in the browser

**Status:** Accepted
**Date:** December 13, 2026

Lifts "Markdown rendering" and "syntax-highlighting interface" from the
SCP-002 exclusion in the
[product spec](../artifact-server-product-spec.html#scope) and adds the
[Markdown section](../artifact-server-product-spec.html#markdown-preview).
Recorded as MDV-001 through MDV-004. Proposed in
plannotator/artifact-server#78 and implemented in plannotator/artifact-server#79,
where it is decision 0036. This fork ports it to `@plannotator/ui` 0.67.

## What the port changes

- **Links.** Upstream, on 0.31, relays link clicks with a script in the
  document. In 0.67 the viewer's bridge cancels a click before that script sees
  it, so links did nothing. The port uses the viewer's own link report.
- **Annotate mode.** A plain click on a link follows it, as decision 4 of
  [0046](0046-review-on-plannotator-ui-067.md) accepts for HTML. A fragment link
  scrolls and leaves the document's hash unchanged.
- **Stalled pages.** The notice of [0044](0044-review-entry-loading.md) stays on
  authored HTML. A generated document has no page code that could keep it from
  loading, so it never shows the notice.

## Decision

A file declared as `text/markdown` opens in Review with two views of one
immutable file: a formatted Preview and the exact original Source. Preview
supports GitHub-flavored Markdown, images bundled in the same version,
highlighted code fences, and Mermaid diagrams. Review comments anchor to the
rendered document as they do on an HTML page.

Rendering happens only in the browser, only when someone opens the file.
Publishing, storage, version bytes, the API, and the database do not change,
and the server still converts nothing. Standalone source files are still sent
as plain text without highlighting, and SCP-002 keeps every other exclusion.

## Why the exclusion was lifted

The exclusion existed to keep a processing service, a document converter, and
a new trust boundary out of the first release. Browser rendering needs none of
them:

- Agents publish Markdown more than any other document type, and Review showed
  it as "Preview not supported". Reviewers had to download it or ask for HTML.
- The renderer is a client-side view of bytes Review already fetches. No job,
  cache, or stored derivative exists, so there is nothing to migrate, back up,
  or keep consistent across replicas.
- The rendered document reuses the existing review frame and comment anchors
  (CMT-014), so comments, focus mode, and downloads work unchanged.

## Security model

- The generated document runs in the same opaque-origin, `allow-scripts`
  review frame as an HTML artifact. It holds no credential and cannot reach the
  application origin.
- Authored HTML is escaped, not parsed. The finished document is sanitized with
  DOMPurify. Links resolve only to `http`, `https`, `mailto`, in-document
  fragments, or files in the same version; images resolve only to files in the
  same version. Anything else renders as inert text.
- The sandbox cannot open tabs. `@plannotator/ui` 0.67 cancels every followed
  link itself and reports a person's click to the review frame over a private
  port that page script cannot reach. The review frame passes the address on
  only for generated Markdown documents; both it and Review validate the
  address again. Review opens web links with `noopener,noreferrer` and selects
  same-version files in place. The viewer cuts an address at 2,048 characters,
  so a longer link stays inert instead of opening the wrong page.
- The document's only script is Review's own `#top` handler
  ([0046](0046-review-on-plannotator-ui-067.md)).
- Mermaid runs in its own opaque frame whose CSP allows only the renderer's own
  modules and denies images, fonts, connections, frames, and workers. Init
  directives, front matter, `click`, and custom styles fall back to source.
  Each result must sanitize to one inert SVG.
- The renderer modules are the only web assets served with
  `Access-Control-Allow-Origin: *`, because an opaque frame loads ES modules
  with CORS. They are public, content-hashed, credential-free bundles.

## Loading budget

Measured upstream, on `@plannotator/ui` 0.31 and not repeated in this fork, on the production build (Chromium, loopback server, same machine)
against `main` and the original proposal:

| Measure | `main` | Proposal | Decision |
| --- | --- | --- | --- |
| Review initial JS, any non-Markdown artifact (gzip) | 239.1 KB | 240.9 KB | 240.7 KB |
| Markdown views and renderer, on first Markdown file (gzip) | n/a | 27.0 KB | 2.0 + 28.5 KB |
| Shiki core, engine, and two themes, only with a supported fence (gzip) | n/a | 60.5 KB | 60.5 KB |
| Mermaid for a flowchart document, only with a Mermaid fence | n/a | 3.91 MB (1.05 MB gzip) per diagram frame | 1.26 MB (311 KB gzip) once per document |

The budget this decision sets:

- Non-Markdown previews load no Markdown, highlighter, or diagram code. Review's
  initial JavaScript may grow by about 2 KB gzip for the Preview/Source state,
  link relay, and lazy loader, and no more.
- Markdown loads its views and renderer as one lazy step. Shiki loads only when
  a fence names a supported language, with the JavaScript regex engine (no
  WebAssembly), two themes, and one grammar chunk per language used.
- Mermaid loads only when the document contains a Mermaid fence, as split ES
  modules, so a document pays only for the diagram types it uses. All diagrams
  of one document share one frame and one 20-second budget.
- Theme and view switches never re-render. Code and diagrams carry both themes
  and switch with CSS; Preview and Source stay mounted and switch visibility.

Responsiveness measured on a 1 MB generated document with 380 code fences:

| Measure | Proposal | Decision |
| --- | --- | --- |
| Open to document visible | 1.7–1.9 s | 1.1–1.2 s |
| Longest main-thread task while opening | 710–830 ms | about 300 ms (sanitizing) |
| Preview to Source, to next frame | 85 ms | 8–25 ms |
| Theme switch | full re-render, 780 ms + 300 ms tasks | CSS only, no long task |
| 12 Mermaid diagrams visible | 1.7 s | 0.5 s |

Marked's async mode and its token walker are quadratic on large documents
(seconds at 1 MB), so the renderer lexes synchronously and collects code fences
itself. The Source view lays out 200-line blocks with `content-visibility`, so
a 1 MiB file opens without a layout pause. These are laptop baselines, not CI
gates; MDV-004-F checks only for gross regressions.

## Limits

Preview covers files up to 1 MiB, 12 diagrams of up to 20,000 characters and
200 edges each, an 8-second limit per diagram, and 128 highlighted blocks or
200,000 highlighted characters per document. Content beyond a limit stays
readable as Source or literal code.
