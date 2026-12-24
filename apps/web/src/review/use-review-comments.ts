import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {z} from "zod";

import {
  api,
  type CommentAnchor,
  type CommentReply,
  type CommentThread,
  type CommentThreadDetails,
  type CommentThreadQuery,
  type DispatchedThreadFilter,
} from "@/api/client";
import {
  mergeThreads,
  threadWatermark,
  useCommentListOwnership,
  useCommentPoll,
} from "@/components/comments/comment-poll";
import {reviewAnchorSchema, type ReviewAnchor, type ReviewAnnotation} from "@/review-frame/protocol";

const threadPageSize = 100;
const conversationLoadConcurrency = 6;

function threadQuery(
  versionId: string,
  since: string | null,
  cursor: string | null,
  dispatched: DispatchedThreadFilter | null,
): CommentThreadQuery {
  return {
    cursor,
    dispatched,
    limit: threadPageSize,
    since,
    state: null,
    versionId,
  };
}

export async function loadAllThreads(
  projectId: string,
  artifactId: string,
  versionId: string,
  since: string | null,
  dispatched: DispatchedThreadFilter | null,
  cursor: string | null = null,
  collected: readonly CommentThread[] = [],
): Promise<readonly CommentThread[]> {
  const page = await api.comments(
    projectId,
    artifactId,
    threadQuery(versionId, since, cursor, dispatched),
  );
  const next = [...collected, ...page.items];
  return page.nextCursor === null
    ? next
    : loadAllThreads(
      projectId,
      artifactId,
      versionId,
      since,
      dispatched,
      page.nextCursor,
      next,
    );
}

/** One marker slot. Only an open, unsent thread on the visible file is drawn. */
function toAnnotation(thread: CommentThread, drawn: boolean): ReviewAnnotation {
  const parsed = reviewAnchorSchema.safeParse(thread.anchor);
  return {
    anchor: parsed.success && drawn ? parsed.data : null,
    body: thread.body,
    state: thread.state,
    threadId: thread.id,
  };
}

export async function loadConversations(
  projectId: string,
  artifactId: string,
  threads: readonly CommentThread[],
): Promise<readonly CommentThreadDetails[]> {
  // The listing already has the entire conversation for roots without replies.
  const withReplies = threads.filter((thread) => thread.replyCount > 0);
  const conversations = new Map<string, CommentThreadDetails>();
  const worker = async (index: number): Promise<void> => {
    const thread = withReplies[index];
    if (thread === undefined) return;
    const details = await api.comment(projectId, artifactId, thread.id);
    conversations.set(thread.id, details);
    await worker(index + conversationLoadConcurrency);
  };
  await Promise.all(
    Array.from(
      {length: Math.min(conversationLoadConcurrency, withReplies.length)},
      (_, index) => worker(index),
    ),
  );
  return threads.map((thread) => conversations.get(thread.id) ?? {thread, replies: []});
}

/**
 * The ids of this version's threads an active or addressed dispatch still
 * holds. Review lists every thread explicitly and uses this set to keep sent
 * threads out of Open, out of the page, and out of the next send.
 */
async function loadDispatchedThreadIds(
  projectId: string,
  artifactId: string,
  versionId: string,
): Promise<ReadonlySet<string>> {
  const listed = await loadAllThreads(projectId, artifactId, versionId, null, "only");
  return new Set(listed.map((thread) => thread.id));
}

