/** The version a followed link belongs to. */
export interface LinkScope {
  readonly entryPath: string;
  readonly manifestPaths: readonly string[];
  /** Where the version's own files are served from, ending in a slash. */
  readonly versionBase: string;
}

/**
 * Read a followed link back into the version's own file. Null means the link
 * leaves the version; a null `path` means it stays with the version but names
 * no file in the manifest.
 */
export function versionLinkPath(href: string, scope: LinkScope): {readonly path: string | null} | null {
  try {
    const target = new URL(href);
    const base = new URL(scope.versionBase);
    if (target.origin !== base.origin) return null;
    if (!target.pathname.startsWith(base.pathname)) return {path: null};
    const path = decodeURIComponent(target.pathname.slice(base.pathname.length));
    if (path === "") return {path: scope.entryPath};
    return {path: scope.manifestPaths.includes(path) ? path : null};
  } catch {
    return {path: null};
  }
}

/**
 * Follow one link a person clicked in a page: another file of the version is
 * selected in Review, anything else opens in a new tab that cannot reach back.
 * The frame protocol lets only web and mail addresses through to here.
 */
export function followLink(href: string, scope: LinkScope, onSelectPath: (path: string) => void): void {
  const link = versionLinkPath(href, scope);
  if (link === null) window.open(href, "_blank", "noopener,noreferrer");
  else if (link.path !== null) onSelectPath(link.path);
}
