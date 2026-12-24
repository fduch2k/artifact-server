import {ArtifactMoveRefused} from "../core/errors.js";

/**
 * Tables whose rows carry both an artifact and its project, in the order a
 * move rewrites them. Comment replies follow their thread and are not here.
 * Staged uploads stay where they were made: an upload is not the artifact's.
 */
export const artifactProjectTables = [
  "versions",
  "actions",
  "idempotency_records",
  "content_bootstraps",
  "content_sessions",
  "comment_threads",
  "artifact_grants",
  "git_history_repositories",
  "git_history_jobs",
  "git_history_mappings",
] as const;

/** Of those, the ones that keep a retry key unique within a project. */
export const artifactKeyedTables = [
  "actions",
  "idempotency_records",
  "comment_threads",
] as const;

/** An agent still holds comments of the artifact in one of these states. */
export const activeDispatchStatesSql = "('queued', 'claimed', 'delivered')";

/** The refusal for an artifact whose comments an agent is working on. */
export function heldByAgent(): ArtifactMoveRefused {
  return new ArtifactMoveRefused({
    message:
      "An agent is working on comments of this artifact. Wait for it to finish or cancel the request, then move the artifact.",
  });
}

/** The refusal for a move into, out of, or within the reach of Git history. */
export function coveredByGitHistory(): ArtifactMoveRefused {
  return new ArtifactMoveRefused({
    message:
      "Git history is on for this artifact or for one of the two projects, and a repository cannot change projects.",
  });
}
