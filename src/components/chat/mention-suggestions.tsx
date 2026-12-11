import { useEffect, useRef } from "react";
import type { ProfileContent } from "applesauce-core/helpers";

import { UserAvatar } from "@/components/user";
import type { RankedSearchStatus } from "@/hooks/use-mention-search";
import {
  mentionLabel,
  npubShort,
  profileNip05,
  type ProfileCandidate,
} from "@/lib/profile-search";
import { cn } from "@/lib/utils";

/** The listbox's id, for the composer's `aria-controls`. */
export const MENTION_LISTBOX_ID = "mention-suggestions";

/** A row's id, for the composer's `aria-activedescendant`. */
export function mentionOptionId(index: number): string {
  return `${MENTION_LISTBOX_ID}-${index}`;
}

const SOURCE_LABEL: Record<ProfileCandidate["source"], string> = {
  direct: "key",
  member: "member",
  ranked: "ranked",
};

/** What the footer says about the ranked search. */
function statusText(status: RankedSearchStatus, empty: boolean): string {
  switch (status) {
    case "off":
      return "Searching this chat's members. Set a ranking service in Settings › Advanced to find others.";
    case "loading":
      return "Searching…";
    case "failed":
      return "Couldn't reach the search service. Pick a member or type an npub.";
    default:
      return empty ? "No matches" : "";
  }
}

/**
 * The `@mention` suggestion list shown above the composer. Keyboard handling
 * stays in the textarea (which keeps focus); rows choose on mouse down so the
 * textarea never blurs.
 */
export function MentionSuggestions({
  candidates,
  profiles,
  status,
  active,
  onActiveChange,
  onChoose,
}: {
  candidates: readonly ProfileCandidate[];
  profiles: ReadonlyMap<string, ProfileContent>;
  status: RankedSearchStatus;
  active: number;
  onActiveChange: (index: number) => void;
  onChoose: (pubkey: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    list.current
      ?.querySelector(`#${mentionOptionId(active)}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const footer = statusText(status, candidates.length === 0);

  return (
    <div className="absolute right-0 bottom-full left-0 z-20 mb-1 border bg-popover text-popover-foreground shadow-md">
      <div
        ref={list}
        id={MENTION_LISTBOX_ID}
        role="listbox"
        aria-label="People to mention"
        className="max-h-64 overflow-y-auto"
      >
        {candidates.map((candidate, index) => {
          const profile = profiles.get(candidate.pubkey);
          const nip05 = profileNip05(profile);
          return (
            <div
              key={candidate.pubkey}
              id={mentionOptionId(index)}
              role="option"
              aria-selected={index === active}
              className={cn(
                "flex cursor-pointer items-center gap-2 px-2 py-1.5 text-xs",
                index === active && "bg-accent text-accent-foreground",
              )}
              onMouseEnter={() => onActiveChange(index)}
              onMouseDown={(e) => {
                e.preventDefault();
                onChoose(candidate.pubkey);
              }}
            >
              <UserAvatar pubkey={candidate.pubkey} size={24} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">
                  {mentionLabel(profile, candidate.pubkey)}
                </span>
                <span className="truncate text-muted-foreground">
                  {nip05 || npubShort(candidate.pubkey)}
                </span>
              </div>
              <span className="shrink-0 text-muted-foreground">
                {SOURCE_LABEL[candidate.source]}
              </span>
            </div>
          );
        })}
      </div>
      {footer && (
        <div
          className={cn(
            "border-t px-2 py-1 text-xs text-muted-foreground",
            status === "failed" && "text-destructive",
          )}
        >
          {footer}
        </div>
      )}
    </div>
  );
}
