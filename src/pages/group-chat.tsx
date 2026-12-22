import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  IconArrowLeft,
  IconGitFork,
  IconTrash,
  IconUserPlus,
  IconUsers,
} from "@tabler/icons-react";

import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { MessageList } from "@/components/chat/message-list";
import { Button } from "@/components/ui/button";
import { Jdenticon } from "@/components/jdenticon";
import { ChatView } from "@/components/chat/chat-view";
import { InviteDialog } from "@/components/marmot/invite-dialog";
import { MembersDialog } from "@/components/marmot/members-dialog";
import { GroupInfoDialog } from "@/components/marmot/group-info-dialog";
import { ForgetGroupDialog } from "@/components/marmot/forget-group-dialog";
import { UserAvatar, UserName } from "@/components/user";
import { retryFoundingWelcome } from "@/lib/marmot/actions/invites";
import { disbandedBy, groupName } from "@/lib/marmot/actions/guards";
import { dmPeer } from "@/lib/marmot/direct-messages";
import { useAction, useGroup, useMarmotAccount } from "@/hooks/use-marmot";

export function GroupChatPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const group = useGroup(id);
  const me = useMarmotAccount()?.pubkey;
  const retryWelcome = useAction((account, pubkey: string) =>
    retryFoundingWelcome(account.client, account.group(id!), pubkey),
  );
  const [invite, setInvite] = useState(false);
  const [members, setMembers] = useState(false);
  const [info, setInfo] = useState(false);
  const [forget, setForget] = useState(false);

  if (!id) return null;

  if (!group) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {group === null ? "Group not found." : "Loading…"}
      </div>
    );
  }

  const supported = group.profileSupport.kind === "supported";
  const canChat = supported && group.status === "active";
  const disbander = disbandedBy(group);
  const peer = me ? dmPeer(group, me) : undefined;

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
        <Button
          size="icon"
          variant="ghost"
          className="md:hidden"
          title="Back"
          onClick={() => navigate("/groups")}
        >
          <IconArrowLeft />
        </Button>
        <button
          type="button"
          onClick={() => setInfo(true)}
          className="flex min-w-0 flex-1 items-center gap-2 p-1 text-left hover:bg-accent/50"
          title={peer ? "Conversation info" : "Group info"}
        >
          {peer ? (
            <UserAvatar pubkey={peer} size={32} />
          ) : (
            <span className="size-8 shrink-0 overflow-hidden bg-muted">
              <Jdenticon value={group.idStr} size={32} />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold">
              {peer ? <UserName pubkey={peer} /> : groupName(group)}
            </div>
            {!peer && group.groupData?.description && (
              <div className="truncate text-xs text-muted-foreground">
                {group.groupData.description}
              </div>
            )}
          </div>
        </button>
        {!peer && (
          <Button
            size="icon"
            variant="ghost"
            disabled={!canChat}
            title="Invite"
            onClick={() => setInvite(true)}
          >
            <IconUserPlus />
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          title="Members"
          onClick={() => setMembers(true)}
        >
          <IconUsers />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          onClick={() => navigate(`/groups/${id}/debug`)}
          title="Debug"
        >
          <IconGitFork />
        </Button>
      </header>

      {group.pendingWelcomes.length > 0 && (
        <Alert>
          <AlertTitle>Some founding invites were not delivered</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            {group.pendingWelcomes.map((outcome) => (
              <div
                key={outcome.recipient.keyPackageEventId}
                className="flex items-center gap-2"
              >
                <span className="min-w-0 flex-1 truncate">
                  {outcome.recipient.pubkey.slice(0, 12)}…{" "}
                  {outcome.kind === "failed" && outcome.error}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={retryWelcome.pending}
                  onClick={() =>
                    void retryWelcome.run(outcome.recipient.pubkey)
                  }
                >
                  Retry delivery
                </Button>
              </div>
            ))}
          </AlertDescription>
        </Alert>
      )}
      {!canChat && (
        <Alert>
          <AlertTitle>
            {group.status === "disbanded"
              ? "Group disbanded"
              : group.status === "removed"
                ? "Removed from group"
                : "Older group profile"}
          </AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            {group.status === "disbanded" && disbander && (
              <p>
                By <UserName pubkey={disbander} className="font-medium" />
              </p>
            )}
            {group.status === "active" && <p>Read-only. Recreate to chat.</p>}
            <Button
              size="sm"
              variant="destructive"
              onClick={() => setForget(true)}
            >
              <IconTrash data-icon="inline-start" /> Delete from this device
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="min-h-0 flex-1">
        {canChat ? (
          <ChatView key={id} groupId={id} />
        ) : (
          <div className="flex h-full flex-col">
            <MessageList groupId={id} readOnly />
          </div>
        )}
      </div>

      <InviteDialog groupId={id} open={invite} onOpenChange={setInvite} />
      <MembersDialog groupId={id} open={members} onOpenChange={setMembers} />
      <GroupInfoDialog groupId={id} open={info} onOpenChange={setInfo} />
      <ForgetGroupDialog groupId={id} open={forget} onOpenChange={setForget} />
    </div>
  );
}
