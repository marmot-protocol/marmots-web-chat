import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { UserAvatar, UserName } from "@/components/user";
import type { WelcomePreview } from "@internet-privacy/marmot-ts/client";

import {
  useAction,
  useMarmotClient,
  useWatchedInvites,
} from "@/hooks/use-marmot";
import { joinInvite } from "@/lib/marmot/actions/invites";
import type { InviteEntry } from "@/lib/marmot/types";

function useInvitePreview(entry: InviteEntry): WelcomePreview | null {
  const client = useMarmotClient();
  const [preview, setPreview] = useState<WelcomePreview | null>(null);
  useEffect(() => {
    let active = true;
    setPreview(null);
    client
      ?.previewWelcome(entry.invite)
      .then((value) => {
        if (active) setPreview(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [client, entry.invite]);
  return preview;
}

function InviteDetailsDialog({
  entry,
  open,
  onOpenChange,
  onJoin,
  onDismiss,
  busy,
  joining,
  preview,
}: {
  entry: InviteEntry;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onJoin: () => void;
  onDismiss: () => void;
  busy: boolean;
  joining: boolean;
  preview: WelcomePreview | null;
}) {
  const group = preview?.group;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col">
        <DialogHeader>
          <DialogTitle>Invite details</DialogTitle>
          <DialogDescription>
            Invited by <UserName pubkey={entry.invite.pubkey} />
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto text-sm">
          {group?.description && <p>{group.description}</p>}
          {!preview && (
            <p className="text-muted-foreground">Decrypting preview…</p>
          )}
          {preview && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              {preview.relays.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Relays</dt>
                  <dd className="break-all">{preview.relays.join(", ")}</dd>
                </>
              )}
              {preview.recipientCount !== undefined && (
                <>
                  <dt className="text-muted-foreground">Recipients</dt>
                  <dd>{preview.recipientCount}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Status</dt>
              <dd>
                {entry.joinable ? "Acceptable" : "Key package unavailable"}
              </dd>
              {preview.epoch !== undefined && (
                <>
                  <dt className="text-muted-foreground">Epoch</dt>
                  <dd>{String(preview.epoch)}</dd>
                </>
              )}
              {preview.cipherSuite !== undefined && (
                <>
                  <dt className="text-muted-foreground">Cipher suite</dt>
                  <dd>{preview.cipherSuite}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Invite ID</dt>
              <dd className="break-all">{entry.invite.id}</dd>
              <dt className="text-muted-foreground">Inviter public key</dt>
              <dd className="break-all">{entry.invite.pubkey}</dd>
              {preview.keyPackageEventId && (
                <>
                  <dt className="text-muted-foreground">Key package event</dt>
                  <dd className="break-all">{preview.keyPackageEventId}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Created</dt>
              <dd>
                {new Date(entry.invite.created_at * 1000).toLocaleString()}
              </dd>
              {group?.adminPubkeys.length ? (
                <>
                  <dt className="text-muted-foreground">Admins</dt>
                  <dd className="flex flex-col gap-1">
                    {group.adminPubkeys.map((pubkey) => (
                      <span key={pubkey} className="break-all">
                        {pubkey}
                      </span>
                    ))}
                  </dd>
                </>
              ) : null}
            </dl>
          )}
        </div>
        <DialogFooter className="justify-between sm:justify-between">
          <Button variant="ghost" disabled={busy} onClick={onDismiss}>
            Dismiss
          </Button>
          <Button disabled={!entry.joinable || busy} onClick={onJoin}>
            {joining ? "Accepting…" : "Accept invite"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InviteRow({ entry }: { entry: InviteEntry }) {
  const client = useMarmotClient();
  const navigate = useNavigate();
  const preview = useInvitePreview(entry);
  const [details, setDetails] = useState(false);
  const joinAction = useAction((account) =>
    joinInvite(account.client, entry.invite.id),
  );
  const dismissAction = useAction(async (account) => {
    await account.client.invites.markAsRead(entry.invite.id);
    return true;
  });
  const busy = joinAction.pending || dismissAction.pending;

  const join = async () => {
    if (busy) return;
    const group = await joinAction.run();
    if (group) {
      setDetails(false);
      navigate(`/groups/${group.idStr}`);
    }
  };

  const dismiss = async () => {
    if (busy) return;
    if (await dismissAction.run()) setDetails(false);
  };

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0">
      <UserAvatar pubkey={entry.invite.pubkey} size={32} />
      <div className="min-w-40 flex-1">
        <h2 className="truncate text-sm font-medium">
          {preview?.group?.name ||
            (preview ? "Encrypted group invite" : "Loading…")}
        </h2>
        <p className="truncate text-xs text-muted-foreground">
          Invited by <UserName pubkey={entry.invite.pubkey} />
          {!entry.joinable && " · Expired"}
        </p>
      </div>
      <div className="flex shrink-0 gap-1">
        <Button
          size="sm"
          disabled={!client || !entry.joinable || busy}
          onClick={() => void join()}
        >
          {joinAction.pending ? "Accepting…" : "Accept"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void dismiss()}
        >
          {dismissAction.pending ? "Dismissing…" : "Dismiss"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => setDetails(true)}
        >
          Details
        </Button>
      </div>
      <InviteDetailsDialog
        entry={entry}
        open={details}
        onOpenChange={setDetails}
        onJoin={() => void join()}
        onDismiss={() => void dismiss()}
        busy={busy}
        joining={joinAction.pending}
        preview={preview}
      />
    </li>
  );
}

/** Acceptable unread invites, with an option to include unavailable invites. */
export function InvitesPanel({
  showUnavailable = false,
}: {
  showUnavailable?: boolean;
}) {
  const invites = useWatchedInvites();
  const visible = showUnavailable
    ? invites
    : invites.filter((entry) => entry.joinable);

  if (invites.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        No invites
      </p>
    );
  }

  if (visible.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        No available invites
      </p>
    );
  }

  return (
    <ul className="divide-y">
      {visible.map((entry) => (
        <InviteRow key={entry.invite.id} entry={entry} />
      ))}
    </ul>
  );
}
