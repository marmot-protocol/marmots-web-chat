import type { AppGroup as MarmotGroup } from "@/lib/marmot/types";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { IconArrowLeft } from "@tabler/icons-react";
import { use$ } from "applesauce-react/hooks";

import type { ForkTreeNodeView } from "@internet-privacy/marmot-ts/client";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ForkGraph } from "@/components/marmot/fork-graph";
import { useGroup } from "@/hooks/use-marmot";
import { groupName } from "@/lib/marmot/actions/guards";
import { useGroupDebug } from "@/hooks/use-group-debug";
import { debugMode$ } from "@/lib/settings";

export function GroupDebugPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const debugEnabled = use$(debugMode$) ?? false;
  const group = useGroup(id);

  if (!id) return null;
  if (!group) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {group === null ? "Group not found." : "Loading…"}
      </div>
    );
  }

  return (
    <GroupDebugView
      groupId={id}
      group={group}
      debugEnabled={debugEnabled}
      navigate={navigate}
    />
  );
}

function GroupDebugView({
  groupId,
  group,
  debugEnabled,
  navigate,
}: {
  groupId: string;
  group: MarmotGroup;
  debugEnabled: boolean;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const { view, pending, epoch, convergenceStatus, lifecycle } =
    useGroupDebug(group);
  const [selected, setSelected] = useState<ForkTreeNodeView | null>(null);

  const forkCount = view.tips.length;
  const name = groupName(group);

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
        <Button
          size="icon"
          variant="ghost"
          onClick={() => navigate(`/groups/${groupId}`)}
          title="Back to chat"
        >
          <IconArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{name} — debug</div>
          <div className="truncate font-mono text-xs text-muted-foreground">
            {group.idStr}
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="w-full min-w-0 space-y-4 p-4">
          {!debugEnabled && (
            <div className="bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              Debug mode off: fork history resets on reload.
            </div>
          )}

          {/* Live status */}
          <div className="flex flex-wrap gap-2">
            <Stat label="epoch" value={String(epoch)} />
            <Stat label="convergence" value={convergenceStatus} />
            <Stat label="lifecycle" value={lifecycle} />
            <Stat
              label="branches"
              value={String(forkCount)}
              highlight={forkCount > 1}
            />
            <Stat label="nodes" value={String(view.nodes.length)} />
            <Stat
              label="pending"
              value={String(pending.length)}
              highlight={pending.length > 0}
            />
          </div>

          {forkCount > 1 && (
            <div className="bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
              {forkCount} competing branches. Filled nodes are canonical.
            </div>
          )}

          {/* Fork graph */}
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">Fork history</h2>
            <ForkGraph
              view={view}
              selectedTag={selected?.tag}
              onSelect={setSelected}
            />
            {selected && <NodeDetail node={selected} />}
          </section>

          {/* Pending / undecryptable events */}
          <section className="space-y-2">
            <h2 className="text-sm font-semibold">
              Pending events{" "}
              <span className="font-normal text-muted-foreground">
                ({pending.length})
              </span>
            </h2>
            {pending.length === 0 ? (
              <p className="text-xs text-muted-foreground">None</p>
            ) : (
              <ul className="divide-y">
                {pending.map((event) => (
                  <li
                    key={event.id}
                    className="flex items-center justify-between gap-2 py-2 font-mono text-xs"
                  >
                    <span className="truncate text-muted-foreground">
                      {event.id.slice(0, 16)}…
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      kind {event.kind} ·{" "}
                      {new Date(event.created_at * 1000).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  highlight,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={"px-3 py-1.5 " + (highlight ? "bg-amber-500/10" : "bg-muted")}
    >
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="font-mono text-sm">{value}</div>
    </div>
  );
}

function NodeDetail({ node }: { node: ForkTreeNodeView }) {
  return (
    <div className="space-y-1.5 bg-muted p-3 text-xs">
      <div className="flex items-center gap-2">
        <span className="font-semibold">epoch {node.epoch}</span>
        {node.isCanonicalTip && <Badge>live tip</Badge>}
        {node.canonical && !node.isCanonicalTip && (
          <Badge variant="secondary">canonical</Badge>
        )}
        {node.isTip && !node.isCanonicalTip && (
          <Badge variant="outline">abandoned fork head</Badge>
        )}
        {node.childTags.length > 1 && (
          <Badge variant="outline">fork point</Badge>
        )}
      </div>
      <Row label="tag" value={node.tag} />
      {node.parentTag && <Row label="parent" value={node.parentTag} />}
      <Row
        label="children"
        value={
          node.childTags.length
            ? node.childTags.map((t) => t.slice(0, 8)).join(", ")
            : "— (tip)"
        }
      />
      {node.commit && (
        <Row
          label="commit"
          value={`${node.commit.digestHex.slice(0, 12)}…${
            node.commit.senderLeafIndex !== undefined
              ? ` · leaf ${node.commit.senderLeafIndex}`
              : ""
          }`}
        />
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-all font-mono">{value}</span>
    </div>
  );
}
