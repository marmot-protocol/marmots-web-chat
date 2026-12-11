import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { getGroupMemberPubkeys } from "@internet-privacy/marmot-ts";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CopyButton } from "@/components/copy-button";
import { Jdenticon } from "@/components/jdenticon";
import { useAction, useGroup, useMarmotAccount } from "@/hooks/use-marmot";
import {
  leaveGroup,
  removeLegacyGroup,
  retryPendingChanges,
  setGroupMediaPolicy,
  updateGroupInfo,
} from "@/lib/marmot/actions/group-admin";

/**
 * Group info modal (opened by clicking the chat title), mirroring the opentui
 * example: shows the group's name, description, epoch and member count, and —
 * for admins — lets them edit the info or leave the group.
 */
export function GroupInfoDialog({
  groupId,
  open,
  onOpenChange,
}: {
  groupId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const me = useMarmotAccount()?.pubkey;
  const group = useGroup(groupId);
  const saveInfo = useAction(
    (account, fields: { name: string; description: string }) =>
      updateGroupInfo(account.client, account.group(groupId), fields),
  );
  const leaveAction = useAction(async (account, legacy: boolean) => {
    const group = account.group(groupId);
    if (legacy) await removeLegacyGroup(account.client, group);
    else await leaveGroup(account.client, group);
    return true;
  });
  const saveMediaAction = useAction((account, urls: string[]) =>
    setGroupMediaPolicy(account.client, account.group(groupId), urls),
  );
  const retry = useAction(async (account) => {
    const { published, warnings } = await retryPendingChanges(
      account.group(groupId),
    );
    warnings.forEach((warning) => account.notify(warning));
    return published;
  });
  const busy =
    saveInfo.pending ||
    leaveAction.pending ||
    saveMediaAction.pending ||
    retry.pending;
  const supported = group?.profileSupport.kind === "supported";
  const isAdmin =
    me && supported
      ? (group?.groupData?.adminPubkeys ?? []).includes(me)
      : false;

  const lastAdmin =
    !!isAdmin &&
    !(group?.groupData?.adminPubkeys ?? []).some((pubkey) => pubkey !== me);

  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [mediaServers, setMediaServers] = useState("");

  const mediaPolicy = group?.groupData?.encryptedMedia;
  const mediaEndpoints = useMemo(
    () =>
      (mediaPolicy?.defaultBlobEndpoints ?? [])
        .filter((e) => e.locatorKind === "blossom-v1")
        .map((e) => e.baseUrl),
    [mediaPolicy],
  );

  useEffect(() => {
    if (open && group) {
      setConfirmRemoval(false);
      setName(group.groupData?.name ?? "");
      setDescription(group.groupData?.description ?? "");
      setMediaServers(mediaEndpoints.join("\n"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, group]);

  // useGroup re-renders on stateChanged; derive from the current state.
  const state = group?.state;
  const memberCount = useMemo(
    () => (state ? new Set(getGroupMemberPubkeys(state)).size : 0),
    [state],
  );
  const epoch = group ? Number(group.state.groupContext.epoch) : 0;

  if (!group) return null;

  const save = async () => {
    await saveInfo.run({ name, description });
    onOpenChange(false);
  };

  const leave = async () => {
    if (!supported && !confirmRemoval) {
      setConfirmRemoval(true);
      return;
    }
    if (!(await leaveAction.run(!supported))) return;
    onOpenChange(false);
    navigate("/groups");
  };

  const saveMedia = async () => {
    const urls = mediaServers
      .split(/[\n,]/)
      .map((u) => u.trim())
      .filter(Boolean);
    await saveMediaAction.run(urls);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Group info</DialogTitle>
          <DialogDescription>
            {isAdmin
              ? "Edit this group's info or leave."
              : "Only admins can edit this group's info."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="size-12 shrink-0 overflow-hidden rounded-md bg-muted">
              <Jdenticon value={group.idStr} size={48} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">
                {group.groupData?.name || group.idStr.slice(0, 8)}
              </div>
              <div className="text-xs text-muted-foreground">
                epoch {epoch} · {memberCount} member
                {memberCount === 1 ? "" : "s"}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Group ID</Label>
            <div className="flex items-center gap-2 rounded-md bg-muted p-2">
              <code className="min-w-0 flex-1 truncate text-xs">
                {group.idStr}
              </code>
              <CopyButton text={group.idStr} variant="ghost" size="icon" />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="gi-name">Name</Label>
            <Input
              id="gi-name"
              value={name}
              disabled={!isAdmin}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gi-desc">Description</Label>
            <Textarea
              id="gi-desc"
              value={description}
              disabled={!isAdmin}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
            />
          </div>

          <div className="space-y-1.5 border-t pt-4">
            <Label htmlFor="gi-media">Encrypted media (Blossom servers)</Label>
            <p className="text-xs text-muted-foreground">
              {mediaPolicy
                ? "Members upload encrypted attachments to these servers, one per line."
                : isAdmin
                  ? "Add a Blossom server (one per line) to enable encrypted media for this group."
                  : "Media is not enabled for this group."}
            </p>
            {(mediaPolicy || isAdmin) && (
              <Textarea
                id="gi-media"
                value={mediaServers}
                disabled={!isAdmin}
                onChange={(e) => setMediaServers(e.target.value)}
                placeholder="https://blossom.example.com"
                rows={2}
                className="font-mono text-xs"
              />
            )}
            {isAdmin && (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void saveMedia()}
              >
                {mediaPolicy ? "Update media servers" : "Enable media"}
              </Button>
            )}
          </div>
        </div>

        {!supported && (
          <p className="text-sm text-muted-foreground">
            This older group must be recreated. Removing it deletes its local
            state and cached media from this device.
          </p>
        )}
        {supported && isAdmin && (
          <p className="text-sm text-muted-foreground">
            {lastAdmin
              ? "Promote another member in Members before leaving."
              : "Leaving will first remove your admin role."}
          </p>
        )}
        {supported && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void retry.run()}
          >
            Retry pending changes
          </Button>
        )}
        <DialogFooter className="justify-between sm:justify-between">
          <Button
            variant="destructive"
            disabled={busy || lastAdmin}
            onClick={() => void leave()}
          >
            {busy
              ? "Working…"
              : supported
                ? "Leave group"
                : confirmRemoval
                  ? "Confirm delete local group data"
                  : "Remove local group data"}
          </Button>
          {isAdmin && (
            <Button disabled={busy} onClick={() => void save()}>
              {busy ? "Saving…" : "Save"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
