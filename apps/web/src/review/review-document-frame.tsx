import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLinkIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";

import { api } from "@/api/client";
import {formatBytes} from "@/lib/presentation";
import {
  frameMessageSchema,
  reviewProtocolVersion,
  type HostMessage,
  type ReviewAnchor,
  type ReviewAnnotation,
} from "@/review-frame/protocol";

/*
 * The pieces every Review document surface shares: the isolated review frame
 * bridge and the loading and terminal states. HTML previews use them from the
 * main bundle; the Markdown preview uses them from its own lazy chunk.
 */

/**
 * How long Review waits for the artifact document's `load` before saying it
 * has not finished. Long enough for a slow but working multi-megabyte page on
 * a modest connection; short enough that a person is not left guessing.
 */
const stalledEntryTimeoutMs = 15_000;

export interface PreviewDocument {
  /** Content base injected into authored HTML; null for generated documents. */
  readonly baseHref: string | null;
  readonly entryPath: string;
  readonly html: string;
}

export interface PreviewEntry {
  readonly mediaType: string;
  readonly path: string;
  readonly size: number;
}

export interface PreviewActions {
  readonly downloadUrl: string | null;
  readonly entryPath: string;
  readonly onViewFiles: () => void;
  readonly onOpenRawArtifact: () => void;
  readonly opening: boolean;
}

/** What every annotated document surface shares with the Review shell. */
export interface ReviewFrameBindings {
  readonly annotateModeActive: boolean;
  readonly annotations: readonly ReviewAnnotation[];
  readonly isLight: boolean;
  readonly onAnnotateModeChange: (active: boolean) => void;
  readonly onSelectAnnotation: (threadId: string | null) => void;
  readonly onSubmitAnnotation: (
    body: string,
    anchor: ReviewAnchor | null,
    path: string,
  ) => Promise<boolean>;
  /** Counts requests to show the selected thread, so asking again scrolls again. */
  readonly selectionRequest: number;
  readonly onUnanchoredChange: (threadIds: readonly string[]) => void;
  readonly readOnly: boolean;
  readonly selectedThreadId: string | null;
}

/** Mint a lease for exactly this version and return its content base. */
export async function versionLeaseBase(
  projectId: string,
  artifactId: string,
  versionId: string,
): Promise<string> {
  const lease = await api.previewLease(projectId, artifactId, versionId);
  if (lease.versionId !== versionId) {
    throw new Error("The preview lease resolved a different version.");
  }
  return lease.baseUrl;
}

/**
 * The isolated review frame for one prepared document: it relays annotation
 * state in both directions. The frame may mount before its document is ready
 * (`previewDocument` null), so it loads in parallel with rendering and stays
 * hidden until initialised. `suspended` keeps the frame mounted and painted
 * (so returning to it is instant) while annotation is paused, as it is when
 * Markdown Source is showing. `stalledActions` belongs to authored pages, whose
 * own code can keep them from ever loading: it turns on the notice for that.
 */
