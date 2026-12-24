import type {AccessSetting} from "./model.js";

/** The orders a catalog reader can choose. */
export const catalogSorts = ["updated", "newest", "comments"] as const;
export type CatalogSort = typeof catalogSorts[number];

/** What the catalog needs to know about one artifact to find, count, and order it. */
export interface CatalogEntry {
  /** Archived artifacts are found only when a query asks for them. */
  readonly archived: boolean;
  readonly accessSetting: AccessSetting;
  readonly commentCount: number;
  readonly createdAt: string;
  readonly id: string;
  /** The artifact name, normalized for search like its tags. */
  readonly normalizedName: string;
  readonly ownerPrincipalId: string | null;
  readonly tags: readonly string[];
  /** When the newest version was saved. */
  readonly updatedAt: string;
}

/** Properties the server derives; nobody assigns them as tags. */
export const catalogProperties = ["mine", "public", "commented", "archived"] as const;
export type CatalogProperty = typeof catalogProperties[number];

/** One catalog question. Text and tags arrive normalized. */
export interface CatalogQuery {
  readonly properties: readonly CatalogProperty[];
  readonly sort: CatalogSort;
  /** Every one of these tags must be on the artifact. */
  readonly tags: readonly string[];
  readonly text: string;
  readonly viewerPrincipalId: string;
}

/** The position after one entry in the order a query asked for. */
export interface CatalogPosition {
  readonly at: string;
  readonly id: string;
  readonly rank: number;
}

/** A tag the reader could choose next. */
export interface CatalogTagChoice {
  /** How many artifacts would remain after choosing it. */
  readonly count: number;
  /** Typed terms the tag takes the place of; empty when it only narrows. */
  readonly replaces: readonly string[];
  readonly tag: string;
}

/** Everything the catalog shows about one query apart from the artifacts themselves. */
export interface CatalogAnswer {
  /** Whether the tags match a typed term or narrow the result further. */
  readonly choice: "matching" | "narrowing";
  readonly ids: readonly string[];
  readonly next: CatalogPosition | null;
  readonly propertyCounts: Readonly<Record<CatalogProperty, number>>;
  readonly tagChoiceTotal: number;
  readonly tagChoices: readonly CatalogTagChoice[];
  readonly total: number;
}

/** Terms and tag choices one answer may carry. */
export const maximumCatalogTerms = 16;
export const maximumCatalogTagChoices = 100;

const wordBoundary = /[^\p{L}\p{N}]+/u;
const issueKey = /^\p{L}[\p{L}\p{N}]*-\d+$/u;
/** Larger than any comment count, so an exact issue key always leads. */
const exactKeyRank = 2 ** 40;

interface IndexedEntry {
  readonly entry: CatalogEntry;
  /** The query terms this artifact matches, by position. */
  readonly matched: readonly boolean[];
}

/** Split normalized text into the words a search compares. */
export function catalogWords(text: string): readonly string[] {
  return text.split(wordBoundary).filter((word) => word !== "");
}

/** Split typed text into terms; a term such as `web_app` stands for all its words. */
export function catalogTerms(text: string): readonly string[] {
  return [...new Set(text.split(/\s+/u).filter((term) => catalogWords(term).length > 0))]
    .slice(0, maximumCatalogTerms);
}

/** Whether every word of the term starts some word of the text. */
function startsWords(term: string, words: readonly string[]): boolean {
  return catalogWords(term).every((part) => words.some((word) => word.startsWith(part)));
}

/** Whether the artifact answers every word of the question. */
function matchesText({matched}: IndexedEntry): boolean {
  return matched.every(Boolean);
}

