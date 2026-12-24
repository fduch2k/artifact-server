import {Dialog} from "@base-ui/react/dialog";
import {useState} from "react";

import {api, type Artifact, type Project} from "@/api/client";
import {errorMessage, formatTimestamp} from "@/lib/presentation";

const archiveDate = new Intl.DateTimeFormat(undefined, {dateStyle: "medium"});

/** Active projects by name, the only ones an artifact can move to. */
function destinations(projects: readonly Project[], from: string): readonly Project[] {
  return projects
    .filter((project) => project.archivedAt === null && project.id !== from)
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

/** The project of the open artifact, with the way to another one. */
export function ArtifactProject({artifact, canManage, onMoved, projects}: {
  readonly artifact: Artifact;
  readonly canManage: boolean;
  readonly onMoved: (moved: readonly Artifact[], projectId: string) => void;
  readonly projects: readonly Project[];
}) {
  return (
    <span className="as-owner">
      <span className="as-owner__name">
        {projects.find(({id}) => id === artifact.projectId)?.name ?? artifact.projectId}
      </span>
      {canManage && destinations(projects, artifact.projectId).length > 0 ? (
        <MoveArtifacts
          artifacts={[artifact]}
          className="as-inspector-section__action as-owner__action"
          label="Move"
          onMoved={onMoved}
          projects={projects}
        />
      ) : null}
    </span>
  );
}

/** Move one or several artifacts of the same project, and say which stayed. */
export function MoveArtifacts({artifacts, className, label, onMoved, projects}: {
  readonly artifacts: readonly Artifact[];
  readonly className: string;
  readonly label: string;
  readonly onMoved: (moved: readonly Artifact[], projectId: string) => void;
  readonly projects: readonly Project[];
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<readonly {readonly name: string; readonly reason: string}[]>([]);
  const [moved, setMoved] = useState<readonly Artifact[]>([]);
  const choices = destinations(projects, artifacts[0]?.projectId ?? "");
  const project = choices.find(({id}) => id === target);
  const several = artifacts.length > 1;
  const finished = refused.length > 0;

  const updateOpen = (next: boolean): void => {
    if (pending) return;
    setOpen(next);
    if (next) {
      setTarget("");
      setError(null);
      setRefused([]);
      setMoved([]);
    } else if (moved.length > 0) {
      onMoved(moved, target);
    }
  };
  const confirm = async (): Promise<void> => {
    if (project === undefined || pending) return;
    setPending(true);
    setError(null);
    try {
      const results = await api.moveArtifacts(
        artifacts.map(({id}) => id), project.id, crypto.randomUUID(),
      );
      const arrived = new Set(results.flatMap((result) => result.status === "moved" ? [result.artifactId] : []));
      const stayed = results.flatMap((result) => result.status === "moved" ? [] : [{
        name: artifacts.find(({id}) => id === result.artifactId)?.name ?? result.artifactId,
        reason: result.error.message,
      }]);
      const done = artifacts.filter(({id}) => arrived.has(id));
      if (stayed.length === 0) {
        setOpen(false);
        onMoved(done, project.id);
      } else {
        // Keep the dialog open: which ones stayed, and why, is the answer.
        setMoved(done);
        setRefused(stayed);
      }
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "The move could not be confirmed.");
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog.Root onOpenChange={updateOpen} open={open}>
      <Dialog.Trigger className={className} disabled={artifacts.length === 0}>{label}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-confirm-dialog">
          <Dialog.Title>
            {several ? `Move ${artifacts.length} artifacts` : `Move ${artifacts[0]?.name ?? "artifact"}`}
          </Dialog.Title>
          <Dialog.Description>
            Links, versions, comments, and access stay the same.
          </Dialog.Description>
          {finished ? (
            <div role="alert">
              <p>{moved.length === 0 ? "Nothing was moved." : `Moved ${moved.length} of ${artifacts.length}.`}</p>
              <ul className="as-move-refused">
                {refused.map(({name, reason}) => (
                  <li key={`${name}:${reason}`}><strong>{name}</strong> {reason}</li>
                ))}
              </ul>
            </div>
          ) : (
            <label>
              <span>New project</span>
              <select
                disabled={pending}
                onChange={(event) => setTarget(event.currentTarget.value)}
                value={target}
              >
                <option disabled value="">Choose a project</option>
                {choices.map(({id, name}) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          {error === null ? null : (
            <p className="as-confirm-dialog__error" role="alert">{error}</p>
          )}
          <div className="as-confirm-dialog__actions">
            <Dialog.Close className="as-button" disabled={pending}>{finished ? "Close" : "Cancel"}</Dialog.Close>
            {finished ? null : (
              <button
                className="as-button as-button--primary"
                disabled={pending || project === undefined}
                onClick={() => void confirm()}
                type="button"
              >
                {pending ? "Moving…" : "Move"}
              </button>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Whether the open artifact is in the default list, with the way to change it. */
export function ArtifactListing({artifact, canManage, onChange}: {
  readonly artifact: Artifact;
  readonly canManage: boolean;
  readonly onChange: (artifact: Artifact) => void;
}) {
  const archived = artifact.archivedAt !== null;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (): Promise<void> => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      onChange(await api.setArtifactArchived(
        artifact.projectId, artifact.id, !archived, crypto.randomUUID(),
      ));
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "The archive could not be changed.");
    } finally {
      setPending(false);
    }
  };
  const updateOpen = (next: boolean): void => {
    if (pending) return;
    setOpen(next);
    setError(null);
  };
  return (
    <span className="as-owner">
      <span
        aria-live="polite"
        className="as-owner__name"
        title={artifact.archivedAt === null ? undefined : formatTimestamp(artifact.archivedAt)}
      >
        {artifact.archivedAt === null
          ? "In the list"
          : `Archived ${archiveDate.format(new Date(artifact.archivedAt))}`}
      </span>
      {canManage ? (
        <Dialog.Root onOpenChange={updateOpen} open={open}>
          <Dialog.Trigger className="as-inspector-section__action as-owner__action">
            {archived ? "Bring back" : "Archive"}
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
            <Dialog.Popup className="as-confirm-dialog">
              <Dialog.Title>{archived ? `Bring back ${artifact.name}?` : `Archive ${artifact.name}?`}</Dialog.Title>
              <Dialog.Description>
                {archived
                  ? "It returns to the list and to search."
                  : "It leaves the list and search. Links to it still open, and the “archived” filter finds it."}
              </Dialog.Description>
              {!archived && artifact.accessSetting === "public_link" ? (
                <p>Its public link keeps working: anyone who has it can still open this artifact.</p>
              ) : null}
              {error === null ? null : (
                <p className="as-confirm-dialog__error" role="alert">{error}</p>
              )}
              <div className="as-confirm-dialog__actions">
                <Dialog.Close className="as-button" disabled={pending}>Cancel</Dialog.Close>
                <button
                  className="as-button as-button--primary"
                  disabled={pending}
                  onClick={() => void change()}
                  type="button"
                >
                  {pending ? "Saving…" : archived ? "Bring back" : "Archive"}
                </button>
              </div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </span>
  );
}
