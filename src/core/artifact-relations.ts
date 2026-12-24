import type {AccessSetting} from "./model.js";

/** What somebody may say about two artifacts. */
export const artifactRelationKinds = {
  /** The artifact goes on from the other one, which stays as it was. */
  continues: "continues",
  /** The two belong together, and neither comes first. */
  related: "related",
} as const;

export type ArtifactRelationKind =
  (typeof artifactRelationKinds)[keyof typeof artifactRelationKinds];

/** A relation as read from one of its two artifacts. */
export type ArtifactRelationView = ArtifactRelationKind | "continued_by";

/** The other artifact of a relation, as far as the reader may see it. */
export interface RelatedArtifact {
  readonly accessSetting: AccessSetting;
  readonly archivedAt: string | null;
  readonly id: string;
  readonly name: string;
  readonly projectId: string;
}

/** One relation of an artifact to another one the reader may see. */
export interface ArtifactRelation {
  readonly artifact: RelatedArtifact;
  readonly createdAt: string;
  readonly relation: ArtifactRelationView;
}
