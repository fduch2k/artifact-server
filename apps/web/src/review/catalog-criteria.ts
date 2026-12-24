import {catalogProperties, catalogSorts, type CatalogProperty, type CatalogSort} from "@/api/client";

/** Everything a reader has asked of the catalog. The address bar carries it. */
export interface CatalogCriteria {
  readonly properties: readonly CatalogProperty[];
  readonly sort: CatalogSort;
  /** An artifact must carry every one of these tags. */
  readonly tags: readonly string[];
  readonly text: string;
}

export const emptyCatalogCriteria: CatalogCriteria = {
  properties: [], sort: "updated", tags: [], text: "",
};

/** The server's own limits, so an edited address never fails the catalog. */
const maximumTags = 20;
const maximumTextLength = 200;

/** Read the catalog part of a Review address, ignoring what it cannot mean. */
export function readCatalogCriteria(search: URLSearchParams): CatalogCriteria {
  const sort = search.get("sort");
  const asked = search.getAll("has");
  return {
    properties: catalogProperties.filter((property) => asked.includes(property)),
    sort: catalogSorts.find((known) => known === sort) ?? emptyCatalogCriteria.sort,
    tags: [...new Set(search.getAll("tag").filter((tag) => tag !== ""))].slice(0, maximumTags),
    text: (search.get("q") ?? "").trim().slice(0, maximumTextLength),
  };
}

/** Write the catalog part of a Review address; an untouched catalog adds nothing. */
export function writeCatalogCriteria(search: URLSearchParams, criteria: CatalogCriteria): void {
  if (criteria.text !== "") search.set("q", criteria.text);
  for (const tag of criteria.tags) search.append("tag", tag);
  for (const property of criteria.properties) search.append("has", property);
  if (criteria.sort !== emptyCatalogCriteria.sort) search.set("sort", criteria.sort);
}

export function isCatalogConstrained({properties, tags, text}: CatalogCriteria): boolean {
  return text !== "" || tags.length > 0 || properties.length > 0;
}

const wordBoundary = /[^\p{L}\p{N}]+/u;

function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

/**
 * Drop the typed terms a chosen tag takes the place of. The server names them
 * the way it compares them, so compare the same way.
 */
export function withoutTerms(text: string, replaced: readonly string[]): string {
  const terms = new Set(replaced.map(normalized));
  return text.split(/\s+/u).filter((term) => term !== "" && !terms.has(normalized(term))).join(" ");
}

interface HighlightPart {
  /** Where the part starts in the text it was cut from. */
  readonly at: number;
  readonly match: boolean;
  readonly text: string;
}

/** Cut a name or a tag where typed words start one of its own words. */
export function highlightParts(value: string, text: string): readonly HighlightPart[] {
  const words = [...new Set(text.normalize("NFKC").split(wordBoundary))]
    .filter((word) => word !== "")
    .toSorted((left, right) => right.length - left.length);
  if (words.length === 0) return [{at: 0, match: false, text: value}];
  // A word holds only letters and digits, so nothing in it needs escaping.
  const starts = new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join("|")})`, "giu");
  const parts: HighlightPart[] = [];
  let end = 0;
  for (const found of value.matchAll(starts)) {
    if (found.index > end) parts.push({at: end, match: false, text: value.slice(end, found.index)});
    parts.push({at: found.index, match: true, text: found[0]});
    end = found.index + found[0].length;
  }
  if (end < value.length) parts.push({at: end, match: false, text: value.slice(end)});
  return parts;
}
