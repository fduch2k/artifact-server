import { createHash } from "node:crypto";

import { Context, DateTime, Effect, Layer } from "effect";

import {makeProjectSelection} from "./artifact-project.js";
import type { ApplicationClock } from "./application-clock.js";
import {
  type AuthorizationOperations,
  AuthorizationService,
} from "./authorization.js";
import { parseIdempotencyKey } from "./idempotency-key.js";
import {
  normalizeArtifactSearchText,
  normalizeArtifactTag,
  parseArtifactTags,
} from "./artifact-tags.js";
import {
  type ProjectManagementFailure,
  ProjectManagementService,
} from "./project-management.js";
import { InstallationAccessService } from "./installation-access.js";
import {
  type ArtifactViewerDirectory,
  ArtifactVisibilityService,
  type VisibleArtifact,
} from "./artifact-visibility.js";
import {
  type CatalogAnswer,
  type CatalogEntry,
  type CatalogProperty,
  type CatalogSort,
  searchCatalog,
} from "../core/catalog-search.js";
import type {ArtifactRelation, ArtifactRelationKind} from "../core/artifact-relations.js";
import {
  type ArtifactNotFound,
  type ArtifactMoveRefused,
  type ProjectArchived,
  type ArtifactMutationConflict,
  type ArtifactRepositoryFailure,
  AuthorizationDenied,
  type IdempotencyConflict,
  IdentityNotFound,
  type IdentityRepositoryFailure,
  InvalidArtifactRelation,
  type InvalidArtifactTags,
  type InvalidIdempotencyKey,
  InvalidPagination,
  VersionNotFound,
} from "../core/errors.js";
import {
  mayChangeRestriction,
  requireArtifactChangeable,
} from "../core/artifact-visibility.js";
import {
  isHumanAdministrator,
  type Principal,
} from "../core/identity.js";
import {memberStatuses} from "../core/installation-identity.js";
import {
  accessSettings,
  type AccessSetting,
  type ArtifactActionPage,
  type ArtifactDeletion,
  type ArtifactGrant,
  type ArtifactPage,
  type ArtifactRecord,
  type ProjectRecord,
  type ArtifactState,
  type ArtifactVersion,
  type PageCursor,
  type ReviewMode,
  type VersionRecord,
} from "../core/model.js";
import type {
  ArtifactGrantChange,
  ChangeArtifactAccessSetting,
  ChangeArtifactReviewMode,
  ChangeArtifactTags,
  DeleteArtifact,
  GrantArtifactAccess,
  ListArtifactActions,
  ListArtifactRelations,
  ListArtifacts,
  ListCatalogEntries,
  RestoreArtifactVersion,
  MoveArtifact,
  RevokeArtifactAccess,
  SetArtifactArchived,
  SetArtifactRelation,
  TransferArtifactOwnership,
} from "../core/ports.js";

const maximumPageSize = 100;

/** One artifact and the complete record for its current saved version. */
export interface ArtifactDetails {
  readonly artifact: ArtifactRecord;
  readonly current: ArtifactVersion;
}

/** One artifact and one exact saved version selected for a version-level action. */
export interface ArtifactVersionDetails {
  readonly artifact: ArtifactRecord;
  readonly saved: ArtifactVersion;
}

/** Input for reading one artifact through authenticated application policy. */
export interface ReadArtifactCommand {
  readonly artifactId: string;
  readonly principal: Principal;
  readonly projectId: string | null;
}

/** Input for reading one exact saved version. */
export interface ReadArtifactVersionCommand extends ReadArtifactCommand {
  readonly versionId: string;
}

/** Input for restoring one existing saved version as the current version. */
export interface RestoreArtifactVersionCommand extends ReadArtifactVersionCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
}

/** Input for changing one artifact's read setting. */
export interface ChangeArtifactAccessCommand extends ReadArtifactCommand {
  readonly accessSetting: AccessSetting;
  /** The audience the caller saw when choosing an access change. */
  readonly expectedAccessSetting?: AccessSetting | undefined;
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
}

/** Input for handing one artifact to another active member. */
export interface TransferArtifactOwnershipCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
  /** The member who becomes the owner. */
  readonly ownerPrincipalId: string;
}

