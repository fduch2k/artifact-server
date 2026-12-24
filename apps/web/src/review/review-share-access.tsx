import {useEffect, useState} from "react";

import {
  api,
  ApiError,
  type AccessSetting,
  type Artifact,
  type ArtifactDetails,
  type MemberDirectoryEntry,
  type Principal,
} from "@/api/client";
import {mayChangeRestriction, ownsArtifact} from "./artifact-ownership.ts";
import {SharePeoplePicker} from "./review-share-people.tsx";

/** What the editor offers: a stored setting, or restricted with chosen members. */
type AccessOption = AccessSetting | "selected_members";

interface AccessChoice {
  readonly versionId: string;
  readonly previous: AccessSetting;
  readonly previousMembers: readonly string[];
  readonly selected: AccessOption;
  readonly members: readonly string[];
}

function accessOptionOf(artifact: Artifact): AccessOption {
  return artifact.accessSetting === "restricted" && artifact.grantedPrincipalIds.length > 0
    ? "selected_members"
    : artifact.accessSetting;
}

function sameMembers(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((memberId) => right.includes(memberId));
}

/**
 * Settle who the artifact is shared with. Everyone is added before anyone is
 * removed, so a failure part-way never cuts off somebody who should keep access.
 */
async function applyMembers(artifact: Artifact, desired: readonly string[]): Promise<void> {
  const current = artifact.grantedPrincipalIds;
  await Promise.all(desired
    .filter((memberId) => !current.includes(memberId))
    .map((memberId) =>
      api.grantAccess(artifact.projectId, artifact.id, memberId, crypto.randomUUID())
    ));
  await Promise.all(current
    .filter((memberId) => !desired.includes(memberId))
    .map((memberId) =>
      api.revokeAccess(artifact.projectId, artifact.id, memberId, crypto.randomUUID())
    ));
}