export interface ReviewCommentSession {
  readonly artifactId: string | null;
  readonly activePath: string | null;
  readonly openPath: (path: string) => void;
  /** A slot for every thread; only open, unsent ones on this file are drawn. */
  readonly annotations: readonly ReviewAnnotation[];
  readonly changeState: (thread: CommentThread) => Promise<CommentThread | null>;
  readonly createReply: (
    thread: CommentThread,
    body: string,
    idempotencyKey: string,
  ) => Promise<boolean>;
  readonly deleteReply: (reply: CommentReply) => Promise<boolean>;
  /** Threads held by a dispatch; addressed threads stay here while resolved. */
  readonly dispatchedThreadIds: ReadonlySet<string>;
  readonly error: Error | null;
  readonly loadError: Error | null;
  readonly loading: boolean;
  /** Open threads still in this reviewer's hands: open and not sent. */
  readonly openThreads: readonly CommentThread[];
  readonly projectId: string;
  readonly reload: () => Promise<void>;
  readonly repliesByThread: ReadonlyMap<string, readonly CommentReply[]>;
  readonly selectedThreadId: string | null;
  readonly selectionRequest: number;
  readonly selectThread: (threadId: string | null) => void;
  readonly submit: (
    body: string,
    anchor: ReviewAnchor | null,
    path: string | null,
    idempotencyKey?: string,
  ) => Promise<boolean>;
  /** Every thread on the version, sent ones included: the All view. */
  readonly threads: readonly CommentThread[];
  /** The threads the server's default listing returns: none held by a dispatch. */
  readonly undispatchedThreads: readonly CommentThread[];
  readonly unanchoredIds: readonly string[];
  readonly updateUnanchored: (threadIds: readonly string[]) => void;
  readonly updateReply: (reply: CommentReply, body: string) => Promise<boolean>;
}

