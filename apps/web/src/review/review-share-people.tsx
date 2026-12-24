import {Cancel01Icon} from "@hugeicons/core-free-icons";
import {HugeiconsIcon} from "@hugeicons/react";
import {useState} from "react";

import type {MemberDirectoryEntry} from "@/api/client";

const maximumMemberSuggestions = 6;

/** Choose the members a restricted artifact is shared with. */
export function SharePeoplePicker({
  directory,
  disabled,
  onChange,
  ownerPrincipalId,
  selected,
}: {
  readonly directory: readonly MemberDirectoryEntry[] | null;
  readonly disabled: boolean;
  readonly onChange: (members: readonly string[]) => void;
  readonly ownerPrincipalId: string | null;
  readonly selected: readonly string[];
}) {
  const [query, setQuery] = useState("");
  const membersById = new Map((directory ?? []).map((member) => [member.id, member]));
  const normalizedQuery = query.trim().toLowerCase();
  const suggestions = normalizedQuery === ""
    ? []
    : (directory ?? []).filter((member) =>
      member.id !== ownerPrincipalId
      && !selected.includes(member.id)
      && (
        member.displayName.toLowerCase().includes(normalizedQuery)
        || member.email.toLowerCase().includes(normalizedQuery)
      )
    ).slice(0, maximumMemberSuggestions);

  return (
    <div className="as-share-people">
      {selected.length === 0 ? (
        <p className="as-share-people__empty">Add at least one person.</p>
      ) : (
        <ul aria-label="People who can open this artifact" className="as-share-people__chosen">
          {selected.map((memberId) => {
            const member = membersById.get(memberId);
            const name = member?.displayName ?? "Former member";
            return (
              <li key={memberId}>
                <span>
                  <strong>{name}</strong>
                  <small>{member?.email ?? "No longer an active member"}</small>
                </span>
                <button
                  aria-label={`Remove ${name}`}
                  className="as-icon-button"
                  disabled={disabled}
                  onClick={() => onChange(selected.filter((candidate) => candidate !== memberId))}
                  type="button"
                >
                  <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} strokeWidth={1.8} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <input
        aria-label="Add people by name or email"
        className="as-share-people__search"
        disabled={disabled || directory === null}
        onChange={(event) => setQuery(event.currentTarget.value)}
        placeholder={directory === null ? "Loading members…" : "Add people by name or email"}
        type="search"
        value={query}
      />
      {normalizedQuery === "" ? null : (
        <ul aria-label="Matching members" className="as-share-people__suggestions">
          {suggestions.length === 0 ? (
            <li className="as-share-people__empty">No signed-in member matches.</li>
          ) : suggestions.map((member) => (
            <li key={member.id}>
              <button
                disabled={disabled}
                onClick={() => {
                  onChange([...selected, member.id]);
                  setQuery("");
                }}
                type="button"
              >
                <strong>{member.displayName}</strong>
                <small>{member.email}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="as-share-people__note">
        Only people who have signed in to this server at least once can be added.
      </p>
    </div>
  );
}
