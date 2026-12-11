import { getEventPointerFromQTag } from "applesauce-core/helpers/pointers";
import { getNip10References } from "applesauce-common/helpers/threading";
import { kinds, type Rumor } from "applesauce-core/helpers/event";
import { use$ } from "applesauce-react/hooks";

import { useGroupStore, useMarmotAccount } from "./use-marmot";

/**
 * Read the group's chat window, oldest first: the latest messages plus any
 * pages loaded with `useGroupTimeline(group).loadOlder`. Removals from the
 * library's store (fork retractions, expired disappearing messages) drop out live.
 * @param groupId - Group whose chat window to observe.
 * @returns The loaded chat window, updated reactively.
 * @example const messages = useGroupMessages(groupId);
 */
export function useGroupMessages(groupId: string | undefined): Rumor[] {
  const account = useMarmotAccount();
  const group = groupId ? account?.findGroup(groupId) : undefined;
  const timeline = group && account ? account.timeline(group) : undefined;
  return use$(() => timeline?.messages$, [timeline]) ?? EMPTY_MESSAGES;
}

const EMPTY_MESSAGES: Rumor[] = [];

/**
 * Read the parent using Applesauce's NIP-C7 pointer and NIP-10 helpers.
 * @param message - Private chat rumor.
 * @returns The parent ID, or null for an unthreaded message.
 */
export function getReplyToId(message: Rumor): string | null {
  const quote = message.tags.find((tag) => tag[0] === "q");
  const thread = getNip10References(message);
  return (
    (quote && getEventPointerFromQTag(quote)?.id) ||
    thread.reply?.e?.id ||
    thread.root?.e?.id ||
    null
  );
}

/**
 * Reactively resolve a rumor from the private group store.
 * @param groupId - Owning group.
 * @param eventId - Canonical rumor ID, or null.
 * @returns The loaded rumor, when available.
 * @example const parent = useGroupEvent(groupId, replyToId);
 */
export function useGroupEvent(
  groupId: string,
  eventId: string | null,
): Rumor | undefined {
  const store = useGroupStore(groupId);
  return use$(
    () => (store && eventId ? store.event(eventId) : undefined),
    [store, eventId],
  );
}

/**
 * Read reactions to a message from the private group store.
 * @param groupId - Owning group.
 * @param messageId - Canonical target rumor ID.
 * @returns Matching reaction rumors.
 * @example const reactions = useMessageReactions(groupId, message.id);
 */
export function useMessageReactions(
  groupId: string,
  messageId: string,
): Rumor[] {
  const store = useGroupStore(groupId);
  const reactions = use$(
    () =>
      store
        ? store.timeline({ kinds: [kinds.Reaction], "#e": [messageId] })
        : undefined,
    [store, messageId],
  );
  return reactions ?? [];
}
