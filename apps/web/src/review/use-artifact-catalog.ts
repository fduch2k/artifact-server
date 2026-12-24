import {useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction} from "react";

import {
  api, type ArtifactDetails, type CatalogAnswer, type CatalogPage, type CatalogProperty,
  type CatalogSort, type CatalogTagChoice,
} from "@/api/client";
import {
  emptyCatalogCriteria, isCatalogConstrained, withoutTerms, type CatalogCriteria,
} from "./catalog-criteria.ts";

type ArtifactListLoadResult = "failed" | "loaded" | "skipped";
type CatalogRefreshState = "complete" | "idle" | "loading";
const catalogRefreshConfirmationMilliseconds = 1_600;
/** Long enough to skip the middle of a word, short enough to feel immediate. */
const typingPauseMilliseconds = 150;

interface CatalogFailure {
  readonly error: Error;
  readonly cursor: string | null;
}

/** List state outlives a collapsed rail. Loading or filtering the catalog
 * never replaces a target already selected in the URL or the preview. */
export function useArtifactCatalog(
  projectId: string,
  initial: CatalogCriteria,
  setSelectedArtifactId: Dispatch<SetStateAction<string | null>>,
) {
  const [items, setItems] = useState<CatalogPage["artifacts"]>([]);
  const [answer, setAnswer] = useState<CatalogAnswer | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [query, setQuery] = useState(initial.text);
  const [text, setText] = useState(initial.text);
  const [tags, setTags] = useState(initial.tags);
  const [properties, setProperties] = useState(initial.properties);
  const [sort, setSort] = useState<CatalogSort>(initial.sort);
  const criteria = useMemo<CatalogCriteria>(
    () => ({properties, sort, tags, text}),
    [properties, sort, tags, text],
  );
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<CatalogFailure | null>(null);
  const [catalogRefreshState, setCatalogRefreshState] = useState<CatalogRefreshState>(
    "idle",
  );

  const catalogRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const catalogRequestGenerationRef = useRef(0);
  /** The list on screen answers an earlier question than the one asked now. */
  const outdated = useRef(true);
  const listedProject = useRef(projectId);
  const scrollTop = useRef(0);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const settled = query.trim();
    const timer = setTimeout(() => setText(settled), settled === "" ? 0 : typingPauseMilliseconds);
    return () => clearTimeout(timer);
  }, [query]);

  const incrementCommentTotal = useCallback((artifactId: string) => {
    setItems((current) => current.map((item) => item.artifact.id === artifactId
      ? {...item, commentCount: item.commentCount + 1}
      : item));
  }, []);

  const loadArtifacts = useCallback(async (
    cursor: string | null,
  ): Promise<ArtifactListLoadResult> => {
    if (projectId === "") {
      setListLoading(false);
      return "skipped";
    }
    const requestGeneration = ++catalogRequestGenerationRef.current;
    setListLoading(true);
    setListError(null);
    try {
      const page = await api.catalog(projectId, cursor, criteria);
      if (requestGeneration !== catalogRequestGenerationRef.current) return "skipped";
      if (cursor === null && outdated.current) scrollTop.current = 0;
      outdated.current = false;
      setItems((current) => {
        if (cursor === null) return page.artifacts;
        // Sort keys (notably comment totals) can move between page requests.
        const combined = new Map(current.map((item) => [item.artifact.id, item]));
        for (const item of page.artifacts) combined.set(item.artifact.id, item);
        return [...combined.values()];
      });
      setAnswer(page.catalog);
      setNextCursor(page.nextCursor);
      if (cursor === null) {
        setSelectedArtifactId((current) => {
          return current ?? page.artifacts[0]?.artifact.id ?? null;
        });
      }
      return "loaded";
    } catch (caught) {
      if (requestGeneration === catalogRequestGenerationRef.current) {
        if (outdated.current) {
          setItems([]);
          setAnswer(null);
          setNextCursor(null);
        }
        setListError({
          cursor,
          error: caught instanceof Error ? caught : new Error("Artifact list failed."),
        });
      }
      return "failed";
    } finally {
      if (requestGeneration === catalogRequestGenerationRef.current) {
        setListLoading(false);
      }
    }
  }, [criteria, projectId, setSelectedArtifactId]);

  const refreshArtifacts = useCallback(async (): Promise<void> => {
    if (listLoading) return;
    if (catalogRefreshTimerRef.current !== null) {
      clearTimeout(catalogRefreshTimerRef.current);
      catalogRefreshTimerRef.current = null;
    }
    setCatalogRefreshState("loading");
    const result = await loadArtifacts(null);
    if (result === "skipped") return;
    if (result !== "loaded") {
      setCatalogRefreshState("idle");
      return;
    }
    setCatalogRefreshState("complete");
    catalogRefreshTimerRef.current = setTimeout(() => {
      catalogRefreshTimerRef.current = null;
      setCatalogRefreshState("idle");
    }, catalogRefreshConfirmationMilliseconds);
  }, [listLoading, loadArtifacts]);

  useEffect(() => {
    setCatalogRefreshState("idle");
    outdated.current = true;
    // Narrowing keeps the previous list until the answer arrives, so typing
    // does not blink. Another project's artifacts must go at once.
    if (listedProject.current !== projectId) {
      listedProject.current = projectId;
      setItems([]);
      setAnswer(null);
      setNextCursor(null);
    }
    void loadArtifacts(null);
    return () => {
      catalogRequestGenerationRef.current += 1;
      if (catalogRefreshTimerRef.current !== null) {
        clearTimeout(catalogRefreshTimerRef.current);
        catalogRefreshTimerRef.current = null;
      }
    };
  }, [loadArtifacts, projectId]);

  /** Show what a restored address asked for; an unchanged one costs no request. */
  const restore = useCallback((next: CatalogCriteria): void => {
    setQuery(next.text);
    setText(next.text);
    setTags((current) => sameList(current, next.tags));
    setProperties((current) => sameList(current, next.properties));
    setSort(next.sort);
  }, []);
  const clear = useCallback((): void => {
    setQuery("");
    setText("");
    setTags((current) => sameList(current, []));
    setProperties((current) => sameList(current, []));
  }, []);
  const changeProject = useCallback((): void => restore(emptyCatalogCriteria), [restore]);
  const addTag = (tag: string, replaces: CatalogTagChoice["replaces"] = []): void => {
    const rest = withoutTerms(query, replaces);
    // Text and tag change together: asking for one without the other would
    // flash a list the reader never asked for.
    setQuery(rest);
    setText(rest);
    setTags((current) => current.includes(tag) ? current : [...current, tag]);
  };
  const replaceArtifact = (artifact: ArtifactDetails["artifact"]): void => {
    setItems((current) => current.map((item) => item.artifact.id === artifact.id
      ? {...item, artifact}
      : item));
  };
  const removeArtifacts = (ids: ReadonlySet<string>): void => {
    setItems((current) => current.filter(({artifact}) => !ids.has(artifact.id)));
    void loadArtifacts(null);
  };
  return {
    addProperty: (property: CatalogProperty) => setProperties((current) =>
      current.includes(property) ? current : [...current, property]),
    addTag,
    answer,
    changeProject,
    clear,
    constrained: isCatalogConstrained(criteria),
    criteria,
    error: listError,
    incrementCommentTotal,
    items,
    loadMore: () => nextCursor === null || listLoading ? undefined : loadArtifacts(nextCursor),
    loading: listLoading,
    nextCursor,
    query,
    refresh: refreshArtifacts,
    refreshState: catalogRefreshState,
    removeArtifact: (id: string) => removeArtifacts(new Set([id])),
    removeArtifacts,
    removeProperty: (property: CatalogProperty) => setProperties((current) =>
      current.filter((item) => item !== property)),
    removeTag: (tag: string) => setTags((current) => current.filter((item) => item !== tag)),
    replaceArtifact,
    restore,
    retry: () => listError === null || listLoading ? undefined : loadArtifacts(listError.cursor),
    scrollTop,
    searchInput,
    setQuery,
    setSort,
  };
}

/** Keep the current list when nothing in it changed, so nothing reloads. */
function sameList<Item>(current: readonly Item[], next: readonly Item[]): readonly Item[] {
  return current.length === next.length && current.every((item, index) => item === next[index])
    ? current
    : next;
}

export type ArtifactCatalog = ReturnType<typeof useArtifactCatalog>;
