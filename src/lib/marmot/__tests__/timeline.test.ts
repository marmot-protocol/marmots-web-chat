import { describe, expect, it, vi } from "vitest";
import { AsyncRumorStore } from "applesauce-core/event-store";
import { getEventHash, type Rumor } from "applesauce-core/helpers/event";
import {
  RumorDatabase,
  memoryGroupDatabase,
} from "@internet-privacy/marmot-ts";
import { Observable, Subject, firstValueFrom, filter } from "rxjs";

import {
  GroupTimeline,
  type TimelineSource,
  type TimelineState,
} from "@/lib/marmot/timeline";

function rumor(index: number, kind = 9, created_at = 100): Rumor {
  const draft = {
    pubkey: "11".repeat(32),
    kind,
    content: String(index),
    created_at,
    tags: [],
  };
  return { ...draft, id: getEventHash(draft) };
}

/** An applesauce store over a Marmot group database, as `group.store` is. */
function fixture() {
  const store = new AsyncRumorStore({
    database: new RumorDatabase(memoryGroupDatabase()),
  });
  const onError = vi.fn();
  const timeline = new GroupTimeline(store, { onError });
  const states: TimelineState[] = [];
  const latest = () => states.at(-1);
  /** Subscribe after seeding: the initial read sizes the window. */
  const watch = () => timeline.state$.subscribe((state) => states.push(state));
  return { store, timeline, onError, states, latest, watch };
}

describe("group chat window over group.store", () => {
  it("grows the window without skipping messages that share a boundary timestamp", async () => {
    const { store, timeline, latest, onError, watch } = fixture();
    const messages = Array.from({ length: 75 }, (_, index) => rumor(index));
    // Reactions are read per message, so they never count toward the window.
    for (let index = 0; index < 10; index++) await store.add(rumor(index, 7));
    for (const item of messages) await store.add(item);
    const subscription = watch();
    try {
      await vi.waitFor(() => expect(latest()?.messages).toHaveLength(50));
      expect(latest()?.exhausted).toBe(false);
      timeline.loadOlder();
      expect(latest()?.loadingOlder).toBe(true);
      await vi.waitFor(() => expect(latest()?.messages).toHaveLength(75));
      expect(new Set(latest()!.messages.map((item) => item.id))).toEqual(
        new Set(messages.map((item) => item.id)),
      );
      expect(latest()).toMatchObject({ exhausted: true, loadingOlder: false });
      timeline.loadOlder();
      expect(latest()?.loadingOlder).toBe(false);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      subscription.unsubscribe();
      timeline.dispose();
    }
  });

  it("orders messages oldest first and applies live inserts", async () => {
    const { store, timeline, latest, watch } = fixture();
    await store.add(rumor(1, 9, 200));
    await store.add(rumor(2, 9, 100));
    const subscription = watch();
    try {
      await vi.waitFor(() => expect(latest()?.messages).toHaveLength(2));
      expect(latest()!.messages.map((item) => item.created_at)).toEqual([
        100, 200,
      ]);
      expect(latest()?.exhausted).toBe(true);
      const next = rumor(3, 9, 300);
      await store.add(next);
      await vi.waitFor(() => expect(latest()?.messages.at(-1)).toEqual(next));
    } finally {
      subscription.unsubscribe();
      timeline.dispose();
    }
  });

  it("drops retracted and expired messages as the store removes them", async () => {
    const { store, timeline, latest, watch } = fixture();
    for (let index = 0; index < 5; index++) await store.add(rumor(index));
    const subscription = watch();
    try {
      await vi.waitFor(() => expect(latest()?.messages).toHaveLength(5));
      const removed = latest()!.messages[2];
      await store.remove(removed.id);
      await vi.waitFor(() => expect(latest()?.messages).toHaveLength(4));
      expect(latest()!.messages.map((item) => item.id)).not.toContain(
        removed.id,
      );
      await store.removeByFilters({});
      await vi.waitFor(() => expect(latest()?.messages).toEqual([]));
    } finally {
      subscription.unsubscribe();
      timeline.dispose();
    }
  });

  it("keeps the window size across resubscription and reads only while observed", async () => {
    const store = new AsyncRumorStore({
      database: new RumorDatabase(memoryGroupDatabase()),
    });
    for (let index = 0; index < 60; index++) await store.add(rumor(index));
    const reads: number[] = [];
    let open = 0;
    const source: TimelineSource = {
      timeline: (filters) =>
        new Observable<Rumor[]>((subscriber) => {
          reads.push(filters.limit ?? 0);
          open++;
          const inner = store.timeline(filters).subscribe(subscriber);
          return () => {
            open--;
            inner.unsubscribe();
          };
        }),
    };
    const timeline = new GroupTimeline(source, { onError: vi.fn() });
    expect(reads).toEqual([]);
    let state = await firstValueFrom(timeline.state$);
    expect(state.messages).toHaveLength(50);
    expect(open).toBe(0);
    const first = timeline.state$.subscribe();
    await firstValueFrom(timeline.state$);
    timeline.loadOlder();
    state = await firstValueFrom(
      timeline.state$.pipe(filter((next) => !next.loadingOlder)),
    );
    expect(state.messages).toHaveLength(60);
    first.unsubscribe();
    expect(open).toBe(0);
    state = await firstValueFrom(timeline.state$);
    expect(state.messages).toHaveLength(60);
    expect(reads.at(-1)).toBe(100);
    timeline.dispose();
    timeline.dispose();
  });

  it("reports read failures and clears the loading state", async () => {
    const failures = new Subject<Rumor[]>();
    let call = 0;
    const source: TimelineSource = {
      timeline: () =>
        call++ === 0
          ? new Observable<Rumor[]>((subscriber) =>
              subscriber.next(Array.from({ length: 50 }, (_, i) => rumor(i))),
            )
          : failures,
    };
    const onError = vi.fn();
    const timeline = new GroupTimeline(source, { onError });
    const states: TimelineState[] = [];
    const subscription = timeline.state$.subscribe((s) => states.push(s));
    timeline.loadOlder();
    expect(states.at(-1)?.loadingOlder).toBe(true);
    failures.error(new Error("database closed"));
    expect(onError).toHaveBeenCalledWith(new Error("database closed"));
    expect(states.at(-1)).toMatchObject({ loadingOlder: false });
    expect(states.at(-1)?.messages).toHaveLength(50);
    subscription.unsubscribe();
    timeline.dispose();
  });

  it("completes subscribers on disposal", async () => {
    const { store, timeline, states, watch } = fixture();
    const complete = vi.fn();
    watch();
    timeline.state$.subscribe({ complete });
    timeline.dispose();
    expect(complete).toHaveBeenCalledOnce();
    await store.add(rumor(1));
    await Promise.resolve();
    expect(states.every((state) => state.messages.length === 0)).toBe(true);
  });
});