export function ShareAccess({
  details, principal, viewing, busy, setBusy, onCancel, onRefresh, onSaved,
}: {
  readonly details: ArtifactDetails;
  readonly principal: Principal;
  readonly viewing: number;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onCancel: () => void;
  readonly onRefresh: () => Promise<void>;
  readonly onSaved: (artifact: ArtifactDetails["artifact"], notice: string) => void;
}) {
  const {artifact, current} = details;
  const owner = ownsArtifact(principal, artifact);
  const canRestrict = mayChangeRestriction(principal, artifact);
  const [choice, setChoice] = useState<AccessChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [directory, setDirectory] = useState<readonly MemberDirectoryEntry[] | null>(null);
  const [directoryFailed, setDirectoryFailed] = useState(false);
  const changed = choice !== null && (
    choice.versionId !== current.version.id
    || choice.previous !== artifact.accessSetting
    || !sameMembers(choice.previousMembers, artifact.grantedPrincipalIds)
  );
  const pendingChoice = choice === null || changed ? null : choice;
  const selection = pendingChoice?.selected ?? accessOptionOf(artifact);
  const members = pendingChoice?.members ?? artifact.grantedPrincipalIds;
  const target: AccessSetting = selection === "selected_members" ? "restricted" : selection;
  // "Only me" clears the list; the other settings leave it for later.
  const desiredMembers = selection === "restricted"
    ? []
    : selection === "selected_members" ? members : artifact.grantedPrincipalIds;
  const settingUnchanged = target === artifact.accessSetting;
  const unchanged = settingUnchanged && sameMembers(desiredMembers, artifact.grantedPrincipalIds);
  const removesPeople = settingUnchanged
    && artifact.grantedPrincipalIds.some((memberId) => !desiredMembers.includes(memberId));
  const incomplete = selection === "selected_members" && members.length === 0;
  const choose = (selected: AccessOption, nextMembers = members): void => {
    setChoice({
      members: nextMembers,
      previous: artifact.accessSetting,
      previousMembers: artifact.grantedPrincipalIds,
      selected,
      versionId: current.version.id,
    });
    setError(null);
  };

  useEffect(() => {
    if (!canRestrict) return undefined;
    let mounted = true;
    const load = async (): Promise<void> => {
      let listed: readonly MemberDirectoryEntry[] | null = null;
      try {
        listed = await api.memberDirectory();
      } catch {
        // The picker says that names are missing; the choices stay usable.
      }
      if (!mounted) return;
      setDirectory(listed ?? []);
      setDirectoryFailed(listed === null);
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [canRestrict]);

  const refresh = async (): Promise<void> => {
    setBusy(true);
    try {
      await onRefresh();
      setNeedsRefresh(false);
    } catch {
      setNeedsRefresh(true);
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<void> => {
    if (pendingChoice === null || busy || needsRefresh || unchanged || incomplete) return;
    setBusy(true);
    setError(null);
    try {
      // Members are settled before the switch to restricted, so nobody outside
      // the final list can open the artifact in between.
      await applyMembers(artifact, desiredMembers);
      const result = settingUnchanged
        ? {artifact: {...artifact, grantedPrincipalIds: [...desiredMembers]}, warning: null}
        : await api.changeAccess(
          artifact.projectId, artifact.id, pendingChoice.versionId, pendingChoice.previous, target,
          crypto.randomUUID(),
        );
      const notice = selection === "public_link"
        ? `Version ${current.version.number} is now public.`
        : selection === "restricted"
          ? "Access is now limited to the owner and installation administrators."
          : selection === "selected_members"
            ? "Access is now limited to the owner, the people you chose, and installation administrators."
            : "All signed-in members now have access.";
      const warning = artifact.accessSetting === "public_link" ? result.warning : null;
      onSaved(result.artifact, warning === null ? notice : `${notice} ${warning}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Access could not be changed.");
      const conflict = caught instanceof ApiError && caught.status === 409;
      // Some members may already have changed; show what the server now holds.
      if (conflict || !sameMembers(desiredMembers, artifact.grantedPrincipalIds)) {
        setChoice(null);
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="as-share-access-editor">
      <h3>Current release · v{current.version.number}</h3>
      <p className="as-share-path">{current.manifest.entryPath}</p>
      <p>
        {viewing === current.version.number ? null : `You’re viewing v${viewing}. `}
        The public link follows the latest release. It never includes earlier versions, comments or history.
      </p>
      <fieldset disabled={busy || needsRefresh}>
        <legend className="as-visually-hidden">Who can open the current release</legend>
        {canRestrict ? (
          <ShareAccessOption
            checked={selection === "restricted"}
            description={owner
              ? "Only you and installation administrators can find this artifact and open its files or comments."
              : "Other members can’t find or open this artifact. The owner and installation administrators keep access."}
            label={owner ? "Only me" : "Only the owner"}
            onChange={() => choose("restricted")}
            value="restricted"
          />
        ) : null}
        {canRestrict ? (
          <ShareAccessOption
            checked={selection === "selected_members"}
            description={owner
              ? "You, the members you choose, and installation administrators can find and open it. The people you choose can read and comment."
              : "The owner, the members you choose, and installation administrators can find and open it. The people you choose can read and comment."}
            label="Selected people"
            onChange={() => choose("selected_members")}
            value="selected_members"
          />
        ) : null}
        <ShareAccessOption
          checked={selection === "account_required"}
          description="Everyone signed in here can find this artifact, its files and its discussion."
          label="Signed-in members"
          onChange={() => choose("account_required")}
          value="account_required"
        />
        <ShareAccessOption
          checked={selection === "public_link"}
          description="Anyone with the link who can reach this server can open the files without signing in."
          label="Public link"
          onChange={() => choose("public_link")}
          value="public_link"
        />
      </fieldset>
      {canRestrict && selection === "selected_members" ? (
        <SharePeoplePicker
          directory={directory}
          disabled={busy || needsRefresh}
          onChange={(next) => choose("selected_members", next)}
          ownerPrincipalId={artifact.ownerPrincipalId}
          selected={members}
        />
      ) : null}
      {directoryFailed && selection === "selected_members" ? (
        <p className="as-share-message" data-tone="error" role="alert">The member list could not be loaded.</p>
      ) : null}
      {removesPeople ? (
        <p className="as-share-access-warning">
          The people you remove will lose access. Copies they already downloaded cannot be recalled.
        </p>
      ) : null}
      {settingUnchanged ? null : (
        <p className="as-share-access-warning">
          {artifact.accessSetting === "restricted"
            ? "All members will also see previous versions and comments. "
            : null}
          {selection === "public_link"
            ? "Anyone can forward this link. It won’t make a local server reachable from the internet."
            : artifact.accessSetting === "public_link"
              ? "Copies people already downloaded or cached cannot be recalled."
              : "Other members will lose access. Any copy in the Git history mirror will be removed."}
        </p>
      )}
      {error !== null || changed ? (
        <div className="as-share-message" data-tone="error" role="alert">
          <p>{error ?? "The release changed."}</p>
          {needsRefresh ? (
            <>
              <p>The current release could not be refreshed.</p>
              <button className="as-button" disabled={busy} onClick={() => void refresh()} type="button">
                Refresh release
              </button>
            </>
          ) : (changed || choice === null) ? (
            <p>{busy ? "Checking the current release…" : "Check the current release and choose access again."}</p>
          ) : null}
        </div>
      ) : null}
      <div className="as-share-access-editor__actions">
        <button className="as-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
        <button
          className="as-button as-button--primary"
          disabled={busy || needsRefresh || unchanged || incomplete}
          onClick={() => void save()}
          type="button"
        >
          {busy ? "Working…" : `Save access for v${current.version.number}`}
        </button>
      </div>
    </div>
  );
}

function ShareAccessOption({
  checked,
  description,
  label,
  onChange,
  value,
}: {
  readonly checked: boolean;
  readonly description: string;
  readonly label: string;
  readonly onChange: () => void;
  readonly value: AccessOption;
}) {
  return (
    <label className="as-share-access-option" data-checked={checked}>
      <input
        checked={checked}
        name="review-artifact-access"
        onChange={onChange}
        type="radio"
        value={value}
      />
      <span aria-hidden="true" className="as-share-access-option__indicator" />
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
    </label>
  );
}
