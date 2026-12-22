import { useNavigate } from "react-router";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { UserName } from "@/components/user";
import { useAction, useGroup, useMarmotAccount } from "@/hooks/use-marmot";
import { forgetGroup } from "@/lib/marmot/actions/group-admin";
import { groupName } from "@/lib/marmot/actions/guards";
import { dmPeer } from "@/lib/marmot/direct-messages";

/**
 * Confirm deleting a disbanded, removed or older-profile group from this
 * device, then return to the group list. Nothing is published.
 * @param props.groupId - Hex group ID.
 * @param props.open - Whether the confirmation is shown.
 * @param props.onOpenChange - Called to open or close the confirmation.
 * @param props.onDeleted - Called after the group's local data is deleted.
 * @returns The confirmation dialog, or null when the group is not loaded.
 */
export function ForgetGroupDialog({
  groupId,
  open,
  onOpenChange,
  onDeleted,
}: {
  groupId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  const navigate = useNavigate();
  const group = useGroup(groupId);
  const me = useMarmotAccount()?.pubkey;
  const forget = useAction(async (account) => {
    await forgetGroup(account.client, account.group(groupId));
    return true;
  });

  if (!group) return null;
  const peer = me ? dmPeer(group, me) : undefined;

  const confirm = async () => {
    if (!(await forget.run())) return;
    onOpenChange(false);
    onDeleted?.();
    navigate("/groups");
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => !forget.pending && onOpenChange(next)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {peer ? (
              <>
                Delete your conversation with <UserName pubkey={peer} /> from
                this device?
              </>
            ) : (
              <>Delete &ldquo;{groupName(group)}&rdquo; from this device?</>
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Messages and media are removed from this browser. Other members
            aren&apos;t notified.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={forget.pending}>
            Cancel
          </AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={forget.pending}
            onClick={() => void confirm()}
          >
            {forget.pending ? "Deleting…" : "Delete from this device"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
