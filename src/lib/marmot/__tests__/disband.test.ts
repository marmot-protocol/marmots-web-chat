import type { NostrEvent } from "applesauce-core/helpers";
import { EMPTY } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "@internet-privacy/marmot-ts";
import type { NostrNetworkInterface } from "@internet-privacy/marmot-ts/client";

import { forgetGroup } from "@/lib/marmot/actions/group-admin";
import {
  disbandedBy,
  groupName,
  isGroupClosed,
} from "@/lib/marmot/actions/guards";
import type { AppGroup } from "@/lib/marmot/types";

import { makeTestClient } from "./helpers";

const ACTOR = "22".repeat(32);

function testNetwork(events: NostrEvent[] = []): NostrNetworkInterface {
  return {
    publish: async (relays, event) => {
      events.push(event);
      return Object.fromEntries(
        relays.map((relay) => [relay, { ok: true, from: relay }]),
      );
    },
    request: async () => [],
    subscription: () => EMPTY,
    getUserInboxRelays: async () => ["wss://inbox.test"],
  };
}

/** Put a group into the disbanded state through the library's own seam. */
async function disband(group: AppGroup, actorPubkey = ACTOR): Promise<void> {
  await group.session.persistSelectedDisband({
    actorPubkey,
    commitDigest: new Uint8Array(32).fill(7),
    parentTag: "parent",
    sourceEpoch: 0,
    terminalOutcome: "disbanded",
  });
  await group.realizeDisbandIfNeeded();
}

describe("disbanded groups", () => {
  it("keeps the name and reports who disbanded the group", async () => {
    const client = makeTestClient(testNetwork());
    const group = await client.groups.create("Book club", {
      relays: ["wss://relay.test"],
    });
    const onDisbanded = vi.fn();
    client.groups.on("disbanded", onDisbanded);
    try {
      expect(isGroupClosed(group)).toBe(false);
      expect(disbandedBy(group)).toBeUndefined();
      await disband(group);
      await vi.waitFor(() => expect(onDisbanded).toHaveBeenCalledOnce());
      expect(onDisbanded.mock.calls[0][0]).toEqual(group.id);
      expect(onDisbanded.mock.calls[0][1].actorPubkey).toBe(ACTOR);
      expect(group.status).toBe("disbanded");
      expect(group.groupData).toBeNull();
      expect(isGroupClosed(group)).toBe(true);
      expect(disbandedBy(group)).toBe(ACTOR);
      expect(groupName(group)).toBe("Book club");
    } finally {
      client.groups.off("disbanded", onDisbanded);
      group.dispose();
    }
  });

  it("forgets a disbanded group locally without publishing", async () => {
    const events: NostrEvent[] = [];
    const database = memoryDatabase();
    const client = makeTestClient(testNetwork(events), { database });
    const group = await client.groups.create("Doomed", {
      relays: ["wss://relay.test"],
    });
    await disband(group);
    const published = events.length;

    await forgetGroup(client, group);

    expect(events).toHaveLength(published);
    expect(client.groups.loaded).not.toContain(group);
    expect(
      (await client.groups.loadAll()).map((loaded) => loaded.idStr),
    ).not.toContain(group.idStr);
    expect(events).toHaveLength(published);
  });

  it("keeps a disbanded group across restart until it is forgotten", async () => {
    const network = testNetwork();
    const database = memoryDatabase();
    const client = makeTestClient(network, { database });
    const group = await client.groups.create("Archived", {
      relays: ["wss://relay.test"],
    });
    await disband(group);
    client.dispose();

    const restarted = makeTestClient(network, {
      database,
      signer: client.signer,
    });
    try {
      const [loaded] = await restarted.groups.loadAll();
      expect(loaded.idStr).toBe(group.idStr);
      expect(loaded.status).toBe("disbanded");
      expect(disbandedBy(loaded)).toBe(ACTOR);
      expect(groupName(loaded)).toBe("Archived");
    } finally {
      restarted.dispose();
    }
  });

  it("refuses to forget an active group", async () => {
    const events: NostrEvent[] = [];
    const client = makeTestClient(testNetwork(events));
    const group = await client.groups.create("Still here", {
      relays: ["wss://relay.test"],
    });
    const destroy = vi.spyOn(client.groups, "destroy");
    try {
      await expect(forgetGroup(client, group)).rejects.toThrow("Leave group");
      expect(destroy).not.toHaveBeenCalled();
      expect(client.groups.loaded).toContain(group);
    } finally {
      group.dispose();
    }
  });
});
