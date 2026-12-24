import {useState} from "react";

import {api, type AgentPresence} from "@/api/client";
import {Button} from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {errorMessage} from "@/lib/presentation";

/**
 * Confirm forgetting one registered agent (ADR 0142). The server decides: an
 * agent that still holds a send stays, and its reason is shown here.
 */
export function RemoveAgentDialog({
  agent,
  onClose,
  onRemoved,
}: {
  /** The agent to remove; null keeps the dialog closed. */
  readonly agent: AgentPresence | null;
  readonly onClose: () => void;
  readonly onRemoved: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const close = (): void => {
    setError(null);
    onClose();
  };

  const forget = async (removing: AgentPresence): Promise<void> => {
    setPending(true);
    setError(null);
    try {
      await api.forgetAgent(removing.id);
      close();
      await onRemoved();
    } catch (caught) {
      setError(caught instanceof Error ? caught : new Error("Removing the agent failed."));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) close();
      }}
      open={agent !== null}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove agent</DialogTitle>
          <DialogDescription>
            {agent === null
              ? null
              : `${agent.displayName} leaves every send picker now. Sends it already finished keep their history. If it connects again, it comes back as a new agent.`}
          </DialogDescription>
        </DialogHeader>
        {error === null ? null : (
          <p className="text-sm leading-6 text-destructive" role="alert">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button
            disabled={pending || agent === null}
            onClick={() => {
              if (agent !== null) void forget(agent);
            }}
            type="button"
            variant="destructive"
          >
            {pending ? "Removing…" : "Remove agent"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
