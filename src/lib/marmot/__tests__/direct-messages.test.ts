import type { NostrEvent } from "applesauce-core/helpers";
import { EMPTY } from "rxjs";
import { describe, expect, it } from "vitest";
import type { NostrNetworkInterface } from "@internet-privacy/marmot-ts/client";

import { setMemberAdmin } from "@/lib/marmot/actions/group-admin";
import { createDirectMessage } from "@/lib/marmot/actions/invites";
import {
  dmPeer,
  findDirectMessage,
  groupAdmins,
  groupMembers,
  isDirectMessage,
} from "@/lib/marmot/direct-messages";
import type { AppGroup } from "@/lib/marmot/types";

import { makeTestClient } from "./helpers";

const RELAYS = ["wss://relay.test"];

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
async function disband(group: AppGroup, actorPubkey: string): Promise<void> {
  await group.session.persistSelectedDisband({
    actorPubkey,
    commitDigest: new Uint8Array(32).fill(7),
    parentTag: "parent",
    sourceEpoch: 0,
    terminalOutcome: "disbanded",
  });
  await group.realizeDisbandIfNeeded();
}

/** Two clients on one network, the second with a published KeyPackage. */
async function pair(events: NostrEvent[] = []) {
  const network = testNetwork(events);
  const creator = makeTestClient(network);
  const invitee = makeTestClient(network);
  await invitee.keyPackages.create({ relays: RELAYS });
  const [pkg] = await invitee.keyPackages.list();
  return {
    creator,
    invitee,
    keyPackage: pkg.published![0],
    me: await creator.signer.getPublicKey(),
    peer: await invitee.signer.getPublicKey(),
  };
}

describe("direct messages", () => {
  it("classifies a founding DM for the creator and the joined invitee", async () => {
    const events: NostrEvent[] = [];
    const { creator, invitee, keyPackage, me, peer } = await pair(events);
    const { group } = await createDirectMessage(creator, keyPackage, RELAYS);
    await invitee.invites.ingestEvents(events.filter((e) => e.kind === 1059));
    await invitee.invites.decryptGiftWraps();
    const [welcome] = await invitee.invites.getUnread();
    const { group: joined } = await invitee.joinGroupFromWelcome({
      welcomeRumor: welcome,
    });
    try {
      expect(isDirectMessage(group)).toBe(true);
      expect(dmPeer(group, me)).toBe(peer);
      expect(isDirectMessage(joined)).toBe(true);
      expect(dmPeer(joined, peer)).toBe(me);
      expect(findDirectMessage([group], me, peer)).toBe(group);
      expect(findDirectMessage([group], me, "33".repeat(32))).toBeUndefined();
    } finally {
      joined.dispose();
      group.dispose();
    }
  }, 30_000);

  it("createDirectMessage makes both people admins and publishes no group message", async () => {
    const events: NostrEvent[] = [];
    const { creator, keyPackage, me, peer } = await pair(events);
    const published = events.length;
    const { group, warnings } = await createDirectMessage(
      creator,
      keyPackage,
      RELAYS,
    );
    try {
      expect(warnings).toEqual([]);
      expect(new Set(group.groupData!.adminPubkeys)).toEqual(
        new Set([me, peer]),
      );
      expect(new Set(groupMembers(group))).toEqual(new Set([me, peer]));
      const created = events.slice(published);
      expect(created.some((event) => event.kind === 445)).toBe(false);
      expect(created.some((event) => event.kind === 1059)).toBe(true);
    } finally {
      group.dispose();
    }
  }, 30_000);

  it("refuses a direct message with yourself", async () => {
    const client = makeTestClient(testNetwork());
    await client.keyPackages.create({ relays: RELAYS });
    const [pkg] = await client.keyPackages.list();
    await expect(
      createDirectMessage(client, pkg.published![0], RELAYS),
    ).rejects.toThrow("yourself");
  });

  it("counts a solo create with the peer as admin as a pending DM", async () => {
    const client = makeTestClient(testNetwork());
    const me = await client.signer.getPublicKey();
    const peer = "44".repeat(32);
    const group = await client.groups.create("", {
      relays: RELAYS,
      adminPubkeys: [peer],
    });
    try {
      expect(groupMembers(group)).toEqual([me]);
      expect(groupAdmins(group)).toHaveLength(2);
      expect(isDirectMessage(group)).toBe(true);
      expect(dmPeer(group, me)).toBe(peer);
    } finally {
      group.dispose();
    }
  });

  it("does not count a plain group with one admin", async () => {
    const client = makeTestClient(testNetwork());
    const group = await client.groups.create("Book club", { relays: RELAYS });
    try {
      expect(isDirectMessage(group)).toBe(false);
      expect(dmPeer(group, await client.signer.getPublicKey())).toBe(undefined);
    } finally {
      group.dispose();
    }
  });

  it("does not count two members with one admin", async () => {
    const { creator, keyPackage } = await pair();
    const group = await creator.groups.create("", {
      relays: RELAYS,
      invitees: [keyPackage],
    });
    try {
      expect(groupMembers(group)).toHaveLength(2);
      expect(groupAdmins(group)).toHaveLength(1);
      expect(isDirectMessage(group)).toBe(false);
    } finally {
      group.dispose();
    }
  }, 30_000);

  it("still classifies a disbanded DM from its retained state", async () => {
    const { creator, keyPackage, me, peer } = await pair();
    const { group } = await createDirectMessage(creator, keyPackage, RELAYS);
    try {
      await disband(group, peer);
      expect(group.status).toBe("disbanded");
      expect(group.groupData).toBeNull();
      expect(isDirectMessage(group)).toBe(true);
      expect(dmPeer(group, me)).toBe(peer);
      // A closed DM is not offered for reuse.
      expect(findDirectMessage([group], me, peer)).toBeUndefined();
    } finally {
      group.dispose();
    }
  }, 30_000);

  it("becomes a group once the peer is demoted", async () => {
    const { creator, keyPackage, me, peer } = await pair();
    const { group } = await createDirectMessage(creator, keyPackage, RELAYS);
    try {
      expect(isDirectMessage(group)).toBe(true);
      await setMemberAdmin(creator, group, peer, false);
      expect(groupAdmins(group)).toEqual([me]);
      expect(isDirectMessage(group)).toBe(false);
      expect(dmPeer(group, me)).toBeUndefined();
    } finally {
      group.dispose();
    }
  }, 30_000);
});