/** Input for changing the artifact's initial HTML review mode. */
export interface ChangeArtifactReviewModeCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
  readonly reviewMode: ReviewMode;
}

/** Input for replacing one artifact's complete tag set. */
export interface ChangeArtifactTagsCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
  readonly tags: readonly string[];
}

/** Input for listing active artifacts visible to one principal. */
export interface ListArtifactsCommand {
  readonly archived?: "exclude" | "include";
  readonly comments?: "all" | "with" | "without";
  readonly cursor: PageCursor | null;
  readonly limit: number;
  readonly principal: Principal;
  readonly projectId: string | null;
  readonly search: string | null;
  readonly sort?: "comments" | "newest";
  readonly tags: readonly string[];
}

/** Input for one catalog search over the artifacts the caller may see. */
export interface SearchCatalogCommand {
  readonly cursor: PageCursor | null;
  readonly limit: number;
  readonly principal: Principal;
  readonly projectId: string | null;
  readonly properties: readonly CatalogProperty[];
  readonly sort: CatalogSort;
  /** Every one of these tags must be on the artifact. */
  readonly tags: readonly string[];
  readonly text: string;
}

/** One page of a catalog search, with the choices that would narrow it. */
export interface CatalogPage extends ArtifactPage {
  readonly catalog: Omit<CatalogAnswer, "ids" | "next">;
}

/** Input for listing one artifact's attributed mutation history. */
export interface ListArtifactActionsCommand extends ReadArtifactCommand {
  readonly cursor: PageCursor | null;
  readonly limit: number;
}

/** Input for sharing one artifact with, or no longer with, one member. */
export interface ChangeArtifactGrantCommand extends ReadArtifactCommand {
  readonly idempotencyKey: string;
  readonly memberId: string;
}

/** Input for archiving one artifact or bringing it back. */
export interface SetArtifactArchivedCommand extends ReadArtifactCommand {
  readonly archived: boolean;
  readonly idempotencyKey: string;
}

/** Input for relating two artifacts, or with a null kind for separating them. */
export interface SetArtifactRelationCommand extends ReadArtifactCommand {
  readonly kind: ArtifactRelationKind | null;
  /** Named by id alone; it may be in another project. */
  readonly relatedArtifactId: string;
}

/** Input for moving artifacts, wherever they are, to one active project. */
export interface MoveArtifactsCommand {
  readonly artifactIds: readonly string[];
  readonly idempotencyKey: string;
  readonly principal: Principal;
  readonly targetProjectId: string;
}

/** What became of one artifact in a move: each one moves whole or stays. */
export type ArtifactMoveResult =
  | {readonly artifact: ArtifactRecord; readonly artifactId: string; readonly status: "moved"}
  | {
    readonly artifactId: string;
    readonly failure: ArtifactManagementFailure;
    readonly status: "refused";
  };

/** One member an artifact is shared with, as its owner or an administrator sees them. */
export interface SharedMember {
  /** Null when the member is no longer active; the grant stays until revoked. */
  readonly displayName: string | null;
  readonly email: string | null;
  readonly grantedAt: string;
  readonly grantedByPrincipalId: string;
  readonly principalId: string;
}

/** Input for atomically tombstoning one artifact. */
export interface DeleteArtifactCommand extends ReadArtifactCommand {
  readonly expectedCurrentVersionId: string;
  readonly idempotencyKey: string;
}

/**
 * Repository capabilities required by artifact management. Artifact reads are
 * not here: they come from {@link ArtifactVisibilityService}.
 */
