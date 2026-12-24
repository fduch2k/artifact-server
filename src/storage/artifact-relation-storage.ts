import {z} from "zod";

import {artifactRelationKinds, type ArtifactRelation} from "../core/artifact-relations.js";
import {accessSettings} from "../core/model.js";
import {accessSettingSql} from "./restricted-access-storage.js";

/** One stored relation, joined with the artifact at its other end. */
export const artifactRelationRowSchema = z.object({
  accessSetting: z.enum([
    accessSettings.accountRequired,
    accessSettings.publicLink,
    accessSettings.restricted,
  ]),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  id: z.string(),
  kind: z.enum([artifactRelationKinds.continues, artifactRelationKinds.related]),
  name: z.string(),
  projectId: z.string(),
  sourceId: z.string(),
}).transform((row): ArtifactRelation => ({
  artifact: {
    accessSetting: row.accessSetting,
    archivedAt: row.archivedAt,
    id: row.id,
    name: row.name,
    projectId: row.projectId,
  },
  createdAt: row.createdAt,
  // "Continues" reads the other way round from the artifact it points to.
  relation: row.kind === artifactRelationKinds.continues && row.sourceId === row.id
    ? "continued_by"
    : row.kind,
}));

/** The relation two artifacts have now, whichever of them it was made from. */
export const activeRelationRowSchema = z.object({
  kind: z.enum([artifactRelationKinds.continues, artifactRelationKinds.related]),
  sourceId: z.string(),
});

/** Whether the stored relation already says what the caller asks for. */
export function sameRelation(
  current: z.infer<typeof activeRelationRowSchema> | null,
  wanted: {readonly artifactId: string; readonly kind: string | null},
): boolean {
  if (current === null) return wanted.kind === null;
  return current.kind === wanted.kind && (
    current.kind === artifactRelationKinds.related || current.sourceId === wanted.artifactId
  );
}

/** SQLite and D1 share one table definition. */
export const artifactRelationSqliteStatements = [
  `CREATE TABLE IF NOT EXISTS artifact_relations (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id),
    related_artifact_id TEXT NOT NULL REFERENCES artifacts(id),
    kind TEXT NOT NULL CHECK (kind IN ('continues', 'related')),
    created_by_principal_id TEXT NOT NULL,
    created_authorized_by_principal_id TEXT,
    created_at TEXT NOT NULL,
    removed_by_principal_id TEXT,
    removed_authorized_by_principal_id TEXT,
    removed_at TEXT,
    CHECK (artifact_id <> related_artifact_id),
    CHECK ((removed_at IS NULL) = (removed_by_principal_id IS NULL))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS artifact_relations_active_pair
    ON artifact_relations (
      min(artifact_id, related_artifact_id), max(artifact_id, related_artifact_id)
    ) WHERE removed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS artifact_relations_active_source
    ON artifact_relations (artifact_id) WHERE removed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS artifact_relations_active_target
    ON artifact_relations (related_artifact_id) WHERE removed_at IS NULL`,
] as const;

/** SQLite and D1: the relation two artifacts have now. Binds the pair twice, crossed. */
export const activeRelationSql = `SELECT kind, artifact_id AS sourceId
  FROM artifact_relations
  WHERE removed_at IS NULL AND (
    (artifact_id = ? AND related_artifact_id = ?) OR
    (related_artifact_id = ? AND artifact_id = ?)
  )`;

/** SQLite and D1: end it. Binds who, for whom, when, then the pair as above. */
export const endRelationSql = `UPDATE artifact_relations SET
    removed_by_principal_id = ?, removed_authorized_by_principal_id = ?, removed_at = ?
  WHERE removed_at IS NULL AND (
    (artifact_id = ? AND related_artifact_id = ?) OR
    (related_artifact_id = ? AND artifact_id = ?)
  )`;

/** SQLite and D1: record a new one, while both artifacts are still there. */
export const insertRelationSql = `INSERT INTO artifact_relations (
    id, artifact_id, related_artifact_id, kind,
    created_by_principal_id, created_authorized_by_principal_id, created_at
  ) SELECT lower(hex(randomblob(16))), source.id, target.id, ?, ?, ?, ?
  FROM artifacts source JOIN artifacts target ON target.id = ?
  WHERE source.id = ? AND source.deleted_at IS NULL AND target.deleted_at IS NULL`;

/**
 * SQLite and D1: the other ends of an artifact's relations. The caller adds the
 * restricted-access rule for `other`. Binds the artifact three times.
 */
export const relatedArtifactsSql = `SELECT other.id, other.name,
    other.project_id AS projectId, other.archived_at AS archivedAt,
    ${accessSettingSql("other")} AS accessSetting,
    relation.kind, relation.artifact_id AS sourceId, relation.created_at AS createdAt
  FROM artifact_relations relation
  JOIN artifacts other ON other.id = CASE
    WHEN relation.artifact_id = ? THEN relation.related_artifact_id
    ELSE relation.artifact_id END
  WHERE relation.removed_at IS NULL AND other.deleted_at IS NULL
    AND (relation.artifact_id = ? OR relation.related_artifact_id = ?)`;
