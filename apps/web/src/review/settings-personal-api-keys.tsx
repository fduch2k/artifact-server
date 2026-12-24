import {useEffect, useRef, useState} from "react";

import type {PrincipalCapability} from "@/api/client";
import {Button} from "@/components/ui/button";
import {Checkbox} from "@/components/ui/checkbox";
import {DialogDescription, DialogFooter, DialogHeader, DialogTitle} from "@/components/ui/dialog";
import {Input} from "@/components/ui/input";
import {Label} from "@/components/ui/label";
import {expirationProblem, localMinute, type KeyDraft} from "./settings-key-issue.tsx";

const millisecondsPerDay = 24 * 60 * 60 * 1_000;
// Leave room for clock skew between this browser and the server's limit check.
const expirationSafetyMilliseconds = 5 * 60 * 1_000;

/** The capabilities a member may give a key that acts as themselves. */
const personalCapabilities: readonly {
  readonly description: string;
  readonly label: string;
  /** Sending threads to agents is chosen on purpose, not by default. */
  readonly startsSelected: boolean;
  readonly value: PrincipalCapability;
}[] = [
  { description: "List and read artifact metadata.", label: "Read artifacts", startsSelected: true, value: "artifact:read" },
  { description: "Create new artifacts, owned by you.", label: "Create artifacts", startsSelected: true, value: "artifact:create" },
  { description: "Publish new versions of your own artifacts.", label: "Publish your versions", startsSelected: true, value: "artifact:publish:own" },
  { description: "Restore, tag, change access of, or delete your own artifacts.", label: "Manage your artifacts", startsSelected: true, value: "artifact:manage:own" },
  { description: "Open account-required artifact content.", label: "Issue content sessions", startsSelected: true, value: "content-session:issue" },
  { description: "Read, reply to, and resolve review comments.", label: "Manage comments", startsSelected: true, value: "comment:write" },
  { description: "Register your coding agent and claim the annotations sent to it.", label: "Connect your agent", startsSelected: true, value: "agent:connect" },
  { description: "Send review threads to agents, as you do from Review, and cancel what you sent.", label: "Send to agents", startsSelected: false, value: "agent:dispatch" },
];

const initialPersonalCapabilities: readonly PrincipalCapability[] = personalCapabilities
  .filter(({startsSelected}) => startsSelected)
  .map(({value}) => value);

function latestExpiration(maxLifetimeDays: number): string {
  return localMinute(new Date(
    Date.now() + maxLifetimeDays * millisecondsPerDay - expirationSafetyMilliseconds,
  ));
}

/** Issue a key that acts as the signed-in member, inside the shared key dialog. */
export function IssuePersonalKey({error, maxLifetimeDays, onSubmit, pending}: {
  readonly error: string | null;
  readonly maxLifetimeDays: number;
  readonly onSubmit: (draft: KeyDraft) => void;
  readonly pending: boolean;
}) {
  const [name, setName] = useState("");
  const [expiration, setExpiration] = useState(() => latestExpiration(maxLifetimeDays));
  const [selected, setSelected] = useState(initialPersonalCapabilities);
  const nameField = useRef<HTMLInputElement>(null);
  const expires = new Date(expiration);
  const problem = expirationProblem(expiration, expires);

  useEffect(() => nameField.current?.focus(), []);

  const toggle = (capability: PrincipalCapability, checked: boolean) => {
    setSelected((current) => checked
      ? [...current, capability]
      : current.filter((candidate) => candidate !== capability));
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Issue personal key</DialogTitle>
        <DialogDescription>
          The key acts as you and reaches only your own artifacts. The secret appears once,
          and the key expires within {maxLifetimeDays} days.
        </DialogDescription>
      </DialogHeader>
      <div className="as-key-scroll">
        <div className="grid gap-2">
          <Label htmlFor="personal-api-key-name">Name</Label>
          <Input
            autoComplete="off"
            id="personal-api-key-name"
            maxLength={200}
            onChange={(event) => setName(event.currentTarget.value)}
            placeholder="Laptop agent"
            ref={nameField}
            value={name}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="personal-api-key-expiration">Expires at</Label>
          <Input
            aria-describedby="personal-expiration-zone"
            aria-invalid={problem !== null}
            id="personal-api-key-expiration"
            max={latestExpiration(maxLifetimeDays)}
            min={localMinute(new Date())}
            onChange={(event) => setExpiration(event.currentTarget.value)}
            type="datetime-local"
            value={expiration}
          />
          <p className="text-sm text-muted-foreground" id="personal-expiration-zone">
            Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </p>
        </div>
        <fieldset className="as-key-permissions">
          <legend>Capabilities</legend>
          {personalCapabilities.map((capability) => (
            <label key={capability.value}>
              <Checkbox
                checked={selected.includes(capability.value)}
                onCheckedChange={(checked) => toggle(capability.value, checked)}
              />
              <span>
                <span>{capability.label}</span>
                <small>{capability.description}</small>
              </span>
            </label>
          ))}
        </fieldset>
      </div>
      <div className="grid min-w-0 gap-3">
        {problem === null && error === null
          ? null
          : <p className="text-sm text-destructive" role="alert">{problem ?? error}</p>}
        <DialogFooter>
          <Button
            disabled={pending
              || name.trim() === ""
              || expiration === ""
              || problem !== null
              || selected.length === 0}
            onClick={() => onSubmit({
              capabilities: selected,
              expiresAt: expires.toISOString(),
              memberId: undefined,
              name: name.trim(),
            })}
            type="button"
          >
            {pending ? "Issuing…" : "Issue personal key"}
          </Button>
        </DialogFooter>
      </div>
    </>
  );
}
