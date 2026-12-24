import type {Artifact, Principal} from "@/api/client";

/**
 * The browser's copy of the server's ownership rules (decision 0035, in
 * `src/core/artifact-visibility.ts`). The server stays the authority; these
 * only decide which controls Review offers, so a control is never shown to
 * someone the server would refuse.
 */

/** An administrator acting directly, not through a delegated API key. */
export function isDirectAdministrator(principal: Principal): boolean {
  return principal.kind === "human"
    && principal.authorizedByPrincipalId === null
    && principal.membershipRole === "administrator";
}

/** A person, through any of their own credentials, who owns the artifact. */
export function ownsArtifact(
  principal: Principal,
  artifact: Pick<Artifact, "ownerPrincipalId">,
): boolean {
  return principal.kind === "human"
    && artifact.ownerPrincipalId !== null
    && artifact.ownerPrincipalId === principal.id;
}

/** Whether the principal may move the artifact to or from restricted. */
export function mayChangeRestriction(
  principal: Principal,
  artifact: Pick<Artifact, "ownerPrincipalId">,
): boolean {
  return isDirectAdministrator(principal) || ownsArtifact(principal, artifact);
}

/** Who can open a restricted artifact, phrased for the person reading it. */
export function restrictedAudience(
  principal: Principal,
  artifact: Pick<Artifact, "grantedPrincipalIds" | "ownerPrincipalId">,
): string {
  const owner = ownsArtifact(principal, artifact);
  const count = artifact.grantedPrincipalIds.length;
  const subject = owner ? "Only you" : "Only the owner";
  if (count === 0) return `${subject} and installation administrators`;
  const people = count === 1 ? "1 person" : `${count} people`;
  return `${subject}, ${people} ${owner ? "you" : "they"} chose, and installation administrators`;
}
