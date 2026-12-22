import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import {
  IconChevronDown,
  IconChevronRight,
  IconInbox,
  IconMessage,
  IconPlus,
  IconQrcode,
  IconSettings,
  IconUsersGroup,
} from "@tabler/icons-react";

import { useIsMobile } from "@/hooks/use-mobile";
import { MyQrDialog } from "@/components/marmot/my-qr-dialog";

import { cn } from "@/lib/utils";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Jdenticon } from "@/components/jdenticon";
import { UserAvatar, UserName } from "@/components/user";
import { use$ } from "applesauce-react/hooks";

import {
  useGroups,
  useKeyPackages,
  useMarmotAccount,
  useWatchedInvites,
} from "@/hooks/use-marmot";
import { summarizeKeyPackages } from "@/lib/marmot/key-packages";
import { groupName, isGroupClosed } from "@/lib/marmot/actions/guards";
import { dmPeer, isDirectMessage } from "@/lib/marmot/direct-messages";
import { sidebarTab$ } from "@/lib/settings";
import { NewGroupDialog } from "@/components/marmot/new-group-dialog";
import { NewDirectMessageDialog } from "@/components/marmot/new-direct-message-dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import type { AppGroup } from "@/lib/marmot/types";
import type { SidebarTab } from "@/lib/settings";

/** Whether a group belongs on the "dm" or the "groups" sidebar tab. */
function sidebarTabOf(group: AppGroup): SidebarTab {
  return isDirectMessage(group) ? "dm" : "groups";
}

function GroupLink({
  group,
  me,
  muted,
}: {
  group: AppGroup;
  me?: string;
  muted?: boolean;
}) {
  const peer = me ? dmPeer(group, me) : undefined;
  return (
    <NavLink
      to={`/groups/${group.idStr}`}
      className={({ isActive }) =>
        cn(
          "flex items-center gap-2 px-2 py-1.5 text-sm",
          isActive ? "bg-accent" : "hover:bg-accent/50",
          muted && "text-muted-foreground",
        )
      }
    >
      {peer ? (
        <>
          <UserAvatar
            pubkey={peer}
            size={32}
            className={cn(muted && "opacity-50 grayscale")}
          />
          <UserName pubkey={peer} className="truncate" />
        </>
      ) : (
        <>
          <span
            className={cn(
              "size-8 shrink-0 overflow-hidden bg-muted",
              muted && "opacity-50 grayscale",
            )}
          >
            <Jdenticon value={group.idStr} size={32} />
          </span>
          <span className="truncate">{groupName(group)}</span>
        </>
      )}
    </NavLink>
  );
}

function GroupList({ tab, me }: { tab: SidebarTab; me?: string }) {
  const groups = (useGroups() ?? []).filter(
    (group) => sidebarTabOf(group) === tab,
  );
  const location = useLocation();
  const [showClosed, setShowClosed] = useState(false);
  const active = groups.filter((group) => !isGroupClosed(group));
  const closed = groups.filter(isGroupClosed);
  // Open the section when one of its groups is opened, e.g. from a link.
  const viewingClosed = closed.some((group) =>
    location.pathname.startsWith(`/groups/${group.idStr}`),
  );
  useEffect(() => {
    if (viewingClosed) setShowClosed(true);
  }, [viewingClosed]);

  return (
    <div className="space-y-0.5">
      {active.length === 0 ? (
        <p className="px-2 py-1.5 text-sm text-muted-foreground">
          {tab === "dm" ? "No direct messages" : "No groups"}
        </p>
      ) : (
        active.map((group) => (
          <GroupLink key={group.idStr} group={group} me={me} />
        ))
      )}
      {closed.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={showClosed}
            onClick={() => setShowClosed(!showClosed)}
            className="flex w-full items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent/50"
          >
            {showClosed ? (
              <IconChevronDown size={14} />
            ) : (
              <IconChevronRight size={14} />
            )}
            <span className="flex-1 text-left">Disbanded / removed</span>
            <span>{closed.length}</span>
          </button>
          {showClosed &&
            closed.map((group) => (
              <GroupLink key={group.idStr} group={group} me={me} muted />
            ))}
        </>
      )}
    </div>
  );
}