/** Answer one query over the artifacts its reader may see. */
export function searchCatalog(
  entries: readonly CatalogEntry[],
  query: CatalogQuery,
  after: CatalogPosition | null,
  limit: number,
): CatalogAnswer {
  const terms = catalogTerms(query.text);
  const selected = new Set(query.tags);
  const uses = new Map<string, number>();
  const archivedOnly = query.properties.includes("archived");
  for (const {archived, tags} of entries) {
    if (archived !== archivedOnly) continue;
    for (const tag of tags) uses.set(tag, (uses.get(tag) ?? 0) + 1);
  }
  const everywhere: IndexedEntry[] = entries
    .filter((entry) =>
      query.tags.every((tag) => entry.tags.includes(tag)) &&
      query.properties.every((property) =>
        property === "archived" || hasProperty(entry, property, query))
    )
    .map((entry) => {
      const words = [entry.normalizedName, ...entry.tags].flatMap(catalogWords);
      return {entry, matched: terms.map((term) => startsWords(term, words))};
    });
  const candidates = everywhere.filter(({entry}) => entry.archived === archivedOnly);
  const found = candidates.filter(matchesText).map(({entry}) => entry);

  const matching = matchingTags(candidates, terms, [...uses.keys()], selected);
  const choices = matching.length > 0
    ? matching
    : narrowingTags(found, selected, uses);
  const ordered = found
    .map((entry) => ({entry, position: positionOf(entry, terms, query.sort)}))
    .toSorted((left, right) => comparePositions(left.position, right.position));
  const rest = after === null
    ? ordered
    : ordered.filter(({position}) => comparePositions(after, position) < 0);
  const page = rest.slice(0, limit);
  return {
    choice: matching.length > 0 ? "matching" : "narrowing",
    ids: page.map(({entry}) => entry.id),
    next: rest.length > limit ? page.at(-1)?.position ?? null : null,
    propertyCounts: {
      // What the default view leaves out, so an empty result can point to it.
      archived: everywhere.filter((indexed) =>
        indexed.entry.archived && matchesText(indexed)).length,
      commented: countWith(found, "commented", query),
      mine: countWith(found, "mine", query),
      public: countWith(found, "public", query),
    },
    tagChoiceTotal: choices.length,
    tagChoices: choices.slice(0, maximumCatalogTagChoices),
    total: found.length,
  };
}

function hasProperty(
  entry: CatalogEntry,
  property: CatalogProperty,
  query: CatalogQuery,
): boolean {
  if (property === "archived") return entry.archived;
  if (property === "commented") return entry.commentCount > 0;
  if (property === "public") return entry.accessSetting === "public_link";
  return entry.ownerPrincipalId === query.viewerPrincipalId;
}

function countWith(
  entries: readonly CatalogEntry[],
  property: CatalogProperty,
  query: CatalogQuery,
): number {
  return entries.filter((entry) => hasProperty(entry, property, query)).length;
}

/**
 * Tags a typed term matches. Choosing one replaces that term, so its count
 * leaves the term out: it is the size of the result after the choice.
 */
function matchingTags(
  candidates: readonly IndexedEntry[],
  terms: readonly string[],
  tags: readonly string[],
  selected: ReadonlySet<string>,
): readonly CatalogTagChoice[] {
  if (terms.length === 0) return [];
  return byCount(tags.flatMap((tag) => {
    if (selected.has(tag)) return [];
    const words = catalogWords(tag);
    const replaced = terms.map((term) => startsWords(term, words));
    if (!replaced.includes(true)) return [];
    const count = candidates.filter(({entry, matched}) =>
      entry.tags.includes(tag) &&
      matched.every((matches, index) => matches || replaced[index] === true)
    ).length;
    return count === 0
      ? []
      : [{count, replaces: terms.filter((_term, index) => replaced[index]), tag}];
  }));
}

/** Tags that leave some of the result out; one-off tags and issue keys must be typed. */
function narrowingTags(
  found: readonly CatalogEntry[],
  selected: ReadonlySet<string>,
  uses: ReadonlyMap<string, number>,
): readonly CatalogTagChoice[] {
  const counts = new Map<string, number>();
  for (const {tags} of found) {
    for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return byCount([...counts].flatMap(([tag, count]) =>
    selected.has(tag) || count === found.length || issueKey.test(tag) ||
      (uses.get(tag) ?? 0) < 2
      ? []
      : [{count, replaces: [], tag}]
  ));
}

function byCount(choices: readonly CatalogTagChoice[]): readonly CatalogTagChoice[] {
  return choices.toSorted((left, right) =>
    right.count - left.count || compareText(left.tag, right.tag)
  );
}

function positionOf(
  entry: CatalogEntry,
  terms: readonly string[],
  sort: CatalogSort,
): CatalogPosition {
  const exact = terms.some((term) => issueKey.test(term) && namesIssue(entry, term));
  return {
    at: sort === "updated" ? entry.updatedAt : entry.createdAt,
    id: entry.id,
    rank: (exact ? exactKeyRank : 0) + (sort === "comments" ? entry.commentCount : 0),
  };
}

/** Whether the artifact carries this exact issue key, not a longer one. */
function namesIssue(entry: CatalogEntry, key: string): boolean {
  return entry.tags.includes(key) ||
    entry.normalizedName.split(/[^\p{L}\p{N}-]+/u).includes(key);
}

/** Highest rank first, then newest, then a stable tie-break. */
function comparePositions(left: CatalogPosition, right: CatalogPosition): number {
  return right.rank - left.rank || compareText(right.at, left.at) ||
    compareText(right.id, left.id);
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
