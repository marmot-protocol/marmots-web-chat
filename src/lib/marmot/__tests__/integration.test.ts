import type { NostrEvent } from "applesauce-core/helpers";
import { PrivateKeySigner } from "applesauce-signers";
import { EMPTY } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import {
  getGroupMemberPubkeys,
  encryptedMediaBlossomDefault,
  memoryDatabase,
  StaleMediaPreparationError,
} from "@internet-privacy/marmot-ts";
import {
  prepareMediaMessage,
  downloadMediaAttachment,
  createChatRumor,
  createApplicationMessageIntent,
  Proposals,
} from "@internet-privacy/marmot-ts/client";
import type {
  NostrNetworkInterface,
  MediaBlobTransport,
} from "@internet-privacy/marmot-ts/client";

import legacyGroup from "./fixtures/group-v0.7.json";
import { updateGroupInfo } from "@/lib/marmot/actions/group-admin";
import { runV09Migration } from "@/lib/marmot/migrate-v09";

import { makeTestClient } from "./helpers";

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

/** A v0.9-style key-value store (and migration marker) over a plain Map. */
function legacyReader<T>(data: Map<string, unknown>) {
  return {
    getItem: async (key: string) => (data.get(key) as T | undefined) ?? null,
    setItem: async (key: string, value: unknown) => data.set(key, value),
    keys: async () => [...data.keys()],
  };
}

