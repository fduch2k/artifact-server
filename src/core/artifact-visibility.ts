import {Effect} from "effect";

import {AuthorizationDenied} from "./errors.js";
import {
  isHumanAdministrator,
  membershipRoles,
  principalKinds,
  type MembershipRole,
  type Principal,
} from "./identity.js";
import {
  memberStatuses,
  type MemberStatus,
} from "./installation-identity.js";
import {accessSettings, type ArtifactRecord} from "./model.js";
import type {RestrictedArtifactScope} from "./ports.js";

/**
 * The artifact visibility rule (decision 0035).
 *
 * Only `restricted` narrows who sees an artifact. A restricted artifact is
 * visible to its owner and the members it is shared with, through any of their
 * own credentials, and to installation administrators acting directly. Nobody
 * else sees it: not other members, not service principals, not anonymous
 * readers, and not derived copies such as the Git history mirror. Every other
 * access setting leaves the decision to the ordinary capability checks.
 *
 * These functions are the only place the rule is written down. The application
 * gate in `src/application/artifact-visibility.ts` applies them to every
 * artifact read; storage applies {@link restrictedArtifactScope} to listings.
 */
export type VisibilityFacts = Pick<
  ArtifactRecord,
  "accessSetting" | "grantedPrincipalIds" | "ownerPrincipalId"
>;

/** Report whether one authenticated principal may see an artifact at all. */
export function canSeeArtifact(
  principal: Principal,
  artifact: VisibilityFacts,
): boolean {
  if (artifact.accessSetting !== accessSettings.restricted) return true;
  return isHumanAdministrator(principal) || ownsArtifact(principal, artifact) ||
    isGrantedArtifact(principal, artifact);
}

/**
 * Refuse a change to a restricted artifact by anyone but its owner or an
 * administrator. Members it is shared with may read and comment, not change it.
 */
export function requireArtifactChangeable(
  principal: Principal,
  artifact: Pick<ArtifactRecord, "accessSetting" | "ownerPrincipalId">,
): Effect.Effect<void, AuthorizationDenied> {
  return artifact.accessSetting !== accessSettings.restricted ||
      mayChangeRestriction(principal, artifact)
    ? Effect.void
    : Effect.fail(new AuthorizationDenied({
      message: "Only the owner or an administrator can change this artifact.",
    }));
}

/**
 * Report whether a principal may move an artifact to or from `restricted` and
 * choose the members it is shared with.
 */
export function mayChangeRestriction(
  principal: Principal,
  artifact: Pick<ArtifactRecord, "ownerPrincipalId">,
): boolean {
  return isHumanAdministrator(principal) || ownsArtifact(principal, artifact);
}

/** The restricted artifacts one principal may list. */
export function restrictedArtifactScope(
  principal: Principal,
): RestrictedArtifactScope {
  if (isHumanAdministrator(principal)) return {kind: "all"};
  if (principal.kind === principalKinds.human) {
    return {kind: "member", principalId: principal.id};
  }
  return {kind: "none"};
}

/** What the member directory knows about the holder of a content session. */
export interface ContentHolder {
  readonly principalId: string;
  /** The holder's current membership, or null when it is not a member. */
  readonly membership: {
    readonly role: MembershipRole;
    readonly status: MemberStatus;
  } | null;
}

/**
 * Report whether the holder of an already-issued content session, preview
 * lease, or live session may still read an artifact's bytes.
 *
 * A session outlives the request that created it, so a restricted artifact is
 * re-checked against the holder's current membership on every read: the owner
 * or a member it is shared with while still active, or a currently active
 * administrator. Sessions held by anyone else, including a deactivated owner
 * and a member whose access was withdrawn, stop serving.
 */
export function mayHoldContentSession(
  holder: ContentHolder,
  artifact: VisibilityFacts,
): boolean {
  if (artifact.accessSetting !== accessSettings.restricted) return true;
  // Service principals and installation tokens have no membership and never
  // see a restricted artifact, matching canSeeArtifact.
  if (holder.membership === null) return false;
  if (holder.membership.status !== memberStatuses.active) return false;
  return artifact.ownerPrincipalId === holder.principalId ||
    artifact.grantedPrincipalIds.includes(holder.principalId) ||
    holder.membership.role === membershipRoles.administrator;
}

/**
 * Report whether a derived copy outside Artifact Server, such as the Git
 * history mirror, may hold an artifact's bytes. A restricted artifact never
 * leaves the server through a derived copy.
 */
export function mayLeaveServer(artifact: VisibilityFacts): boolean {
  return artifact.accessSetting !== accessSettings.restricted;
}

/** Report whether a person, directly or through their own key, owns an artifact. */
export function ownsArtifact(
  principal: Principal,
  artifact: Pick<ArtifactRecord, "ownerPrincipalId">,
): boolean {
  // A member-bound API key carries the member's id, so it counts as the owner.
  return principal.kind === principalKinds.human &&
    artifact.ownerPrincipalId !== null &&
    artifact.ownerPrincipalId === principal.id;
}

function isGrantedArtifact(
  principal: Principal,
  artifact: Pick<ArtifactRecord, "grantedPrincipalIds">,
): boolean {
  // Grants name members, so a member-bound API key shares its member's grants.
  return principal.kind === principalKinds.human &&
    artifact.grantedPrincipalIds.includes(principal.id);
}