/** Keep one Review version's saved threads and Plannotator projections in sync. */
export function useReviewComments({
  activePath,
  artifactId,
  openPath,
  onCreated,
  onVersionChanged,
  projectId,
  versionId,
}: {
  readonly artifactId: string | null;
  readonly activePath: string | null;
  readonly openPath: (path: string) => void;
  readonly onCreated: (artifactId: string) => void;
  readonly onVersionChanged: (versionId: string) => void;
  readonly projectId: string;
  readonly versionId: string | null;
}): ReviewCommentSession {
  const [threads, setThreads] = useState<readonly CommentThread[]>([]);
  const [dispatchedThreadIds, setDispatchedThreadIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [repliesByThread, setRepliesByThread] = useState<ReadonlyMap<
    string,
    readonly CommentReply[]
  >>(new Map());
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [selectionRequest, setSelectionRequest] = useState(0);
  const [unanchoredIds, setUnanchoredIds] = useState<readonly string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [pollError, setPollError] = useState<Error | null>(null);
  const watermarkRef = useRef<string | null>(null);
  const reloadGenerationRef = useRef(0);
  // A post can finish after navigation. It still owns its original draft,
  // but must never refresh or select a thread in the new discussion.
  const visibleVersion = useRef(versionId);
  const isCurrent = useCallback(() => visibleVersion.current === versionId, [versionId]);
  const threadUpdatedAtRef = useRef<ReadonlyMap<string, string>>(new Map());
  const ownership = useCommentListOwnership();
  const active = artifactId !== null && projectId !== "" && versionId !== null;

  const reload = useCallback(async (): Promise<void> => {
    if (!isCurrent()) return;
    const generation = reloadGenerationRef.current + 1;
    reloadGenerationRef.current = generation;
    if (artifactId === null || projectId === "" || versionId === null) {
      setThreads([]);
      setDispatchedThreadIds(new Set());
      setRepliesByThread(new Map());
      setSelectedThreadId(null);
      setUnanchoredIds([]);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await ownership.own(async () => {
        // Review's views are explicit filters, so it lists sent threads too;
        // the server default hides them (DSP-008, DSP-009).
        const [listedThreads, dispatchedIds] = await Promise.all([
          loadAllThreads(projectId, artifactId, versionId, null, "include"),
          loadDispatchedThreadIds(projectId, artifactId, versionId),
        ]);
        const conversations = await loadConversations(
          projectId,
          artifactId,
          listedThreads,
        );
        if (reloadGenerationRef.current !== generation) return;
        setPollError(null);
        setLoadError(null);
        setThreads(conversations.map(({thread}) => thread));
        setDispatchedThreadIds(dispatchedIds);
        setRepliesByThread(new Map(
          conversations.map(({replies, thread}) => [thread.id, replies]),
        ));
      });
    } catch (caught) {
      if (reloadGenerationRef.current !== generation) return;
      setLoadError(caught instanceof Error ? caught : new Error("Comments could not be loaded."));
    } finally {
      if (reloadGenerationRef.current === generation) setLoading(false);
    }
  }, [artifactId, isCurrent, ownership, projectId, versionId]);

  useEffect(() => {
    visibleVersion.current = versionId;
    setLoadError(null);
    setPollError(null);
    setThreads([]);
    setDispatchedThreadIds(new Set());
    setRepliesByThread(new Map());
    setSelectedThreadId(null);
    setUnanchoredIds([]);
    void reload();
    return () => {
      visibleVersion.current = null;
      reloadGenerationRef.current += 1;
    };
  }, [reload, versionId]);

  useEffect(() => {
    watermarkRef.current = threadWatermark(threads);
    threadUpdatedAtRef.current = new Map(
      threads.map((thread) => [thread.id, thread.updatedAt]),
    );
    if (
      selectedThreadId !== null
      && !threads.some((thread) => thread.id === selectedThreadId)
    ) {
      setSelectedThreadId(null);
    }
  }, [selectedThreadId, threads]);

  const poll = useCallback(async (): Promise<void> => {
    if (artifactId === null || projectId === "" || versionId === null) return;
    const token = ownership.open();
    if (token < 0) return;
    try {
      const listedThreads = await loadAllThreads(
        projectId,
        artifactId,
        versionId,
        watermarkRef.current,
        "include",
      );
      if (!ownership.settled(token) || !isCurrent()) return;
      const changedThreads = listedThreads.filter((thread) =>
        threadUpdatedAtRef.current.get(thread.id) !== thread.updatedAt
      );
      if (changedThreads.length === 0) {
        setPollError(null);
        return;
      }
      // A changed thread may have been sent, addressed, or released, so the
      // dispatch membership is read again alongside the changed conversations.
      const [conversations, dispatchedIds] = await Promise.all([
        loadConversations(projectId, artifactId, changedThreads),
        loadDispatchedThreadIds(projectId, artifactId, versionId),
      ]);
      if (!ownership.settled(token) || !isCurrent()) return;
      setPollError(null);
      setDispatchedThreadIds(dispatchedIds);
      setThreads((current) => mergeThreads(
        current,
        conversations.map(({thread}) => thread),
      ));
      setRepliesByThread((current) => {
        const nextReplies = new Map(current);
        for (const conversation of conversations) {
          nextReplies.set(conversation.thread.id, conversation.replies);
        }
        return nextReplies;
      });
    } catch (caught) {
      if (ownership.settled(token) && isCurrent()) {
        setPollError(caught instanceof Error ? caught : new Error("Comments could not be refreshed."));
      }
    }
  }, [artifactId, isCurrent, ownership, projectId, versionId]);

  useCommentPoll(poll, active);

  const submit = useCallback(async (
    body: string,
    anchor: ReviewAnchor | null,
    path: string | null,
    idempotencyKey: string = crypto.randomUUID(),
  ): Promise<boolean> => {
    if (artifactId === null || projectId === "" || versionId === null) return false;
    setError(null);
    try {
      // The frame may name an optional field without a value. JSON has no such
      // thing, so store the anchor the way the request would carry it.
      const storedAnchor: CommentAnchor = z.json().parse(JSON.parse(JSON.stringify(anchor)));
      const created = await ownership.own(() =>
        api.createComment(
          projectId,
          artifactId,
          versionId,
          {anchor: storedAnchor, body, path},
          idempotencyKey,
        )
      );
      if (!created.replayed) onCreated(artifactId);
      if (!isCurrent()) return true;
      if (created.thread.versionId !== versionId) {
        onVersionChanged(created.thread.versionId);
      } else {
        await reload();
        if (isCurrent()) setSelectedThreadId(created.thread.id);
      }
      return true;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Comment creation failed."));
      return false;
    }
  }, [artifactId, isCurrent, onCreated, onVersionChanged, ownership, projectId, reload, versionId]);

  const changeState = useCallback(async (thread: CommentThread): Promise<CommentThread | null> => {
    if (artifactId === null || projectId === "" || versionId !== thread.versionId || !isCurrent()) return null;
    setError(null);
    try {
      const updated = await ownership.own(() =>
        api.updateComment(projectId, artifactId, thread.id, {
          state: thread.state === "open" ? "resolved" : "open",
        })
      );
      if (!isCurrent()) return null;
      // The write response is authoritative even if the subsequent read fails.
      setThreads((current) => current.map((item) => item.id === updated.id ? updated : item));
      await reload();
      return isCurrent() ? updated : null;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("The comment could not be updated."));
      return null;
    }
  }, [artifactId, isCurrent, ownership, projectId, reload, versionId]);

  const createReply = useCallback(async (
    thread: CommentThread,
    body: string,
    idempotencyKey: string,
  ): Promise<boolean> => {
    if (artifactId === null || projectId === "" || thread.state !== "open") return false;
    setError(null);
    try {
      await ownership.own(() => api.createCommentReply(
        projectId,
        artifactId,
        thread.id,
        body,
        idempotencyKey,
      ));
      await reload();
      return true;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Reply creation failed."));
      return false;
    }
  }, [artifactId, isCurrent, ownership, projectId, reload]);

  const updateReply = useCallback(async (
    reply: CommentReply,
    body: string,
  ): Promise<boolean> => {
    if (artifactId === null || projectId === "") return false;
    setError(null);
    try {
      await ownership.own(() => api.updateCommentReply(
        projectId,
        artifactId,
        reply.threadId,
        reply.id,
        body,
      ));
      await reload();
      return true;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Reply edit failed."));
      return false;
    }
  }, [artifactId, isCurrent, ownership, projectId, reload]);

  const deleteReply = useCallback(async (reply: CommentReply): Promise<boolean> => {
    if (artifactId === null || projectId === "") return false;
    setError(null);
    try {
      await ownership.own(() => api.deleteCommentReply(
        projectId,
        artifactId,
        reply.threadId,
        reply.id,
      ));
      await reload();
      return true;
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught : new Error("Reply deletion failed."));
      return false;
    }
  }, [artifactId, isCurrent, ownership, projectId, reload]);

  const undispatchedThreads = useMemo(
    () => threads.filter((thread) => !dispatchedThreadIds.has(thread.id)),
    [dispatchedThreadIds, threads],
  );
  const openThreads = useMemo(
    () => undispatchedThreads.filter((thread) => thread.state === "open"),
    [undispatchedThreads],
  );
  // The isolated viewer numbers by array position. Reserve a slot for every
  // thread, even when its target is on a different file, or has been resolved
  // or sent, so the remaining markers keep their numbers.
  const annotations = useMemo(
    () => threads.filter((thread) => thread.versionId === versionId)
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((thread) => toAnnotation(thread, thread.state === "open"
        && !dispatchedThreadIds.has(thread.id)
        && thread.path !== null
        && thread.path === activePath)),
    [activePath, dispatchedThreadIds, threads, versionId],
  );
  useEffect(() => setUnanchoredIds([]), [activePath]);

  return {
    activePath,
    annotations,
    openPath,
    artifactId,
    changeState,
    createReply,
    deleteReply,
    dispatchedThreadIds,
    error,
    loadError: loadError ?? pollError,
    loading,
    openThreads,
    projectId,
    reload,
    repliesByThread,
    selectedThreadId,
    selectionRequest,
    selectThread: (threadId) => {
      setSelectedThreadId(threadId);
      setSelectionRequest((current) => current + 1);
    },
    submit,
    threads,
    undispatchedThreads,
    unanchoredIds,
    updateUnanchored: setUnanchoredIds,
    updateReply,
  };
}