export function AppLayout() {
  const account = useMarmotAccount();
  const notices = use$(() => account?.notices$, [account]);
  const packages = useKeyPackages();
  const invites = useWatchedInvites().filter((entry) => entry.joinable);
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const location = useLocation();
  const [newGroup, setNewGroup] = useState(false);
  const [newDm, setNewDm] = useState(false);
  const tab = use$(sidebarTab$) ?? "dm";
  const groups = useGroups();
  // Show the tab the open group belongs to, e.g. after following a link.
  const openGroup = groups?.find((group) =>
    location.pathname.startsWith(`/groups/${group.idStr}`),
  );
  const openTab = openGroup ? sidebarTabOf(openGroup) : undefined;
  useEffect(() => {
    if (openTab) sidebarTab$.next(openTab);
  }, [openTab]);
  const [dismissedStatus, setDismissedStatus] = useState(-1);
  const notice = [...(notices ?? [])]
    .reverse()
    .find((line) => line.level !== "info" && line.id > dismissedStatus);
  const [showQr, setShowQr] = useState(false);
  useEffect(() => setDismissedStatus(-1), [account]);

  // On mobile, show the sidebar OR the detail pane, never both. The list lives
  // at /groups; everything else (a group chat, settings) is a detail view.
  const onListRoute = location.pathname === "/groups";
  const showSidebar = !isMobile || onListRoute;
  const showMain = !isMobile || !onListRoute;

  return (
    <div className="flex h-dvh flex-col">
      {notice && (
        <Alert
          className="max-h-40 shrink-0 overflow-y-auto"
          variant={notice.level === "error" ? "destructive" : "default"}
        >
          <AlertTitle>
            {notice.level === "error" ? "Action failed" : "Needs attention"}
          </AlertTitle>
          <AlertDescription className="flex items-center gap-2">
            <span className="min-w-0 flex-1">{notice.text}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDismissedStatus(notice.id)}
            >
              Dismiss
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            "flex shrink-0 flex-col border-r",
            isMobile ? "w-full" : "w-80",
            !showSidebar && "hidden",
          )}
        >
          <div className="flex h-14 shrink-0 items-center justify-between border-b px-3">
            <span className="font-semibold">Marmot Chat</span>
            <Button
              size="icon"
              variant="ghost"
              title={tab === "dm" ? "New direct message" : "New group"}
              onClick={() =>
                tab === "dm" ? setNewDm(true) : setNewGroup(true)
              }
            >
              <IconPlus />
            </Button>
          </div>
          <Tabs
            value={tab}
            onValueChange={(value) => sidebarTab$.next(value as SidebarTab)}
            className="border-b"
          >
            <TabsList variant="line" className="w-full">
              <TabsTrigger value="dm">
                <IconMessage /> Direct messages
              </TabsTrigger>
              <TabsTrigger value="groups">
                <IconUsersGroup /> Groups
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex-1 space-y-4 overflow-y-auto p-2">
            {invites.length > 0 && (
              <NavLink
                to="/invites"
                aria-label={`Invites, ${invites.length} unread`}
                className={({ isActive }) =>
                  cn(
                    "flex items-center gap-2 px-2 py-2 text-sm",
                    isActive ? "bg-accent" : "hover:bg-accent/50",
                  )
                }
              >
                <IconInbox className="size-4" />
                <span className="flex-1">Invites</span>
                <Badge>{invites.length}</Badge>
              </NavLink>
            )}
            <GroupList tab={tab} me={account?.pubkey} />
          </div>

          <div className="flex items-center gap-2 border-t p-2">
            {account && (
              <>
                <UserAvatar pubkey={account.pubkey} size={32} />
                <div className="min-w-0 flex-1">
                  <UserName
                    pubkey={account.pubkey}
                    className="block truncate text-sm font-medium"
                  />
                  <span className="text-xs text-muted-foreground">
                    {summarizeKeyPackages(packages, account.clientId).unused}{" "}
                    key package(s)
                  </span>
                </div>
              </>
            )}
            <Button
              size="icon"
              variant="ghost"
              title="Show my invite QR"
              onClick={() => setShowQr(true)}
            >
              <IconQrcode />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              title="Settings"
              onClick={() => navigate("/settings")}
            >
              <IconSettings />
            </Button>
          </div>
        </aside>

        <main className={cn("flex-1 overflow-hidden", !showMain && "hidden")}>
          <Outlet />
        </main>

        <NewGroupDialog open={newGroup} onOpenChange={setNewGroup} />
        <NewDirectMessageDialog open={newDm} onOpenChange={setNewDm} />
        {account && (
          <MyQrDialog
            npub={account.npub}
            open={showQr}
            onOpenChange={setShowQr}
          />
        )}
      </div>
    </div>
  );
}
