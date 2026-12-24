import {
  HtmlViewer,
  type Annotation,
  type ViewerHandle,
} from "@plannotator/ui/components/html-viewer";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { withBaseHref } from "./base-href.ts";
import {
  hostMessageSchema,
  isOpenableUrl,
  reviewAnchorFrom,
  reviewProtocolVersion,
  type FrameMessage,
  type ReviewAnnotation,
  type ReviewInit,
  type ReviewTheme,
} from "./protocol.ts";

interface ReviewSession {
  readonly annotateModeActive: boolean;
  readonly annotations: Annotation[];
  readonly baseHref: string | null;
  readonly entryPath: string;
  readonly html: string;
  readonly readOnly: boolean;
  readonly supportsAnnotateMode: boolean;
}

/** `@plannotator/ui` cuts a reported link address at this many characters. */
const viewerLinkLimit = 2_048;

/** Project one host thread into the record the viewer paints and numbers. */
function toAnnotation(review: ReviewAnnotation): Annotation {
  const annotation: Annotation = {
    blockId: "",
    createdA: 0,
    endOffset: 0,
    id: review.threadId,
    originalText: review.anchor?.originalText ?? "",
    startOffset: 0,
    text: review.body,
    // The viewer keeps a number for a general comment and never places it.
    type: review.anchor === null ? "GLOBAL_COMMENT" : "COMMENT",
  };
  const anchor = review.anchor;
  if (anchor === null) return annotation;
  if (anchor.htmlAnchor !== null) annotation.htmlAnchor = anchor.htmlAnchor;
  if (anchor.htmlAdditionalTargets !== undefined) {
    annotation.htmlAdditionalTargets = anchor.htmlAdditionalTargets;
  }
  return annotation;
}

/** The full address of a link, as the page's own base would resolve it. */
function resolvedLink(written: string, baseHref: string | null): string | null {
  try {
    return baseHref === null ? new URL(written).href : new URL(written, baseHref).href;
  } catch {
    return null;
  }
}

function sessionFrom(init: ReviewInit): ReviewSession {
  return {
    annotateModeActive: init.annotateModeActive ?? true,
    annotations: init.annotations.map(toAnnotation),
    baseHref: init.baseHref,
    entryPath: init.entryPath,
    html: withBaseHref(init.html, init.baseHref),
    readOnly: init.readOnly,
    supportsAnnotateMode: init.annotateModeActive !== undefined,
  };
}

/** Adopt the host's palette so the viewer chrome and the sandbox agree. */
function applyTheme(theme: ReviewInit | ReviewTheme): void {
  const root = document.documentElement;
  for (const [token, value] of Object.entries(theme.themeTokens)) {
    root.style.setProperty(token, value);
  }
  root.classList.toggle("light", theme.isLight);
}

/**
 * The review frame: a same-origin document whose only job is to host
 * `@plannotator/ui`'s sandboxed HTML annotation surface and relay its events
 * to the application shell. It holds no credential, makes no request, and
 * learns everything it renders from one validated `as-review-init` message.
 */