export interface ArtifactManagementRepository {
  readonly changeReviewMode: (
    command: ChangeArtifactReviewMode,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  readonly changeAccessSetting: (
    command: ChangeArtifactAccessSetting,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  readonly changeTags: (
    command: ChangeArtifactTags,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  readonly deleteArtifact: (
    command: DeleteArtifact,
  ) => Effect.Effect<
    ArtifactDeletion,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
  /** History is read only for an artifact that passed the visibility gate. */
  readonly listArtifactActions: (
    artifact: VisibleArtifact,
    command: Omit<ListArtifactActions, "artifactId" | "projectId">,
  ) => Effect.Effect<ArtifactActionPage, ArtifactRepositoryFailure>;
  readonly listArtifacts: (
    command: ListArtifacts,
  ) => Effect.Effect<ArtifactPage, ArtifactRepositoryFailure>;
  readonly listCatalogEntries: (
    command: ListCatalogEntries,
  ) => Effect.Effect<readonly CatalogEntry[], ArtifactRepositoryFailure>;
  readonly restoreVersion: (
    command: RestoreArtifactVersion,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | VersionNotFound
    | ArtifactRepositoryFailure
  >;
  readonly grantArtifactAccess: (
    command: GrantArtifactAccess,
  ) => Effect.Effect<
    ArtifactGrantChange,
    ArtifactNotFound | IdempotencyConflict | ArtifactRepositoryFailure
  >;
  readonly revokeArtifactAccess: (
    command: RevokeArtifactAccess,
  ) => Effect.Effect<
    ArtifactGrantChange,
    ArtifactNotFound | IdempotencyConflict | ArtifactRepositoryFailure
  >;
  readonly setArtifactArchived: (
    command: SetArtifactArchived,
  ) => Effect.Effect<
    ArtifactRecord,
    ArtifactNotFound | IdempotencyConflict | ArtifactRepositoryFailure
  >;
  readonly setArtifactRelation: (
    command: SetArtifactRelation,
  ) => Effect.Effect<
    boolean,
    ArtifactMutationConflict | ArtifactNotFound | ArtifactRepositoryFailure
  >;
  readonly listArtifactRelations: (
    command: ListArtifactRelations,
  ) => Effect.Effect<readonly ArtifactRelation[], ArtifactRepositoryFailure>;
  readonly moveArtifact: (
    command: MoveArtifact,
  ) => Effect.Effect<
    ArtifactRecord,
    | ArtifactMoveRefused
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ProjectArchived
    | ArtifactRepositoryFailure
  >;
  readonly listArtifactGrants: (
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<readonly ArtifactGrant[], ArtifactNotFound | ArtifactRepositoryFailure>;
  readonly transferOwnership: (
    command: TransferArtifactOwnership,
  ) => Effect.Effect<
    ArtifactState,
    | ArtifactMutationConflict
    | ArtifactNotFound
    | IdempotencyConflict
    | ArtifactRepositoryFailure
  >;
}

/** Dependencies used to construct artifact management operations. */
export interface ArtifactManagementDependencies {
  readonly clock: ApplicationClock;
  /** Who may receive an artifact: only an active member can own one. */
  readonly members: ArtifactViewerDirectory;
  readonly repository: ArtifactManagementRepository;
}

/** Expected failures produced by artifact management. */
export type ArtifactManagementFailure =
  | ArtifactNotFound
  | VersionNotFound
  | ArtifactMoveRefused
  | ArtifactMutationConflict
  | IdempotencyConflict
  | InvalidIdempotencyKey
  | InvalidArtifactRelation
  | InvalidArtifactTags
  | InvalidPagination
  | AuthorizationDenied
  | ArtifactRepositoryFailure
  | IdentityNotFound
  | IdentityRepositoryFailure
  | ProjectManagementFailure;

interface ArtifactManagementOperations {
  /** The artifact's relations to artifacts the caller may see. */
  readonly listRelations: (
    command: ReadArtifactCommand,
  ) => Effect.Effect<readonly ArtifactRelation[], ArtifactManagementFailure>;
  /** Relate two artifacts or separate them, and read what is left. */
  readonly setRelation: (
    command: SetArtifactRelationCommand,
  ) => Effect.Effect<readonly ArtifactRelation[], ArtifactManagementFailure>;
  readonly setArchived: (
    command: SetArtifactArchivedCommand,
  ) => Effect.Effect<ArtifactRecord, ArtifactManagementFailure>;
  readonly moveArtifacts: (
    command: MoveArtifactsCommand,
  ) => Effect.Effect<readonly ArtifactMoveResult[], ArtifactManagementFailure>;
  readonly changeReviewMode: (
    command: ChangeArtifactReviewModeCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly changeAccess: (
    command: ChangeArtifactAccessCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly makePublicLinkPrivate: (
    command: Omit<ChangeArtifactAccessCommand, "accessSetting" | "expectedAccessSetting">,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly changeTags: (
    command: ChangeArtifactTagsCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  readonly deleteArtifact: (
    command: DeleteArtifactCommand,
  ) => Effect.Effect<ArtifactDeletion, ArtifactManagementFailure>;
  readonly getArtifact: (
    command: ReadArtifactCommand,
  ) => Effect.Effect<ArtifactDetails, ArtifactManagementFailure>;
  readonly getVersion: (
    command: ReadArtifactVersionCommand,
  ) => Effect.Effect<ArtifactVersion, ArtifactManagementFailure>;
  readonly getVersionDetails: (
    command: ReadArtifactVersionCommand,
  ) => Effect.Effect<ArtifactVersionDetails, ArtifactManagementFailure>;
  readonly listVersions: (
    command: ReadArtifactCommand,
  ) => Effect.Effect<readonly VersionRecord[], ArtifactManagementFailure>;
  readonly listArtifactActions: (
    command: ListArtifactActionsCommand,
  ) => Effect.Effect<ArtifactActionPage, ArtifactManagementFailure>;
  readonly listArtifacts: (
    command: ListArtifactsCommand,
  ) => Effect.Effect<ArtifactPage, ArtifactManagementFailure>;
  /** Find artifacts by words, tags, and properties, and count what narrows them. */
  readonly searchCatalog: (
    command: SearchCatalogCommand,
  ) => Effect.Effect<CatalogPage, ArtifactManagementFailure>;
  readonly restoreVersion: (
    command: RestoreArtifactVersionCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
  /** Share an artifact with one more active member; repeating it changes nothing. */
  readonly grantAccess: (
    command: ChangeArtifactGrantCommand,
  ) => Effect.Effect<ArtifactGrantChange, ArtifactManagementFailure>;
  /** Stop sharing an artifact with one member; repeating it changes nothing. */
  readonly revokeAccess: (
    command: ChangeArtifactGrantCommand,
  ) => Effect.Effect<ArtifactGrantChange, ArtifactManagementFailure>;
  /** The members an artifact is shared with, for its owner or an administrator. */
  readonly listSharedMembers: (
    command: ReadArtifactCommand,
  ) => Effect.Effect<readonly SharedMember[], ArtifactManagementFailure>;
  readonly transferOwnership: (
    command: TransferArtifactOwnershipCommand,
  ) => Effect.Effect<ArtifactState, ArtifactManagementFailure>;
}

/** Reads and mutates artifact metadata without changing committed versions. */
export class ArtifactManagementService extends Context.Service<
  ArtifactManagementService,
  ArtifactManagementOperations
>()("artifact-server/application/ArtifactManagementService") {
  /** Construct artifact management from deployment-neutral persistence. */
  static readonly layer = (
    dependencies: ArtifactManagementDependencies,
  ): Layer.Layer<
    ArtifactManagementService,
    never,
    | ArtifactVisibilityService
    | AuthorizationService
    | InstallationAccessService
    | ProjectManagementService
  > =>
    Layer.effect(
      ArtifactManagementService,
      Effect.gen(function*() {
        const authorization = yield* AuthorizationService;
        const members = yield* InstallationAccessService;
        const projects = yield* ProjectManagementService;
        const visibility = yield* ArtifactVisibilityService;
        return makeArtifactManagementService(
          dependencies,
          authorization,
          members,
          projects,
          visibility,
        );
      }),
    );
}

function normalizeArtifactSearch(candidate: string | null): string | null {
  if (candidate === null) return null;
  const normalized = normalizeArtifactTag(candidate);
  return normalized === "" ? null : normalized;
}

function makeArtifactManagementService(
  dependencies: ArtifactManagementDependencies,
  authorization: AuthorizationOperations,
  members: InstallationAccessService["Service"],
  projects: ProjectManagementService["Service"],
  visibility: ArtifactVisibilityService["Service"],
): ArtifactManagementOperations {
  const selectProject = makeProjectSelection(projects, visibility);

  const requirePageSize = Effect.fn("ArtifactManagementService.requirePageSize")(
    function*(limit: number) {
      if (Number.isInteger(limit) && limit >= 1 && limit <= maximumPageSize) {
        return limit;
      }
      return yield* new InvalidPagination({
        message: `A page must contain between 1 and ${maximumPageSize} records.`,
      });
    },
  );

  const requireVersion = Effect.fn("ArtifactManagementService.requireVersion")(
    function*(
      artifact: VisibleArtifact,
      versionId: string,
    ): Effect.fn.Return<ArtifactVersion, VersionNotFound | ArtifactRepositoryFailure> {
      const version = yield* visibility.findVersionOf(artifact, versionId);
      if (version !== null) return version;
      return yield* new VersionNotFound({
        message: "The saved version does not exist on this artifact.",
      });
    },
  );

  const getArtifact = Effect.fn("ArtifactManagementService.getArtifact")(
    function*(command: ReadArtifactCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactRead(command.principal);
      const current = yield* requireVersion(artifact, artifact.currentVersionId);
      return {artifact, current};
    },
  );

  const getVersionDetails = Effect.fn("ArtifactManagementService.getVersionDetails")(
    function*(command: ReadArtifactVersionCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const {artifact, saved: version} = yield* visibility.findVersion(
        command.principal,
        project.id,
        command.artifactId,
        command.versionId,
      );
      yield* authorization.requireArtifactRead(command.principal);
      if (version === null) {
        return yield* new VersionNotFound({
          message: "The saved version does not exist on this artifact.",
        });
      }
      return {artifact, saved: version};
    },
  );

  const getVersion = Effect.fn("ArtifactManagementService.getVersion")(
    function*(command: ReadArtifactVersionCommand) {
      const details = yield* getVersionDetails(command);
      return details.saved;
    },
  );

  const listVersions = Effect.fn("ArtifactManagementService.listVersions")(
    function*(command: ReadArtifactCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const {versions} = yield* visibility.listVersions(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactRead(command.principal);
      return versions;
    },
  );

  const listArtifacts = Effect.fn("ArtifactManagementService.listArtifacts")(
    function*(command: ListArtifactsCommand) {
      const limit = yield* requirePageSize(command.limit);
      const comments = command.comments ?? "all";
      const sort = command.sort ?? "newest";
      if (sort === "comments" && command.cursor !== null && command.cursor.rank === undefined) {
        return yield* new InvalidPagination({
          message: "The artifact page cursor does not match the selected sort.",
        });
      }
      yield* authorization.requireArtifactListing(command.principal);
      const tags = yield* parseArtifactTags(command.tags);
      const search = normalizeArtifactSearch(command.search);
      const project = yield* selectProject.toRead(command.principal, command.projectId);
      return yield* dependencies.repository.listArtifacts({
        archived: command.archived ?? "exclude",
        comments,
        cursor: command.cursor,
        limit,
        projectId: project.id,
        restrictedScope: visibility.listingScope(command.principal),
        search,
        sort,
        tags,
      });
    },
  );

  const searchCatalogPage = Effect.fn("ArtifactManagementService.searchCatalog")(
    function*(command: SearchCatalogCommand) {
      const limit = yield* requirePageSize(command.limit);
      const {cursor} = command;
      if (cursor !== null && cursor.rank === undefined) {
        return yield* new InvalidPagination({
          message: "The artifact page cursor does not belong to a catalog search.",
        });
      }
      yield* authorization.requireArtifactListing(command.principal);
      const tags = yield* parseArtifactTags(command.tags);
      const project = yield* selectProject.toRead(command.principal, command.projectId);
      const restrictedScope = visibility.listingScope(command.principal);
      const entries = yield* dependencies.repository.listCatalogEntries({
        projectId: project.id,
        restrictedScope,
      });
      const {ids, next, ...catalog} = searchCatalog(
        entries,
        {
          properties: command.properties,
          sort: command.sort,
          tags,
          text: normalizeArtifactSearchText(command.text),
          viewerPrincipalId: command.principal.id,
        },
        cursor === null
          ? null
          : {at: cursor.createdAt, id: cursor.id, rank: cursor.rank ?? 0},
        limit,
      );
      const {items} = ids.length === 0
        ? {items: []}
        : yield* dependencies.repository.listArtifacts({
          archived: "include",
          comments: "all",
          cursor: null,
          ids,
          limit: ids.length,
          projectId: project.id,
          restrictedScope,
          sort: "newest",
          tags: [],
        });
      const byId = new Map(items.map((item) => [item.id, item]));
      return {
        catalog,
        // An artifact deleted between the two reads is left out of the page.
        items: ids.flatMap((id) => byId.get(id) ?? []),
        nextCursor: next === null
          ? null
          : {createdAt: next.at, id: next.id, rank: next.rank},
      };
    },
  );

  const listArtifactActions = Effect.fn(
    "ArtifactManagementService.listArtifactActions",
  )(function*(command: ListArtifactActionsCommand) {
    const limit = yield* requirePageSize(command.limit);
    const project = yield* selectProject.ofArtifact(command);
    const artifact = yield* visibility.requireArtifactIncludingDeleted(
      command.principal,
      project.id,
      command.artifactId,
    );
    yield* authorization.requireArtifactManagement(command.principal, artifact);
    yield* requireArtifactChangeable(command.principal, artifact);
    return yield* dependencies.repository.listArtifactActions(artifact, {
      cursor: command.cursor,
      limit,
    });
  });

  const restoreVersion = Effect.fn("ArtifactManagementService.restoreVersion")(
    function*(command: RestoreArtifactVersionCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      yield* requireArtifactChangeable(command.principal, artifact);
      yield* requireVersion(artifact, command.versionId);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.restoreVersion({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "restore",
          principalId: command.principal.id,
          projectId: project.id,
          value: command.versionId,
        }),
        principalId: command.principal.id,
        projectId: project.id,
        versionId: command.versionId,
      });
    },
  );

  const changeAccess = Effect.fn("ArtifactManagementService.changeAccess")(
    function*(
      command: ChangeArtifactAccessCommand,
      requiredAccessSetting = command.expectedAccessSetting,
    ) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      // Only the owner or an administrator moves an artifact to or from restricted.
      if (
        (artifact.accessSetting === accessSettings.restricted ||
          command.expectedAccessSetting === accessSettings.restricted ||
          command.accessSetting === accessSettings.restricted) &&
        !mayChangeRestriction(command.principal, artifact)
      ) {
        return yield* new AuthorizationDenied({
          message: "Only the owner or an administrator can change who sees this artifact.",
        });
      }
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.changeAccessSetting({
        accessSetting: command.accessSetting,
        expectedAccessSetting: requiredAccessSetting ?? artifact.accessSetting,
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "change_access",
          expectedAccessSetting: command.expectedAccessSetting,
          principalId: command.principal.id,
          projectId: project.id,
          value: command.accessSetting,
        }),
        principalId: command.principal.id,
        projectId: project.id,
      });
    },
  );

  const changeReviewMode = Effect.fn("ArtifactManagementService.changeReviewMode")(
    function*(command: ChangeArtifactReviewModeCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      yield* requireArtifactChangeable(command.principal, artifact);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.changeReviewMode({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "change_review_mode",
          principalId: command.principal.id,
          projectId: project.id,
          value: command.reviewMode,
        }),
        principalId: command.principal.id,
        projectId: project.id,
        reviewMode: command.reviewMode,
      });
    },
  );

  const changeTags = Effect.fn("ArtifactManagementService.changeTags")(
    function*(command: ChangeArtifactTagsCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      yield* requireArtifactChangeable(command.principal, artifact);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const tags = yield* parseArtifactTags(command.tags);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.changeTags({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "change_tags",
          principalId: command.principal.id,
          projectId: project.id,
          value: JSON.stringify(tags),
        }),
        principalId: command.principal.id,
        projectId: project.id,
        tags,
      });
    },
  );

  const deleteArtifact = Effect.fn("ArtifactManagementService.deleteArtifact")(
    function*(command: DeleteArtifactCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifactIncludingDeleted(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      yield* requireArtifactChangeable(command.principal, artifact);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.deleteArtifact({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        idempotencyKey,
        inputDigest: managementInputDigest({
          artifactId: artifact.id,
          expectedCurrentVersionId: command.expectedCurrentVersionId,
          operation: "delete",
          principalId: command.principal.id,
          projectId: project.id,
          value: artifact.id,
        }),
        principalId: command.principal.id,
        projectId: project.id,
      });
    },
  );

  // Choosing who sees an artifact is the owner's or an administrator's call,
  // through a person's own session or a key with the management capability.
  const requireSharingAuthority = Effect.fn(
    "ArtifactManagementService.requireSharingAuthority",
  )(function*(principal: Principal, artifact: ArtifactRecord) {
    yield* authorization.requireArtifactManagement(principal, artifact);
    if (mayChangeRestriction(principal, artifact)) return;
    yield* Effect.fail(new AuthorizationDenied({
      message: "Only the owner or an administrator can change who sees this artifact.",
    }));
  });

  const grantAccess = Effect.fn("ArtifactManagementService.grantAccess")(
    function*(command: ChangeArtifactGrantCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* requireSharingAuthority(command.principal, artifact);
      const member = yield* members.findActiveMember(command.memberId);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      // The owner already sees the artifact; a grant would only clutter the list.
      if (member.id === artifact.ownerPrincipalId) return {changed: false};
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.grantArtifactAccess({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        idempotencyKey,
        memberId: member.id,
        principalId: command.principal.id,
        projectId: project.id,
      });
    },
  );

  const revokeAccess = Effect.fn("ArtifactManagementService.revokeAccess")(
    function*(command: ChangeArtifactGrantCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* requireSharingAuthority(command.principal, artifact);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      // A deactivated member can still be removed, so no membership check here.
      return yield* dependencies.repository.revokeArtifactAccess({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        idempotencyKey,
        memberId: command.memberId,
        principalId: command.principal.id,
        projectId: project.id,
      });
    },
  );

  const setArchived = Effect.fn("ArtifactManagementService.setArchived")(
    function*(command: SetArtifactArchivedCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      yield* requireArtifactChangeable(command.principal, artifact);
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.setArtifactArchived({
        archived: command.archived,
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        idempotencyKey,
        principalId: command.principal.id,
        projectId: project.id,
      });
    },
  );

  const moveArtifact = Effect.fn("ArtifactManagementService.moveArtifact")(
    function*(
      command: ReadArtifactCommand & {readonly idempotencyKey: string},
      target: ProjectRecord,
    ) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      yield* requireArtifactChangeable(command.principal, artifact);
      const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
      return yield* dependencies.repository.moveArtifact({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt,
        // One request may move several artifacts; each records its own action.
        idempotencyKey: `${command.idempotencyKey}:${artifact.id}`,
        principalId: command.principal.id,
        projectId: project.id,
        targetProjectId: target.id,
      });
    },
  );

  const moveArtifacts = Effect.fn("ArtifactManagementService.moveArtifacts")(
    function*(command: MoveArtifactsCommand) {
      const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
      const target = yield* projects.resolveActiveProject({
        principal: command.principal,
        projectId: command.targetProjectId,
      });
      return yield* Effect.forEach(command.artifactIds, (artifactId) =>
        moveArtifact(
          {artifactId, idempotencyKey, principal: command.principal, projectId: null},
          target,
        ).pipe(Effect.match({
          onFailure: (failure): ArtifactMoveResult => ({artifactId, failure, status: "refused"}),
          onSuccess: (artifact): ArtifactMoveResult => ({artifact, artifactId, status: "moved"}),
        })));
    },
  );

  const listRelations = Effect.fn("ArtifactManagementService.listRelations")(
    function*(command: ReadArtifactCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      return yield* dependencies.repository.listArtifactRelations({
        artifactId: artifact.id,
        restrictedScope: visibility.listingScope(command.principal),
      });
    },
  );

  const setRelation = Effect.fn("ArtifactManagementService.setRelation")(
    function*(command: SetArtifactRelationCommand) {
      const project = yield* selectProject.ofArtifact(command);
      const artifact = yield* visibility.requireArtifact(
        command.principal,
        project.id,
        command.artifactId,
      );
      yield* authorization.requireArtifactManagement(command.principal, artifact);
      yield* requireArtifactChangeable(command.principal, artifact);
      if (command.relatedArtifactId === artifact.id) {
        return yield* new InvalidArtifactRelation({
          message: "An artifact cannot be related to itself.",
        });
      }
      // Seeing the other artifact is enough, and one the caller may not see
      // answers exactly as one that does not exist.
      const other = {
        artifactId: command.relatedArtifactId,
        principal: command.principal,
        projectId: null,
      };
      const relatedProject = yield* selectProject.ofArtifact(other);
      const related = yield* visibility.requireArtifact(
        command.principal,
        relatedProject.id,
        command.relatedArtifactId,
      );
      yield* dependencies.repository.setArtifactRelation({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        createdAt: DateTime.formatIso(yield* dependencies.clock.now),
        kind: command.kind,
        principalId: command.principal.id,
        relatedArtifactId: related.id,
      });
      return yield* dependencies.repository.listArtifactRelations({
        artifactId: artifact.id,
        restrictedScope: visibility.listingScope(command.principal),
      });
    },
  );

  const listSharedMembers = Effect.fn(
    "ArtifactManagementService.listSharedMembers",
  )(function*(command: ReadArtifactCommand) {
    const project = yield* selectProject.ofArtifact(command);
    const artifact = yield* visibility.requireArtifact(
      command.principal,
      project.id,
      command.artifactId,
    );
    yield* requireSharingAuthority(command.principal, artifact);
    const [grants, directory] = yield* Effect.all([
      dependencies.repository.listArtifactGrants(project.id, artifact.id),
      members.listMemberDirectory(command.principal),
    ]);
    const activeMembers = new Map(directory.map((entry) => [entry.id, entry]));
    return grants.map((grant): SharedMember => {
      const member = activeMembers.get(grant.principalId);
      return {
        displayName: member?.displayName ?? null,
        email: member?.email ?? null,
        grantedAt: grant.grantedAt,
        grantedByPrincipalId: grant.grantedByPrincipalId,
        principalId: grant.principalId,
      };
    });
  });

  const transferOwnership = Effect.fn(
    "ArtifactManagementService.transferOwnership",
  )(function*(command: TransferArtifactOwnershipCommand) {
    const project = yield* selectProject.ofArtifact(command);
    const artifact = yield* visibility.requireArtifact(
      command.principal,
      project.id,
      command.artifactId,
    );
    // Ownership decides who sees a restricted artifact, so only an
    // administrator moves it, for example when the owner leaves.
    if (!isHumanAdministrator(command.principal)) {
      return yield* new AuthorizationDenied({
        message: "Only an administrator can change who owns an artifact.",
      });
    }
    const membership = yield* dependencies.members.findMembership(
      command.ownerPrincipalId,
    );
    if (membership === null || membership.status !== memberStatuses.active) {
      return yield* new IdentityNotFound({
        message: "The new owner must be an active member of this installation.",
      });
    }
    const idempotencyKey = yield* parseIdempotencyKey(command.idempotencyKey);
    const createdAt = DateTime.formatIso(yield* dependencies.clock.now);
    return yield* dependencies.repository.transferOwnership({
      artifactId: artifact.id,
      authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
      createdAt,
      expectedCurrentVersionId: command.expectedCurrentVersionId,
      idempotencyKey,
      inputDigest: managementInputDigest({
        artifactId: artifact.id,
        expectedCurrentVersionId: command.expectedCurrentVersionId,
        operation: "transfer_ownership",
        principalId: command.principal.id,
        projectId: project.id,
        value: command.ownerPrincipalId,
      }),
      ownerPrincipalId: command.ownerPrincipalId,
      principalId: command.principal.id,
      projectId: project.id,
    });
  });

  return ArtifactManagementService.of({
    changeAccess,
    changeReviewMode,
    changeTags,
    deleteArtifact,
    getArtifact,
    getVersion,
    getVersionDetails,
    grantAccess,
    listArtifactActions,
    listArtifacts,
    searchCatalog: searchCatalogPage,
    listRelations,
    listSharedMembers,
    listVersions,
    moveArtifacts,
    setArchived,
    setRelation,
    // Require a public link at write time. Keep that policy separate from the
    // caller’s input so a retry still matches its recorded digest after an upgrade.
    makePublicLinkPrivate: (command) => changeAccess(
      {...command, accessSetting: accessSettings.accountRequired},
      accessSettings.publicLink,
    ),
    restoreVersion,
    revokeAccess,
    transferOwnership,
  });
}

interface ManagementInputDigest {
  readonly artifactId: string;
  readonly expectedAccessSetting?: AccessSetting | undefined;
  readonly expectedCurrentVersionId: string;
  readonly operation:
    | "change_access"
    | "change_review_mode"
    | "change_tags"
    | "delete"
    | "restore"
    | "transfer_ownership";
  readonly principalId: string;
  readonly projectId: string;
  readonly value: string;
}

function managementInputDigest(input: ManagementInputDigest): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}