describe("current marmot protocol integration", () => {
  it("notifies group-list subscribers when existing group metadata changes", async () => {
    const client = makeTestClient(testNetwork());
    const group = await client.groups.create("Before rename", {
      relays: ["wss://relay.test"],
    });
    const before = client.groups.snapshot;
    expect(client.groups.snapshot).toBe(before);
    expect(group.snapshot).toBe(group.snapshot);
    const changed = vi.fn();
    client.groups.on("changed", changed);
    const abort = new AbortController();
    const names: string[] = [];
    const watching = (async () => {
      for await (const groups of client.groups.watch({
        includeStateChanges: true,
        signal: abort.signal,
      })) {
        names.push(groups[0]?.groupData?.name ?? "");
      }
    })();
    try {
      await vi.waitFor(() => expect(names).toContain("Before rename"));
      await updateGroupInfo(client, group, { name: "After rename" });
      await vi.waitFor(() => expect(names).toContain("After rename"));
      expect(changed).toHaveBeenCalled();
      expect(client.groups.snapshot).not.toBe(before);
      expect(client.groups.snapshot[0].groupData?.name).toBe("After rename");
      expect(client.groups.snapshot).toBe(client.groups.snapshot);
    } finally {
      abort.abort();
      await watching;
      client.groups.off("changed", changed);
      group.dispose();
    }
  });

  it("cancels an idle per-group snapshot watcher and releases its listener", async () => {
    const client = makeTestClient(testNetwork());
    const group = await client.groups.create("Watched group", {
      relays: ["wss://relay.test"],
    });
    const abort = new AbortController();
    const listeners = group.listenerCount("changed");
    const watcher = group.watch({ signal: abort.signal });
    try {
      expect((await watcher.next()).value).toBe(group.snapshot);
      const pending = watcher.next();
      abort.abort();
      expect((await pending).done).toBe(true);
      expect(group.listenerCount("changed")).toBe(listeners);
    } finally {
      abort.abort();
      await watcher.return(undefined);
      group.dispose();
    }
  });

  it("generates current identity proofs through a signer without raw secret access", async () => {
    const client = makeTestClient(testNetwork());
    expect("key" in client.signer).toBe(false);
    await client.keyPackages.create({ relays: ["wss://relay.test"] });
    const [pkg] = await client.keyPackages.list();
    expect(pkg.nonCurrent).not.toBe(true);
    expect(pkg.published).toHaveLength(1);
  });

  it("migrates an actual 0.7.0 stored group and continues messaging on the current version", async () => {
    const legacy = new Map<string, unknown>([
      [
        legacyGroup.groupId,
        Uint8Array.from(atob(legacyGroup.state), (char) => char.charCodeAt(0)),
      ],
    ]);
    const database = memoryDatabase();
    const report = await runV09Migration({
      source: { groupStateStore: legacyReader<Uint8Array>(legacy) },
      target: database,
      marker: { read: () => null, write: () => true },
    });
    expect(report?.groups.map((group) => group.status)).toEqual(["migrated"]);
    const signer = new PrivateKeySigner(
      Uint8Array.from(legacyGroup.testSecretKey.match(/../g)!, (byte) =>
        parseInt(byte, 16),
      ),
    );
    const client = makeTestClient(testNetwork(), { database, signer });
    const [group] = await client.groups.loadAll();
    try {
      expect(group.groupData?.name).toBe("Saved with 0.7.0");
      expect(group.profileSupport.kind).toBe("supported");
      await client.groups.send(
        group.id,
        createApplicationMessageIntent(
          createChatRumor({
            pubkey: await signer.getPublicKey(),
            content: "Upgraded successfully",
          }),
        ),
      );
      expect((await group.store.getTimeline({ kinds: [9] }))[0].content).toBe(
        "Upgraded successfully",
      );
    } finally {
      group.dispose();
    }
  });

  it("decrypts source-bound media after a commit and restart, and rejects stale sends", async () => {
    const network = testNetwork();
    const stores = { database: memoryDatabase() };
    const client = makeTestClient(network, stores);
    const blobs = new Map<string, Uint8Array>();
    const transport: MediaBlobTransport = {
      upload: async ({ data, ciphertextSha256 }) => {
        const url = `https://blobs.test/${ciphertextSha256}`;
        blobs.set(url, data);
        return url;
      },
      fetch: async ({ url }) => {
        const bytes = blobs.get(url);
        if (!bytes) throw new Error("Missing blob");
        return bytes;
      },
    };
    const group = await client.groups.create("Media restart", {
      relays: ["wss://relay.test"],
      encryptedMedia: encryptedMediaBlossomDefault(["https://blobs.test"]),
    });
    let restored: typeof group | undefined;
    try {
      const prepared = await prepareMediaMessage(
        group,
        [
          {
            blob: new Blob(["private photo"], { type: "image/png" }),
            metadata: { filename: "photo.png" },
          },
        ],
        { transport, caption: "caption" },
      );
      await client.groups.send(group.id, prepared.intent);
      const source = await group.session.mediaSourceForRumor(prepared.rumor.id);
      expect(source).toBe(prepared.intent.expectedParent);
      await group.selfUpdate();
      group.dispose();
      const restarted = makeTestClient(network, {
        ...stores,
        signer: client.signer,
      });
      [restored] = await restarted.groups.loadAll();
      expect(
        await restored.session.mediaSourceForRumor(prepared.rumor.id),
      ).toBe(source);
      const media = await downloadMediaAttachment(
        restored,
        prepared.attachments[0],
        source!,
        { transport },
      );
      expect(new TextDecoder().decode(media.data)).toBe("private photo");
      await expect(
        restarted.groups.send(restored.id, prepared.intent),
      ).rejects.toBeInstanceOf(StaleMediaPreparationError);
    } finally {
      restored?.dispose();
      group.dispose();
    }
  }, 15_000);

  it("retries the original pending commit after an uncertain publication and restart", async () => {
    const events: NostrEvent[] = [];
    const network = testNetwork(events);
    const stores = { database: memoryDatabase() };
    const client = makeTestClient(network, stores);
    const group = await client.groups.create("Pending commit", {
      relays: ["wss://relay.test"],
    });
    const epoch = group.state.groupContext.epoch;
    const originalPublish = network.publish;
    let original: NostrEvent | undefined;
    network.publish = async (_relays, event) => {
      original = event;
      throw new Error("ACK lost");
    };
    let restored: typeof group | undefined;
    try {
      await expect(group.selfUpdate()).rejects.toThrow(
        "publication is uncertain",
      );
      group.dispose();
      network.publish = originalPublish;
      const restarted = makeTestClient(network, {
        ...stores,
        signer: client.signer,
      });
      [restored] = await restarted.groups.loadAll();
      await restored.retryPendingPublication();
      expect(events.at(-1)).toEqual(original);
      expect(restored.state.groupContext.epoch).toBe(epoch + 1n);
      expect(await restored.retryPendingPublication()).toEqual([]);
    } finally {
      restored?.dispose();
      group.dispose();
    }
  }, 15_000);

  it("allows an admin to step down and leave after handing over administration", async () => {
    const network = testNetwork();
    const creator = makeTestClient(network);
    const peer = makeTestClient(network);
    await peer.keyPackages.create({ relays: ["wss://relay.test"] });
    const [pkg] = await peer.keyPackages.list();
    const group = await creator.groups.create("Admin handover", {
      relays: ["wss://relay.test"],
      invitees: [pkg.published![0]],
    });
    const ownPubkey = await creator.signer.getPublicKey();
    const nextAdmin = await peer.signer.getPublicKey();
    try {
      await expect(creator.groups.leave(group.id)).rejects.toThrow();
      await creator.groups.commit(group.id, {
        extraProposals: await Proposals.proposeUpdateMetadata({
          adminPubkeys: [ownPubkey, nextAdmin],
        })(group.session.proposalContext()),
      });
      await creator.groups.commit(group.id, {
        extraProposals: await Proposals.proposeUpdateMetadata({
          adminPubkeys: [nextAdmin],
        })(group.session.proposalContext()),
      });
      expect(group.groupData?.adminPubkeys).toEqual([nextAdmin]);
      await creator.groups.leave(group.id);
      expect(await creator.groups.loadAll()).toEqual([]);
    } finally {
      group.dispose();
    }
  }, 15_000);

  it("creates founding membership, delivers a Welcome, and joins with matching state", async () => {
    const events: NostrEvent[] = [];
    const network = testNetwork(events);
    const creator = makeTestClient(network);
    const invitee = makeTestClient(network);
    await invitee.keyPackages.create({ relays: ["wss://relay.test"] });
    const [pkg] = await invitee.keyPackages.list();
    const group = await creator.groups.create("Founding members", {
      relays: ["wss://relay.test"],
      invitees: [pkg.published![0]],
    });
    expect(group.state.groupContext.epoch).toBe(1n);
    expect(group.profileSupport.kind).toBe("supported");
    expect(group.pendingWelcomes).toEqual([]);
    expect(events.filter((event) => event.kind === 445)).toHaveLength(0);
    const wraps = events.filter((event) => event.kind === 1059);
    expect(wraps).toHaveLength(1);
    await invitee.invites.ingestEvents(wraps);
    await invitee.invites.decryptGiftWraps();
    const [welcome] = await invitee.invites.getUnread();
    const { group: joined } = await invitee.joinGroupFromWelcome({
      welcomeRumor: welcome,
    });
    expect(joined.idStr).toBe(group.idStr);
    expect(joined.state.groupContext.epoch).toBe(
      group.state.groupContext.epoch,
    );
    expect(getGroupMemberPubkeys(joined.state)).toEqual(
      getGroupMemberPubkeys(group.state),
    );
    joined.dispose();
    group.dispose();
  });
});
