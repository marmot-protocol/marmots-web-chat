import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { IconTrash } from "@tabler/icons-react";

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
import { ForgetGroupDialog } from "@/components/marmot/forget-group-dialog";
import { UserAvatar, UserName } from "@/components/user";
import { useAction, useGroup, useMarmotAccount } from "@/hooks/use-marmot";
import {
  leaveGroup,
  retryPendingChanges,
  setGroupMediaPolicy,
  updateGroupInfo,
} from "@/lib/marmot/actions/group-admin";
import { groupName, isGroupClosed } from "@/lib/marmot/actions/guards";
import { dmPeer } from "@/lib/marmot/direct-messages";

/**
 * Group info modal (opened by clicking the chat title), mirroring the opentui
 * example: shows the group's name, description, epoch and member count, and —
 * for admins — lets them edit the info or leave the group. A direct message
 * shows the other person instead and has no name or description to edit. Disbanded, removed
 * and older-profile groups are read-only and can only be deleted from this device.
 * @param props.groupId - Hex group ID.
 * @param props.open - Whether the dialog is shown.
 * @param props.onOpenChange - Called to open or close the dialog.
 * @returns The dialog, or null when the group is not loaded.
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
  const leaveAction = useAction(async (account) => {
    await leaveGroup(account.client, account.group(groupId));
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
  const closed = group ? isGroupClosed(group) : false;
  // Disbanded, removed and older-profile groups can only be deleted locally.
  const readOnly = !supported || closed;
  const isAdmin =
    me && !readOnly
      ? (group?.groupData?.adminPubkeys ?? []).includes(me)
      : false;

  const lastAdmin =
    !!isAdmin &&
    !(group?.groupData?.adminPubkeys ?? []).some((pubkey) => pubkey !== me);

  const [confirmForget, setConfirmForget] = useState(false);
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
      setConfirmForget(false);
      setName(group.groupData?.name ?? "");
      setDescription(group.groupData?.description ?? "");
      setMediaServers(mediaEndpoints.join("\n"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, group]);

  // useGroup re-renders on snapshot changes; a disbanded group has no members.
  const members = group?.snapshot.members;
  const memberCount = useMemo(() => new Set(members).size, [members]);
  const epoch = group ? Number(group.snapshot.epoch) : 0;

  if (!group) return null;
  const peer = me ? dmPeer(group, me) : undefined;

  const save = async () => {
    await saveInfo.run({ name, description });
    onOpenChange(false);
  };

  const leave = async () => {
    if (!(await leaveAction.run())) return;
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
          <DialogTitle>{peer ? "Direct message" : "Group info"}</DialogTitle>
          <DialogDescription>
            {group.status === "disbanded"
              ? `This ${peer ? "conversation" : "group"} was disbanded.`
              : group.status === "removed"
                ? `You were removed from this ${peer ? "conversation" : "group"}.`
                : !supported
                  ? "This group uses an older profile and is read-only."
                  : !isAdmin && !peer
                    ? "Only admins can edit."
                    : null}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-3">
            {peer ? (
              <UserAvatar pubkey={peer} size={48} />
            ) : (
              <span className="size-12 shrink-0 overflow-hidden bg-muted">
                <Jdenticon value={group.idStr} size={48} />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">
                {peer ? <UserName pubkey={peer} /> : groupName(group)}
              </div>
              <div className="text-xs text-muted-foreground">
                epoch {epoch} · {memberCount} member
                {memberCount === 1 ? "" : "s"}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Group ID</Label>
            <div className="flex items-center gap-2 bg-muted p-2">
              <code className="min-w-0 flex-1 truncate text-xs">
                {group.idStr}
              </code>
              <CopyButton text={group.idStr} variant="ghost" size="icon" />
            </div>
          </div>

          {!closed && (
            <>
              {!peer && (
                <>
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
                </>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="gi-media">Media servers</Label>
                {!mediaPolicy && !isAdmin && (
                  <p className="text-xs text-muted-foreground">Media off</p>
                )}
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
                    {saveMediaAction.pending
                      ? "Saving…"
                      : mediaPolicy
                        ? "Update media servers"
                        : "Enable media"}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>

        {!readOnly && isAdmin && (
          <p className="text-sm text-muted-foreground">
            {lastAdmin
              ? "Promote another admin before leaving."
              : "Leaving removes your admin role."}
          </p>
        )}
        {!readOnly && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void retry.run()}
          >
            {retry.pending ? "Retrying…" : "Retry pending changes"}
          </Button>
        )}
        <DialogFooter className="justify-between sm:justify-between">
          {readOnly ? (
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => setConfirmForget(true)}
            >
              <IconTrash data-icon="inline-start" /> Delete from this device
            </Button>
          ) : (
            <Button
              variant="destructive"
              disabled={busy || lastAdmin}
              onClick={() => void leave()}
            >
              {leaveAction.pending
                ? "Leaving…"
                : peer
                  ? "Leave conversation"
                  : "Leave group"}
            </Button>
          )}
          {isAdmin && !peer && (
            <Button disabled={busy} onClick={() => void save()}>
              {saveInfo.pending ? "Saving…" : "Save"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      <ForgetGroupDialog
        groupId={groupId}
        open={confirmForget}
        onOpenChange={setConfirmForget}
        onDeleted={() => onOpenChange(false)}
      />
    </Dialog>
  );
}
