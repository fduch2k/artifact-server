import {Comment01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useEffect, useLayoutEffect, useRef, useState} from "react";

import {
  catalogSorts, type Artifact, type ArtifactDetails, type CatalogSort, type PrincipalAttribution, type Project,
} from "@/api/client";
import {accessSettingLabel, formatTimestamp} from "@/lib/presentation";
import {highlightParts} from "./catalog-criteria.ts";
import {CatalogQueryField, Highlighted} from "./review-catalog-query.tsx";
import {MoveArtifacts} from "./review-organize.tsx";
import type {ArtifactCatalog} from "./use-artifact-catalog.ts";

const catalogDate = new Intl.DateTimeFormat(undefined, {day: "numeric", month: "short"});
const sortLabels = {
  comments: "Most comments",
  newest: "Newest first",
  updated: "Recently updated",
} satisfies Readonly<Record<CatalogSort, string>>;
const accessPills = {
  account_required: "members",
  public_link: "public",
  restricted: "restricted",
} satisfies Readonly<Record<ArtifactDetails["artifact"]["accessSetting"], string>>;
/** Tags one card shows before it only counts the rest. */
const cardTagLimit = 3;
/** Tags up to this many characters are never cut on a card. */
const shortTagLength = 8;
/** Artifacts the server moves in one request. */
const moveLimit = 100;