export function ReviewFrame(): React.ReactNode {
  const [session, setSession] = useState<ReviewSession | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const viewerRef = useRef<ViewerHandle | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const selectedRef = useRef<string | null>(null);
  const paintedIdsRef = useRef<ReadonlySet<string>>(new Set<string>());

  const send = useCallback((message: FrameMessage): void => {
    window.parent.postMessage(message, window.location.origin);
  }, []);

  // `load` does not bubble, but it does pass this ancestor in the capture
  // phase. Listening here, before the viewer commits its sandbox iframe,
  // sees the artifact document finish loading without running any code in
  // it. The host owns the decision about how long is too long.
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (surface === null || window.parent === window) return undefined;
    const onLoad = (event: Event): void => {
      if (!(event.target instanceof HTMLIFrameElement)) return;
      send({type: "as-review-entry-loaded", v: reviewProtocolVersion});
    };
    surface.addEventListener("load", onLoad, true);
    return () => surface.removeEventListener("load", onLoad, true);
  }, [send]);

  useEffect(() => {
    // Framed by the application shell or nothing: a top-level review frame has
    // no host to authenticate against, so it never listens and never speaks.
    const framed = window.parent !== window;
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== window.parent) return;
      if (event.origin !== window.location.origin) return;
      const parsed = hostMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "as-review-init") {
        applyTheme(message);
        paintedIdsRef.current = new Set(
          message.annotations.filter((item) => item.anchor !== null).map((item) => item.threadId),
        );
        setSession(sessionFrom(message));
        return;
      }
      if (message.type === "as-review-theme") {
        applyTheme(message);
        return;
      }
      if (message.type === "as-review-annotations") {
        const annotations = message.annotations.map(toAnnotation);
        setSession((current) =>
          current === null ? current : {...current, annotations}
        );
        return;
      }
      if (message.type === "as-review-annotate-mode") {
        setSession((current) =>
          current === null
            ? current
            : {...current, annotateModeActive: message.active}
        );
        return;
      }
      const threadId = message.threadId;
      if (threadId !== null && threadId === selectedRef.current) {
        // Asked for again: the viewer scrolls only when its selection changes,
        // so clear it for one frame to bring the place back into view.
        setSelectedThreadId(null);
        window.requestAnimationFrame(() => setSelectedThreadId(selectedRef.current));
        return;
      }
      selectedRef.current = threadId;
      setSelectedThreadId(threadId);
    };
    if (framed) {
      window.addEventListener("message", onMessage);
      send({type: "as-review-ready", v: reviewProtocolVersion});
    }
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [send]);

  // The viewer reports a link only for a person's click on it, with the address
  // as written in the page. A longer address reaches us cut short, so it stays
  // inert rather than opening the wrong page.
  const baseHref = session?.baseHref ?? null;
  const handleOpenLink = useCallback((written: string): void => {
    if (written.length >= viewerLinkLimit) return;
    const href = resolvedLink(written, baseHref);
    if (href === null || href.length > viewerLinkLimit || !isOpenableUrl(href)) return;
    send({href, type: "as-review-open-link", v: reviewProtocolVersion});
  }, [baseHref, send]);

  // The viewer paints marks for its initial prop set when the bridge reports
  // ready; every later arrival or removal is reconciled by id so a replaced
  // optimistic annotation leaves no orphan marker behind. A thread without a
  // place on this page only keeps its number, so it is never painted.
  const annotations = session?.annotations;
  useEffect(() => {
    const viewer = viewerRef.current;
    if (viewer === null || annotations === undefined) return;
    const painted = paintedIdsRef.current;
    const placed = annotations.filter((annotation) => annotation.type !== "GLOBAL_COMMENT");
    const next = new Set(placed.map((annotation) => annotation.id));
    for (const id of painted) {
      if (!next.has(id)) viewer.removeHighlight(id);
    }
    const added = placed.filter(
      (annotation) => !painted.has(annotation.id),
    );
    if (added.length > 0) viewer.applySharedAnnotations(added);
    paintedIdsRef.current = next;
  }, [annotations]);

  const handleAdd = useCallback((annotation: Annotation): void => {
    setSession((current) =>
      current === null
        ? current
        : {...current, annotations: [...current.annotations, annotation]}
    );
    send({
      anchor: reviewAnchorFrom(
        annotation.originalText,
        annotation.htmlAnchor,
        annotation.htmlAdditionalTargets,
      ),
      body: annotation.text ?? "",
      originalText: annotation.originalText,
      type: "as-review-submit",
      v: reviewProtocolVersion,
    });
  }, [send]);

  const handleSelect = useCallback((threadId: string | null): void => {
    selectedRef.current = threadId;
    setSelectedThreadId(threadId);
    send({threadId, type: "as-review-select", v: reviewProtocolVersion});
  }, [send]);

  const handleUnanchored = useCallback((threadIds: string[]): void => {
    send({threadIds, type: "as-review-unanchored", v: reviewProtocolVersion});
  }, [send]);

  const requestAnnotateMode = useCallback((active: boolean): void => {
    send({
      active,
      type: "as-review-annotate-mode-request",
      v: reviewProtocolVersion,
    });
  }, [send]);

  return (
    <div className="review-frame-surface" ref={surfaceRef}>
      {session === null ? (
        <p className="p-4 text-sm text-muted-foreground" role="status">
          Waiting for the artifact to load.
        </p>
      ) : (
        <HtmlViewer
          annotateModeActive={session.annotateModeActive}
          annotations={session.annotations}
          fullViewport
          hideControls
          inputMethod="pinpoint"
          // A text selection first offers Copy and Comment and keeps focus on
          // the artifact, so a reader can copy what they selected. "comment"
          // would open the composer on every selection and take focus with it.
          // A pinpoint click still opens the composer directly in both modes.
          mode="selection"
          onAddAnnotation={handleAdd}
          onAnnotateModeExit={session.supportsAnnotateMode
            ? () => requestAnnotateMode(false)
            : undefined}
          onAnnotateModeToggle={session.supportsAnnotateMode
            ? () => requestAnnotateMode(!session.annotateModeActive)
            : undefined}
          onSelectAnnotation={handleSelect}
          onOpenLink={handleOpenLink}
          onUnanchoredChange={handleUnanchored}
          rawHtml={session.html}
          readOnly={session.readOnly}
          ref={viewerRef}
          // CMT-014: scripts only. 0.67 defaults to adding `allow-modals`,
          // which would let the artifact draw dialogs over Review.
          sandbox="allow-scripts"
          selectedAnnotationId={selectedThreadId}
          title={`Artifact review: ${session.entryPath}`}
        />
      )}
    </div>
  );
}
