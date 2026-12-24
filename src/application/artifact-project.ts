import {Effect} from "effect";

import type {Principal} from "../core/identity.js";
import type {ArtifactVisibilityService} from "./artifact-visibility.js";
import type {ProjectManagementService} from "./project-management.js";

/** One existing artifact, with or without the project it is in. */
export interface ArtifactLocator {
  readonly artifactId: string;
  readonly principal: Principal;
  /** Null when the caller names the artifact alone. */
  readonly projectId: string | null;
}

/**
 * Find the project a request works in.
 *
 * A request that names a project keeps to it. Work on an existing artifact
 * without a project uses the artifact's own. An artifact the principal may not
 * see falls back to the project a request without one gets, where the lookup
 * that follows answers exactly as it does for an artifact that does not exist.
 */
export function makeProjectSelection(
  projects: ProjectManagementService["Service"],
  visibility: Pick<ArtifactVisibilityService["Service"], "findProjectOf">,
) {
  const named = Effect.fnUntraced(function*(
    {artifactId, principal, projectId}: ArtifactLocator,
  ) {
    return projectId ?? (yield* visibility.findProjectOf(principal, artifactId));
  });

  return {
    /** The project of an artifact to read or manage, archived or not. */
    ofArtifact: Effect.fn("ProjectSelection.ofArtifact")(
      function*(locator: ArtifactLocator) {
        const projectId = yield* named(locator);
        return projectId === null
          ? yield* projects.resolveOmittedProject(locator.principal)
          : yield* projects.getProject({principal: locator.principal, projectId});
      },
    ),
    /** The project of an artifact to add to; an archived one is refused. */
    ofArtifactForWork: Effect.fn("ProjectSelection.ofArtifactForWork")(
      function*(locator: ArtifactLocator) {
        const projectId = yield* named(locator);
        return projectId === null
          ? yield* projects.resolveOmittedProject(locator.principal)
          : yield* projects.resolveActiveProject({principal: locator.principal, projectId});
      },
    ),
    /** The project to list or to read by something other than an artifact. */
    toRead: Effect.fn("ProjectSelection.toRead")(
      function*(principal: Principal, projectId: string | null) {
        return projectId === null
          ? yield* projects.resolveOmittedProject(principal)
          : yield* projects.getProject({principal, projectId});
      },
    ),
  };
}
