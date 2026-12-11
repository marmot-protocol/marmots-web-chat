import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { use$ } from "applesauce-react/hooks";

import type { ListedKeyPackage } from "@internet-privacy/marmot-ts/client";

import { marmotAccount$ } from "@/lib/accounts";
import type { MarmotAccount } from "@/lib/marmot/account";
import type {
  AppGroup,
  AppMarmotClient,
  InviteEntry,
} from "@/lib/marmot/types";
import type { PaginationState } from "@/lib/marmot/timeline";
import { useAsyncIterable } from "./use-async-iterable";

/** A group's private message store: an applesauce `AsyncRumorStore`. */
export type GroupStore = AppGroup["store"];

const AccountContext = createContext<MarmotAccount | null>(null);

/**
 * Provides the active account's runtime (or null while starting / signed out).
 * Subscribes to `marmotAccount$` so the tree re-renders when the account
 * switches or finishes building.
 */
export function MarmotProvider(props: { children: ReactNode }) {
  const account = use$(marmotAccount$) ?? null;
  return (
    <AccountContext.Provider value={account}>
      {props.children}
    </AccountContext.Provider>
  );
}

/**
 * The active account's runtime: pubkey, relay lists, notices, and the client.
 * @returns The account, or null when signed out or still building.
 * @example const account = useMarmotAccount();
 */
export function useMarmotAccount(): MarmotAccount | null {
  return useContext(AccountContext);
}

/**
 * The active account's Marmot client, for direct library calls.
 * @returns The client, or null when signed out or still building.
 * @example const client = useMarmotClient();
 */
export function useMarmotClient(): AppMarmotClient | null {
  return useMarmotAccount()?.client ?? null;
}

/**
 * Read loaded groups using the library's stable snapshots and change event.
 * @returns Loaded groups, or undefined until saved groups are restored.
 * @example const groups = useGroups();
 */
export function useGroups(): AppGroup[] | undefined {
  const account = useMarmotAccount();
  const restored = use$(() => account?.groupsRestored$, [account]) ?? false;
  const manager = account?.client.groups;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!manager) return () => {};
      manager.on("changed", listener);
      return () => {
        manager.off("changed", listener);
      };
    },
    [manager],
  );
  const snapshots = useSyncExternalStore(subscribe, () => manager?.snapshot);
  return useMemo(
    () => (restored ? manager?.loaded : undefined),
    [manager, restored, snapshots],
  );
}

/**
 * One loaded group, re-rendering on its state changes.
 * @param groupId - Hex group ID.
 * @returns The group, null when it is not loaded, or undefined while loading.
 * @example const group = useGroup(id);
 */
export function useGroup(
  groupId: string | undefined,
): AppGroup | null | undefined {
  const groups = useGroups();
  if (!groups) return undefined;
  return groups.find((group) => group.idStr === groupId) ?? null;
}

/**
 * The group's chat window over `group.store` and its loading state. The window
 * grows with `loadOlder`; the library's store applies new messages, fork
 * retractions and disappearing-message deletions live.
 * @param group - A loaded group.
 * @returns The window's pagination state (undefined until the first read)
 * and a loader for older messages. Read the messages with `useGroupMessages`.
 * @example
 * const { pagination, loadOlder } = useGroupTimeline(group);
 * <Button disabled={pagination?.loadingOlder} onClick={loadOlder} />
 */
export function useGroupTimeline(group: AppGroup | null | undefined): {
  pagination: PaginationState | undefined;
  loadOlder: () => void;
} {
  const account = useMarmotAccount();
  const timeline = group && account ? account.timeline(group) : undefined;
  const pagination = use$(() => timeline?.pagination$, [timeline]);
  return {
    pagination,
    loadOlder: useCallback(() => timeline?.loadOlder(), [timeline]),
  };
}

/**
 * A group's private message store (`group.store`, an applesauce
 * `AsyncRumorStore`), resolved without subscribing to group changes. Cheap
 * enough for per-message hooks.
 * @param groupId - Hex group ID.
 * @returns The store, when the group is loaded.
 * @example
 * const store = useGroupStore(groupId);
 * const parent = use$(() => store?.event(parentId), [store, parentId]);
 */
export function useGroupStore(
  groupId: string | undefined,
): GroupStore | undefined {
  const account = useMarmotAccount();
  return groupId ? account?.findGroup(groupId)?.store : undefined;
}

/**
 * The live list of this account's local key packages.
 * @returns Packages from `keyPackages.watchKeyPackages()`.
 * @example const packages = useKeyPackages();
 */
export function useKeyPackages(): ListedKeyPackage[] {
  const client = useMarmotClient();
  return useAsyncIterable<ListedKeyPackage[]>(
    (signal) =>
      client
        ? client.keyPackages.watchKeyPackages({ signal })
        : (async function* () {})(),
    [],
    [client],
  );
}

/**
 * The live unread-invite list, each annotated with `joinable`.
 * @returns Invites from `client.watchInvites()`.
 * @example const invites = useWatchedInvites();
 */
export function useWatchedInvites(): InviteEntry[] {
  const client = useMarmotClient();
  return useAsyncIterable<InviteEntry[]>(
    (signal) =>
      client ? client.watchInvites({ signal }) : (async function* () {})(),
    [],
    [client],
  );
}

/**
 * Run a user action with local pending state; failures appear in the notice banner.
 * @param fn - Action to run; receives the active account first.
 * @returns `run` (resolves to the result, or undefined on failure) and `pending`.
 * @example
 * const save = useAction((account, name: string) => account.saveProfile({ name }));
 * <Button disabled={save.pending} onClick={() => save.run(name)} />
 */
export function useAction<A extends unknown[], R>(
  fn: (account: MarmotAccount, ...args: A) => Promise<R>,
): { run: (...args: A) => Promise<R | undefined>; pending: boolean } {
  const account = useMarmotAccount();
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [count, setCount] = useState(0);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      if (!account) return undefined;
      setCount((c) => c + 1);
      try {
        return await fnRef.current(account, ...args);
      } catch (err) {
        account.notifyError(err);
        return undefined;
      } finally {
        setCount((c) => c - 1);
      }
    },
    [account],
  );
  return { run, pending: count > 0 };
}