export function ReviewDocumentFrame({
  bindings,
  linkRelay = false,
  onOpenLink,
  previewDocument,
  stalledActions,
  suspended = false,
  title,
}: {
  readonly bindings: ReviewFrameBindings;
  readonly linkRelay?: boolean;
  readonly onOpenLink?: (href: string) => void;
  readonly previewDocument: PreviewDocument | null;
  readonly stalledActions?: PreviewActions;
  readonly suspended?: boolean;
  readonly title: string;
}) {
  const {
    annotateModeActive,
    annotations,
    isLight,
    onAnnotateModeChange,
    onSelectAnnotation,
    onSubmitAnnotation,
    selectionRequest,
    onUnanchoredChange,
    readOnly,
    selectedThreadId,
  } = bindings;
  const [frameReady, setFrameReady] = useState(false);
  const [initialised, setInitialised] = useState(false);
  const [entryLoaded, setEntryLoaded] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [stallDismissed, setStallDismissed] = useState(false);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const initialisedRef = useRef(false);
  const active = annotateModeActive && !suspended;
  const entryPath = previewDocument?.entryPath ?? null;

  const postToFrame = useCallback((message: HostMessage): void => {
    const frame = frameRef.current?.contentWindow;
    if (frame === null || frame === undefined) return;
    frame.postMessage(message, window.location.origin);
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== frameRef.current?.contentWindow) return;
      if (event.origin !== window.location.origin) return;
      const parsed = frameMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "as-review-ready") {
        setFrameReady(true);
        return;
      }
      if (message.type === "as-review-entry-loaded") {
        setEntryLoaded(true);
        return;
      }
      if (message.type === "as-review-select") {
        if (message.threadId === null || annotations.some((item) =>
          item.threadId === message.threadId && item.anchor !== null
        )) onSelectAnnotation(message.threadId);
        return;
      }
      if (message.type === "as-review-unanchored") {
        onUnanchoredChange(message.threadIds);
        return;
      }
      if (message.type === "as-review-open-link") {
        if (linkRelay && !suspended) onOpenLink?.(message.href);
        return;
      }
      if (readOnly || suspended || entryPath === null || !initialisedRef.current) return;
      if (message.type === "as-review-annotate-mode-request") {
        onAnnotateModeChange(message.active);
        return;
      }
      void (async () => {
        const saved = await onSubmitAnnotation(message.body, message.anchor, entryPath);
        if (!saved) {
          postToFrame({
            annotations: [...annotations],
            type: "as-review-annotations",
            v: reviewProtocolVersion,
          });
        }
      })();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [
    annotations,
    entryPath,
    linkRelay,
    onAnnotateModeChange,
    onOpenLink,
    onSelectAnnotation,
    onSubmitAnnotation,
    onUnanchoredChange,
    postToFrame,
    readOnly,
    suspended,
  ]);

  useEffect(() => {
    if (!frameReady || previewDocument === null || initialisedRef.current) return;
    initialisedRef.current = true;
    postToFrame({
      annotateModeActive: active,
      annotations: [...annotations],
      baseHref: previewDocument.baseHref,
      entryPath: previewDocument.entryPath,
      html: previewDocument.html,
      isLight,
      linkRelay,
      readOnly,
      themeTokens: reviewThemeTokens(),
      type: "as-review-init",
      v: reviewProtocolVersion,
    });
    if (selectedThreadId !== null) {
      postToFrame({threadId: selectedThreadId, type: "as-review-focus", v: reviewProtocolVersion});
    }
    setInitialised(true);
  }, [active, annotations, frameReady, isLight, linkRelay, postToFrame, previewDocument, readOnly, selectedThreadId]);

  // The clock starts when the frame receives the document, so time spent
  // reading the entry file or waiting for the frame is not charged to it.
  useEffect(() => {
    if (!initialised || entryLoaded) return undefined;
    const timer = window.setTimeout(() => setStalled(true), stalledEntryTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [entryLoaded, initialised]);

  useEffect(() => {
    if (!initialisedRef.current) return;
    postToFrame({
      active,
      type: "as-review-annotate-mode",
      v: reviewProtocolVersion,
    });
  }, [active, postToFrame]);

  useEffect(() => {
    if (!initialisedRef.current) return undefined;
    const frame = window.requestAnimationFrame(() => {
      postToFrame({
        isLight,
        themeTokens: reviewThemeTokens(),
        type: "as-review-theme",
        v: reviewProtocolVersion,
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isLight, postToFrame]);

  useEffect(() => {
    if (!initialisedRef.current) return;
    postToFrame({
      annotations: [...annotations],
      type: "as-review-annotations",
      v: reviewProtocolVersion,
    });
  }, [annotations, postToFrame]);

  useEffect(() => {
    if (!initialisedRef.current) return;
    postToFrame({
      threadId: selectedThreadId,
      type: "as-review-focus",
      v: reviewProtocolVersion,
    });
  }, [postToFrame, selectedThreadId, selectionRequest]);

  return (
    <>
      <iframe
        className="as-artifact-frame"
        data-pending={previewDocument === null}
        ref={frameRef}
        src="/review-frame"
        title={title}
      />
      {stalledActions !== undefined && previewDocument !== null
        && stalled && !entryLoaded && !stallDismissed ? (
        <StalledEntryNotice
          actions={stalledActions}
          onKeepWaiting={() => setStallDismissed(true)}
          path={previewDocument.entryPath}
        />
      ) : null}
    </>
  );
}

/**
 * Review cannot tell a slow page from one that will never finish, so after a
 * bounded wait it says what it knows and offers the published page itself.
 * The artifact stays visible underneath: a page that is merely slow keeps
 * loading, and the notice disappears if it finishes.
 */
function StalledEntryNotice({
  actions,
  onKeepWaiting,
  path,
}: {
  readonly actions: PreviewActions;
  readonly onKeepWaiting: () => void;
  readonly path: string;
}) {
  return (
    <div className="as-preview-stalled" role="alert">
      <div className="as-preview-stalled__text">
        <strong>This page has not finished loading</strong>
        <p>
          <code>{path}</code> is still loading after {stalledEntryTimeoutMs / 1_000} seconds.
          Review runs pages in a sandbox without workers, and their storage
          lasts only one load, so a page that needs more may never finish here.
        </p>
      </div>
      <div className="as-preview-stalled__actions">
        <button className="as-button" onClick={onKeepWaiting} type="button">
          Keep waiting
        </button>
        <button
          className="as-button as-button--primary"
          disabled={actions.opening}
          onClick={actions.onOpenRawArtifact}
          type="button"
        >
          <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
          {actions.opening ? "Opening…" : "Open raw artifact"}
        </button>
      </div>
    </div>
  );
}

function reviewThemeTokens() {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string): string => style.getPropertyValue(name).trim();
  return {
    "--accent": value("--as-surface-raised"),
    "--accent-foreground": value("--as-text"),
    // The viewer paints its Comment control in this token, which falls back to
    // --accent. Here --accent is a raised surface, the same color as the
    // selection toolbar, so the Comment icon would vanish against it.
    "--annotation-comment": value("--as-iris"),
    "--background": value("--as-surface"),
    "--border": value("--as-border"),
    "--card": value("--as-surface"),
    "--card-foreground": value("--as-text"),
    "--code-bg": value("--as-canvas"),
    "--destructive": value("--as-love"),
    "--destructive-foreground": value("--as-canvas"),
    "--focus-highlight": value("--as-iris-soft"),
    "--font-mono": '"Atkinson Hyperlegible Mono", ui-monospace, monospace',
    "--font-sans": '"Atkinson Hyperlegible Next", ui-sans-serif, sans-serif',
    "--foreground": value("--as-text"),
    "--input": value("--as-border"),
    "--muted": value("--as-surface-raised"),
    "--muted-foreground": value("--as-subtle"),
    "--popover": value("--as-surface-raised"),
    "--popover-foreground": value("--as-text"),
    "--primary": value("--as-action"),
    "--primary-foreground": value("--as-on-action"),
    "--radius": "0.75rem",
    "--ring": value("--as-iris"),
    "--secondary": value("--as-foam"),
    "--secondary-foreground": value("--as-canvas"),
    "--success": value("--as-pine"),
    "--success-foreground": value("--as-canvas"),
    "--warning": value("--as-gold"),
    "--warning-foreground": value("--as-canvas"),
  };
}

export function TerminalPreviewState({
  actions,
  description,
  mediaType,
  onRetry,
  path,
  size,
  title,
}: {
  readonly actions: PreviewActions;
  readonly description: string;
  readonly mediaType: string;
  readonly onRetry?: (() => void) | undefined;
  readonly path: string;
  readonly size: number | null;
  readonly title: string;
}) {
  return (
    <div className="as-preview-state as-preview-state--terminal" data-tone="error" role="alert">
      <h3>{title}</h3>
      <p>{description}</p>
      <dl className="as-preview-state__details">
        <div><dt>Path</dt><dd><code>{path}</code></dd></div>
        {size === null ? null : <div><dt>Type</dt><dd><code>{mediaType}</code></dd></div>}
        {size === null ? null : (
          <div><dt>Size</dt><dd>{formatBytes(size)}</dd></div>
        )}
      </dl>
      <div className="as-preview-state__actions">
        {onRetry === undefined ? null : (
          <button className="as-button as-button--primary" onClick={onRetry} type="button">Retry preview</button>
        )}
        {actions.downloadUrl === null ? (
          <button className="as-button as-button--primary" onClick={actions.onViewFiles} type="button">View files</button>
        ) : (
          <a
            className={onRetry === undefined ? "as-button as-button--primary" : "as-button as-button--secondary"}
            download
            href={actions.downloadUrl}
          >
            Download file
          </a>
        )}
        <button
          aria-description={`Opens the entry file ${actions.entryPath} in a new tab without Review controls`}
          className="as-button"
          disabled={actions.opening}
          onClick={actions.onOpenRawArtifact}
          title="Open the entry file in a new tab"
          type="button"
        >
          <HugeiconsIcon aria-hidden="true" icon={ExternalLinkIcon} strokeWidth={1.8} />
          {actions.opening ? "Opening…" : "Open raw artifact"}
          {actions.entryPath === path ? null : <span>({actions.entryPath})</span>}
        </button>
      </div>
    </div>
  );
}

export function PreviewState({
  description,
  title,
}: {
  readonly description: string;
  readonly title: string;
}) {
  return (
    <div className="as-preview-state" role="status">
      <span aria-hidden="true" className="as-preview-state__mark" />
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  );
}