export function CatalogBrowser({
  canOrganize, catalog, details, onMoved, onSelect, onReveal, projects, selectedArtifactId, versionCount,
  viewerPrincipalId,
}: {
  /** Whether the viewer may move this artifact; the server decides in the end. */
  readonly canOrganize: (artifact: Artifact) => boolean;
  readonly catalog: ArtifactCatalog;
  readonly details: ArtifactDetails | null;
  readonly onSelect: (id: string, version: string) => void;
  readonly onMoved: (moved: readonly Artifact[], projectId: string) => void;
  readonly onReveal: () => void;
  readonly projects: readonly Project[];
  readonly selectedArtifactId: string | null;
  readonly versionCount: number;
  readonly viewerPrincipalId: string;
}) {
  const {answer, constrained, criteria, error, items, loading, nextCursor, scrollTop, searchInput} = catalog;
  const pinned = !constrained && details !== null && !items.some(({artifact}) => artifact.id === details.artifact.id);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const picking = picked !== null;
  const movable = items.map(({artifact}) => artifact).filter(canOrganize);
  const pickedArtifacts = movable.filter(({id}) => picked?.has(id) ?? false);
  const canPick = movable.length > 0 && projects.filter((project) => project.archivedAt === null).length > 1;
  useEffect(() => {
    // What is no longer on screen must not move along unseen.
    setPicked(null);
  }, [criteria]);
  const list = useRef<HTMLDivElement>(null);
  const nextFocus = useRef<number | null>(null);
  const pagination = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (list.current !== null) list.current.scrollTop = scrollTop.current;
  }, [answer, scrollTop]);
  useLayoutEffect(() => {
    if (loading || nextFocus.current === null) return;
    const first = nextFocus.current;
    nextFocus.current = null;
    if (error !== null) return;
    // When the last page consumes the button, keep keyboard users in the
    // results. Do not steal focus from somebody already back in the preview.
    if (document.activeElement !== document.body && document.activeElement !== pagination.current) return;
    const newRow = list.current?.querySelectorAll<HTMLButtonElement>("[data-result] > button").item(first);
    newRow?.focus({preventScroll: true});
    newRow?.scrollIntoView({block: "nearest"});
  }, [loading, error, items.length]);
  const more = nextCursor !== null;
  const firstLoad = loading && items.length === 0;
  const empty = !loading && error === null && items.length === 0;
  const reset = (): void => {
    catalog.clear();
    searchInput.current?.focus();
  };
  return (
    <>
      <CatalogQueryField catalog={catalog} />
      <div className="as-catalog-results">
        <div className="as-catalog-summary">
          <span role="status">
            {answer === null
              ? loading ? "Loading…" : ""
              : `${answer.total} ${answer.total === 1 ? "artifact" : "artifacts"}`}
          </span>
          {constrained ? (
            <button className="as-catalog-summary__clear" onClick={reset} type="button">Clear</button>
          ) : null}
          {picking || !canPick ? null : (
            <button className="as-catalog-summary__clear" onClick={() => setPicked(new Set())} type="button">
              Select
            </button>
          )}
          <select
            aria-label="Sort artifacts"
            onChange={(event) => {
              const chosen = catalogSorts.find((sort) => sort === event.currentTarget.value);
              if (chosen !== undefined) catalog.setSort(chosen);
            }}
            value={criteria.sort}
          >
            {catalogSorts.map((sort) => <option key={sort} value={sort}>{sortLabels[sort]}</option>)}
          </select>
        </div>
        <div
          aria-busy={loading}
          className="as-catalog__list"
          onScroll={(event) => { scrollTop.current = event.currentTarget.scrollTop; }}
          ref={list}
        >
          {firstLoad ? <InlineState description="Reading this project." title="Loading artifacts" /> : null}
          {pinned && !firstLoad ? (
            <>
              <p className="as-catalog-pinned">Open outside loaded results</p>
              <CatalogRow
                artifact={details.artifact}
                catalog={catalog}
                commentCount={null}
                onClick={onReveal}
                onPick={null}
                owner={details.owner}
                picked={false}
                selected
                updatedAt={details.current.version.createdAt}
                versionCount={versionCount}
                viewerPrincipalId={viewerPrincipalId}
              />
            </>
          ) : null}
          {empty && !pinned ? (
            constrained ? (
              <div className="as-catalog-empty">
                <InlineState
                  description="Search covers names and tags, not page contents."
                  title={criteria.text === ""
                    ? "No artifacts match these filters"
                    : `Nothing matches “${criteria.text}”`}
                />
                <button className="as-catalog-summary__clear" onClick={reset} type="button">Clear search</button>
              </div>
            ) : (
              <InlineState description="Publish an artifact to see it here." title="No artifacts yet" />
            )
          ) : null}
          {items.map(({artifact, commentCount, owner, updatedAt, versionCount: total}) => (
            <CatalogRow
              artifact={artifact}
              catalog={catalog}
              commentCount={commentCount}
              key={artifact.id}
              onClick={() => onSelect(artifact.id, artifact.currentVersionId)}
              onPick={picking && canOrganize(artifact) ? () => {
                const next = new Set(picked);
                if (!next.delete(artifact.id)) next.add(artifact.id);
                setPicked(next);
              } : null}
              owner={owner}
              picked={picked?.has(artifact.id) ?? false}
              selected={artifact.id === selectedArtifactId}
              updatedAt={updatedAt}
              versionCount={total}
              viewerPrincipalId={viewerPrincipalId}
            />
          ))}
        </div>
        {picking ? (
          <div aria-label="Selected artifacts" className="as-catalog-picked" role="group">
            <span role="status">{pickedArtifacts.length} selected</span>
            <button
              className="as-catalog-summary__clear"
              onClick={() => setPicked(new Set(movable.slice(0, moveLimit).map(({id}) => id)))}
              type="button"
            >
              Select loaded
            </button>
            <MoveArtifacts
              artifacts={pickedArtifacts.slice(0, moveLimit)}
              className="as-button as-button--secondary"
              label="Move…"
              onMoved={(moved, projectId) => {
                setPicked(null);
                onMoved(moved, projectId);
              }}
              projects={projects}
            />
            <button className="as-button" onClick={() => setPicked(null)} type="button">Cancel</button>
          </div>
        ) : null}
        {!more && error === null ? null : (
          <div className="as-catalog-pagination">
            {error === null ? null : (
              <p role="alert">
                <strong>{error.cursor === null ? "Catalog unavailable" : "Couldn’t load more"}</strong>
                {error.error.message}
              </p>
            )}
            <span role="status">{loading ? "Loading…" : `${items.length} loaded`}</span>
            <button
              aria-disabled={loading}
              className="as-catalog__more"
              onClick={() => {
                if (loading) return;
                nextFocus.current = error?.cursor === null ? 0 : items.length;
                if (error === null) void catalog.loadMore();
                else void catalog.retry();
              }}
              ref={pagination}
              type="button"
            >
              {error === null ? "Load more" : "Retry"}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * One artifact. The whole card opens it through a button laid under the text,
 * so the tags on top of it can be buttons of their own.
 */
function CatalogRow({
  artifact, catalog, commentCount, onClick, onPick, owner, picked, selected, updatedAt, versionCount, viewerPrincipalId,
}: {
  readonly artifact: ArtifactDetails["artifact"];
  readonly catalog: ArtifactCatalog;
  readonly commentCount: number | null;
  readonly onClick: () => void;
  /** While several artifacts are being selected, ticks this one. */
  readonly onPick: (() => void) | null;
  readonly owner: PrincipalAttribution | null;
  readonly picked: boolean;
  readonly selected: boolean;
  readonly updatedAt: string;
  readonly versionCount: number;
  readonly viewerPrincipalId: string;
}) {
  const {criteria} = catalog;
  const access = accessSettingLabel(artifact.accessSetting);
  const versionLabel = `${versionCount} version${versionCount === 1 ? "" : "s"}`;
  const discussionLabel = commentCount === null
    ? "Comment total unavailable"
    : `${commentCount} comment${commentCount === 1 ? "" : "s"} across versions`;
  const ownerName = artifact.ownerPrincipalId === null
    ? null
    : artifact.ownerPrincipalId === viewerPrincipalId ? "you" : owner?.label ?? null;
  // Chosen and matching tags come first: they explain why the card is here.
  const relevance = (tag: string): number => criteria.tags.includes(tag)
    ? 0
    : highlightParts(tag, criteria.text).some(({match}) => match) ? 1 : 2;
  const tags = artifact.tags.toSorted((left, right) => relevance(left) - relevance(right));
  return (
    <div
      className="as-artifact-card"
      data-result={commentCount === null ? undefined : true}
      data-searching={criteria.text !== ""}
      data-selected={selected}
    >
      <button
        aria-current={selected ? "true" : undefined}
        aria-label={[
          artifact.name, artifact.archivedAt === null ? null : "archived", access, ownerName === null ? null : `owner ${ownerName}`, versionLabel, discussionLabel,
        ].filter((part) => part !== null).join(" · ")}
        className="as-artifact-card__open"
        onClick={onClick}
        title={artifact.name}
        type="button"
      />
      <span className="as-artifact-card__title-row">
        {onPick === null ? null : (
          <input
            aria-label={`Select ${artifact.name}`}
            checked={picked}
            onChange={onPick}
            type="checkbox"
          />
        )}
        <strong aria-hidden="true"><Highlighted text={criteria.text} value={artifact.name} /></strong>
        {artifact.archivedAt === null ? null : <span aria-hidden="true" className="as-pill">archived</span>}
        <span aria-hidden="true" className="as-pill" data-access={artifact.accessSetting}>{accessPills[artifact.accessSetting]}</span>
      </span>
      {tags.length === 0 ? null : (
        <span className="as-artifact-card__tags">
          {tags.slice(0, cardTagLimit).map((tag) => (
            <button
              aria-label={`Narrow by tag ${tag}`}
              aria-pressed={criteria.tags.includes(tag)}
              data-short={tag.length <= shortTagLength}
              key={tag}
              onClick={() => criteria.tags.includes(tag) ? catalog.removeTag(tag) : catalog.addTag(tag)}
              title={tag}
              type="button"
            >
              <Highlighted text={criteria.text} value={tag} />
            </button>
          ))}
          {tags.length > cardTagLimit ? (
            <span title={tags.slice(cardTagLimit).join(", ")}>+{tags.length - cardTagLimit}</span>
          ) : null}
        </span>
      )}
      <span aria-hidden="true" className="as-artifact-card__meta">
        <span className="as-artifact-card__history">
          {ownerName === null ? null : (
            <>
              <span className="as-artifact-card__owner">{ownerName}</span>
              <span>·</span>
            </>
          )}
          <time dateTime={updatedAt} title={`Updated ${formatTimestamp(updatedAt)}`}>
            {catalogDate.format(new Date(updatedAt))}
          </time>
          <span>·</span>
          <span title={versionLabel}>v{versionCount}</span>
        </span>
        <span className="as-artifact-card__counts" data-empty={commentCount === 0} title={discussionLabel}>
          <HugeiconsIcon icon={Comment01Icon} size={14} strokeWidth={1.8} />
          {commentCount ?? "–"}
        </span>
      </span>
    </div>
  );
}

export function InlineState({
  description,
  title,
  tone = "neutral",
}: {
  readonly description: string;
  readonly title: string;
  readonly tone?: "error" | "neutral";
}) {
  return (
    <div className="as-inline-state" data-tone={tone} role="status">
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  );
}
