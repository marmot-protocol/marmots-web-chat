import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { npubEncode } from "applesauce-core/helpers/pointers";
import { use$ } from "applesauce-react/hooks";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { UserAvatar, UserName } from "@/components/user";
import { useGroups, useMarmotAccount } from "@/hooks/use-marmot";
import { useMentionSearch } from "@/hooks/use-mention-search";
import { createDirectMessage } from "@/lib/marmot/actions/invites";
import { findDirectMessage } from "@/lib/marmot/direct-messages";
import { describeInviteCandidate } from "@/lib/marmot/invitations";
import { directProfileTarget } from "@/lib/profile-search";
import type { InviteCandidate } from "@/lib/marmot/types";

const NO_MEMBERS: string[] = [];

/** How many ranked people to suggest under the input. */
const SUGGESTION_LIMIT = 5;

/** The person a Find step resolved, with the device the DM will invite. */
type FoundPerson = {
  pubkey: string;
  candidates: InviteCandidate[];
  device?: InviteCandidate;
};

/**
 * Start a direct message: ask for one person (npub, hex, nprofile or NIP-05),
 * find their first invitable device, then create a two-admin group on the
 * account's outbox relays. Opens the existing DM instead when there is one.
 * @param props.open - Whether the dialog is shown.
 * @param props.onOpenChange - Called to open or close the dialog.
 * @returns The dialog.
 */
export function NewDirectMessageDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const account = useMarmotAccount();
  const groups = useGroups();
  const outboxRelays = use$(() => account?.outboxRelays$, [account]) ?? [];
  const navigate = useNavigate();
  const [contact, setContact] = useState("");
  const [found, setFound] = useState<FoundPerson | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { candidates: suggestions } = useMentionSearch({
    members: NO_MEMBERS,
    query: found || !contact.trim() ? undefined : contact,
    pubkey: account?.pubkey,
  });
  const ranked = suggestions
    .filter((candidate) => candidate.source === "ranked")
    .slice(0, SUGGESTION_LIMIT);

  useEffect(() => {
    if (open) void account?.refreshRelayLists();
  }, [open, account]);
  useEffect(() => {
    setContact("");
    setFound(null);
    setError(null);
  }, [account]);

  const close = () => {
    setContact("");
    setFound(null);
    setError(null);
    onOpenChange(false);
  };

  /** Open an existing active DM with `pubkey`; true when there was one. */
  const openExisting = (pubkey: string) => {
    if (!account) return false;
    const existing = findDirectMessage(groups ?? [], account.pubkey, pubkey);
    if (!existing) return false;
    close();
    navigate(`/groups/${existing.idStr}`);
    return true;
  };

  const find = async (input = contact) => {
    const query = input.trim().replace(/^nostr:/i, "");
    if (!account || loading || busy || !query) return;
    setError(null);
    const direct = directProfileTarget(query);
    if (direct === account.pubkey) {
      setError("You can't start a direct message with yourself.");
      return;
    }
    if (direct && openExisting(direct)) return;
    setLoading(true);
    try {
      const { pubkey, events } = await account.keyPackageDiscovery.load(
        query,
        setProgress,
      );
      if (pubkey === account.pubkey) {
        setError("You can't start a direct message with yourself.");
        return;
      }
      if (openExisting(pubkey)) return;
      const candidates = events.map((event) =>
        describeInviteCandidate(event, account.pubkey),
      );
      setFound({
        pubkey,
        candidates,
        device: candidates.find((candidate) => candidate.invitable),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const create = async () => {
    if (!account || busy || loading || !found?.device) return;
    if (openExisting(found.pubkey)) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createDirectMessage(
        account.client,
        found.device.event,
        outboxRelays,
      );
      created.warnings.forEach((warning) => account.notify(warning));
      close();
      navigate(`/groups/${created.group.idStr}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (busy || loading) return;
        if (value) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[80dvh] flex flex-col"
      >
        <DialogHeader>
          <DialogTitle>New direct message</DialogTitle>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto">
          <FieldGroup>
            {found ? (
              <div className="flex items-center gap-3">
                <UserAvatar pubkey={found.pubkey} size={40} />
                <div className="min-w-0 flex-1">
                  <UserName
                    pubkey={found.pubkey}
                    className="block truncate font-medium"
                  />
                  <span className="block truncate text-xs text-muted-foreground">
                    {found.device
                      ? `Device ${found.device.deviceId ?? found.device.id.slice(0, 8)}`
                      : "No device can be invited"}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => setFound(null)}
                >
                  Change
                </Button>
              </div>
            ) : (
              <Field>
                <FieldLabel htmlFor="dm-contact">Person</FieldLabel>
                <div className="flex gap-2">
                  <Input
                    id="dm-contact"
                    value={contact}
                    onChange={(e) => setContact(e.target.value)}
                    placeholder="npub1… or name@domain"
                    autoFocus
                    disabled={loading}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void find();
                    }}
                  />
                  <Button
                    variant="outline"
                    disabled={loading || !contact.trim()}
                    onClick={() => void find()}
                  >
                    Find
                  </Button>
                </div>
              </Field>
            )}
            {!found && !loading && ranked.length > 0 && (
              <div className="space-y-0.5">
                {ranked.map(({ pubkey }) => (
                  <button
                    key={pubkey}
                    type="button"
                    onClick={() => {
                      const npub = npubEncode(pubkey);
                      setContact(npub);
                      void find(npub);
                    }}
                    className="flex w-full items-center gap-2 py-1 text-left text-sm hover:bg-accent/50"
                  >
                    <UserAvatar pubkey={pubkey} size={24} />
                    <UserName pubkey={pubkey} className="truncate" />
                  </button>
                ))}
              </div>
            )}
            {found && !found.device && (
              <p className="text-sm text-muted-foreground">
                {found.candidates
                  .flatMap((candidate) => candidate.reasons)
                  .join(", ") || "No key package found."}
              </p>
            )}
            {loading && (
              <p className="text-sm text-muted-foreground" role="status">
                {progress}
              </p>
            )}
            {!outboxRelays.length && (
              <p className="text-sm text-muted-foreground">
                No outbox relays set.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </FieldGroup>
        </div>
        <DialogFooter>
          <Button
            onClick={() => void create()}
            disabled={busy || loading || !found?.device || !outboxRelays.length}
          >
            {busy ? "Starting…" : "Start conversation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
