import {Dialog} from "@base-ui/react/dialog";
import {useEffect, useState} from "react";

import {api, type Artifact, type ArtifactRelation} from "@/api/client";
import {errorMessage} from "@/lib/presentation";
import {InspectorSection} from "./inspector-section.tsx";

const relationLabels = {
  continued_by: "Continued by",
  continues: "Continues",
  related: "Related to",
} as const;
const artifactIdPattern = /\bart_[A-Za-z0-9-]+/u;
const shownCandidates = 6;
const searchDelay = 200;

type RelatedArtifact = ArtifactRelation["artifact"];
type RelationKind = "continues" | "related";

/** What the open artifact continues, what continues it, and what belongs with it. */
export function RelationsInspector({artifact, canManage, onOpen}: {
  readonly artifact: Artifact;
  readonly canManage: boolean;
  readonly onOpen: (artifact: RelatedArtifact) => void;
}) {
  const [relations, setRelations] = useState<readonly ArtifactRelation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const loaded = await api.artifactRelations(artifact.projectId, artifact.id);
        if (current) setRelations(loaded);
      } catch (caught) {
        if (current) setError(caught instanceof Error ? errorMessage(caught) : "Related artifacts could not be loaded.");
      }
    })();
    return () => {
      current = false;
    };
  }, [artifact.id, artifact.projectId]);

  const remove = async (related: RelatedArtifact): Promise<void> => {
    if (removing !== null) return;
    setRemoving(related.id);
    setError(null);
    try {
      setRelations(await api.setArtifactRelation(artifact.projectId, artifact.id, related.id, null));
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "The relation could not be removed.");
    } finally {
      setRemoving(null);
    }
  };

  return (
    <InspectorSection
      action={canManage
        ? <RelateArtifact artifact={artifact} onRelated={setRelations} />
        : null}
      count={relations?.length ?? 0}
      title="Related"
    >
      {relations?.length === 0 ? <p className="as-inspector-empty">No related artifacts</p> : null}
      {relations === null || relations.length === 0 ? null : (
        <ul className="as-relations">
          {relations.map(({artifact: related, links, relation}) => (
            <li key={related.id}>
              <span>{relationLabels[relation]}</span>
              <a
                href={links.review}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  onOpen(related);
                }}
              >
                {related.name}
              </a>
              {canManage ? (
                <button
                  aria-label={`Remove relation to ${related.name}`}
                  className="as-inspector-section__action"
                  disabled={removing !== null}
                  onClick={() => void remove(related)}
                  type="button"
                >
                  {removing === related.id ? "Removing…" : "Remove"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error === null ? null : <p className="as-confirm-dialog__error" role="alert">{error}</p>}
    </InspectorSection>
  );
}

function RelateArtifact({artifact, onRelated}: {
  readonly artifact: Artifact;
  readonly onRelated: (relations: readonly ArtifactRelation[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<RelationKind>("continues");
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<readonly Artifact[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    let current = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const found = await findArtifacts(artifact, text);
          if (!current) return;
          setCandidates(found);
          setChosen((id) => found.some((candidate) => candidate.id === id) ? id : null);
          setError(null);
        } catch (caught) {
          if (!current) return;
          setCandidates([]);
          setChosen(null);
          setError(caught instanceof Error ? errorMessage(caught) : "Artifacts could not be searched.");
        }
      })();
    }, text === "" ? 0 : searchDelay);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [artifact, open, text]);

  const updateOpen = (next: boolean): void => {
    if (pending) return;
    setOpen(next);
    if (!next) return;
    setKind("continues");
    setText("");
    setChosen(null);
    setCandidates(null);
    setError(null);
  };
  const confirm = async (): Promise<void> => {
    if (chosen === null || pending) return;
    setPending(true);
    setError(null);
    try {
      onRelated(await api.setArtifactRelation(artifact.projectId, artifact.id, chosen, kind));
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? errorMessage(caught) : "The relation could not be saved.");
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog.Root onOpenChange={updateOpen} open={open}>
      <Dialog.Trigger className="as-inspector-section__action">Relate</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="as-confirm-dialog__backdrop" />
        <Dialog.Popup className="as-confirm-dialog">
          <Dialog.Title>Relate {artifact.name}</Dialog.Title>
          <Dialog.Description>
            Both artifacts show the relation to people who can open the other one.
          </Dialog.Description>
          <label>
            <span>This artifact</span>
            <select
              disabled={pending}
              onChange={(event) => setKind(event.currentTarget.value === "related" ? "related" : "continues")}
              value={kind}
            >
              <option value="continues">continues an earlier one</option>
              <option value="related">is related to another one</option>
            </select>
          </label>
          <label>
            <span>Other artifact</span>
            <input
              autoComplete="off"
              disabled={pending}
              onChange={(event) => setText(event.currentTarget.value)}
              placeholder="Name, tag, or link"
              type="text"
              value={text}
            />
          </label>
          <fieldset className="as-relation-choices" disabled={pending}>
            <legend className="as-visually-hidden">Found artifacts</legend>
            {candidates?.map((candidate) => (
              <label key={candidate.id}>
                <input
                  checked={chosen === candidate.id}
                  name="related-artifact"
                  onChange={() => setChosen(candidate.id)}
                  type="radio"
                />
                <span>{candidate.name}</span>
              </label>
            ))}
            {candidates?.length === 0 && error === null ? (
              <p role="status">Nothing found in this project. A link finds an artifact in any project.</p>
            ) : null}
          </fieldset>
          {error === null ? null : <p className="as-confirm-dialog__error" role="alert">{error}</p>}
          <div className="as-confirm-dialog__actions">
            <Dialog.Close className="as-button" disabled={pending}>Cancel</Dialog.Close>
            <button
              className="as-button as-button--primary"
              disabled={pending || chosen === null}
              onClick={() => void confirm()}
              type="button"
            >
              {pending ? "Saving…" : "Relate"}
            </button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A link or an id names one artifact in any project; words search this one. */
async function findArtifacts(artifact: Artifact, text: string): Promise<readonly Artifact[]> {
  const named = artifactIdPattern.exec(text)?.[0];
  const found = named === undefined
    ? (await api.catalog(artifact.projectId, null, {
      properties: [], sort: "updated", tags: [], text: text.trim(),
    })).artifacts.map((entry) => entry.artifact)
    : [(await api.artifactAnywhere(named)).artifact];
  return found.filter(({id}) => id !== artifact.id).slice(0, shownCandidates);
}
