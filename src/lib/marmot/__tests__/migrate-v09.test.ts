import { bytesToHex } from "applesauce-core/helpers";
import { PrivateKeySigner } from "applesauce-signers";
import { EMPTY } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { memoryDatabase } from "@internet-privacy/marmot-ts";
import { createChatRumor } from "@internet-privacy/marmot-ts/client";
import { legacyKeyValueMessages } from "@internet-privacy/marmot-ts/databases/migrate-v0.9";
import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import type { NostrNetworkInterface } from "@internet-privacy/marmot-ts/client";
import type { V09Stores } from "@internet-privacy/marmot-ts/databases/migrate-v0.9";

import legacyGroup from "./fixtures/group-v0.7.json";
import {
  legacyV09Stores,
  localStorageMarker,
  runV09Migration,
  type V09MarkerStore,
  type V09MigrationMarker,
} from "@/lib/marmot/migrate-v09";

import { makeTestClient } from "./helpers";

const network: NostrNetworkInterface = {
  publish: async (relays) =>
    Object.fromEntries(
      relays.map((relay) => [relay, { ok: true, from: relay }]),
    ),
  request: async () => [],
  subscription: () => EMPTY,
  getUserInboxRelays: async () => [],
};

/** An in-memory marker store. */
function memoryMarker(): V09MarkerStore & { value: V09MigrationMarker | null } {
  return {
    value: null,
    read() {
      return this.value;
    },
    write(marker) {
      this.value = marker;
      return true;
    },
  };
}

/** A read-only IndexedDB stand-in holding the given object stores. */
function fakeDatabase(stores: Record<string, Record<string, unknown>>) {
  const modes: string[] = [];
  const request = <R>(result: R) => {
    const req = { result } as {
      result: R;
      onsuccess?: () => void;
    };
    queueMicrotask(() => req.onsuccess?.());
    return req;
  };
  const db = {
    objectStoreNames: { contains: (name: string) => name in stores },
    transaction: (name: string, mode: string) => {
      modes.push(mode);
      return {
        objectStore: () => ({
          get: (key: string) => request(stores[name][key]),
          getAllKeys: () => request(Object.keys(stores[name])),
        }),
      };
    },
  } as unknown as IDBDatabase;
  return { db, modes };
}

/** A v0.9 LocalForage store stand-in. */
function kv<T>(entries: [string, T][] = []) {
  const data = new Map<string, T>(entries);
  return {
    data,
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: T) => data.set(key, value),
    keys: async () => [...data.keys()],
  };
}

const signer = new PrivateKeySigner(
  Uint8Array.from(legacyGroup.testSecretKey.match(/../g)!, (byte) =>
    parseInt(byte, 16),
  ),
);
const groupState = () =>
  Uint8Array.from(atob(legacyGroup.state), (char) => char.charCodeAt(0));

/** Seeds the stores the 0.9 app wrote for one account. */
async function seedV09Account() {
  const pubkey = await signer.getPublicKey();
  const rumors = [
    createChatRumor({ pubkey, content: "first", created_at: 1_700_000_000 }),
    createChatRumor({ pubkey, content: "second", created_at: 1_700_000_100 }),
  ] as Rumor[];
  const messages = kv<Rumor>(
    rumors.map((rumor) => [`${legacyGroup.groupId}:${rumor.id}`, rumor]),
  );

  // A key package in the shape v0.9 stored (identical to v0.10's in memory).
  const generator = makeTestClient(network, { signer });
  const created = await generator.keyPackages.create({
    relays: ["wss://relay.test"],
  });
  const stored = await generator.keyPackages.get(created.keyPackageRef);

  const source: V09Stores = {
    groupStateStore: kv([[legacyGroup.groupId, groupState()]]),
    keyPackageStore: kv([[bytesToHex(created.keyPackageRef), stored!]]),
    inviteStore: kv([
      ["__seen", { type: "seen" as const, ids: ["aa".repeat(32)] }],
    ]),
    ingestStateStore: kv<Uint8Array>(),
    rewindStore: kv<Uint8Array>(),
    removedMarkerStore: kv<boolean>(),
    messages: legacyKeyValueMessages(messages),
  };
  return { source, rumors, keyPackageRef: created.keyPackageRef };
}

describe("v0.9 → v0.10 data migration", () => {
  it("reads only the object stores the 0.9 database has, read-only", async () => {
    const { db, modes } = fakeDatabase({
      groups: { abcd: new Uint8Array([1]) },
      invites: { __seen: { type: "seen", ids: [] } },
    });
    const source = legacyV09Stores(db)!;
    expect(source.keyPackageStore).toBeUndefined();
    expect(source.messages).toBeUndefined();
    expect(await source.groupStateStore.keys()).toEqual(["abcd"]);
    expect(await source.groupStateStore.getItem("abcd")).toEqual(
      new Uint8Array([1]),
    );
    expect(await source.inviteStore!.getItem("missing")).toBeNull();
    expect(modes.every((mode) => mode === "readonly")).toBe(true);
    expect(legacyV09Stores(fakeDatabase({ invites: {} }).db)).toBeNull();
  });

  it("keeps groups, messages and key packages, and runs only once", async () => {
    const { source, rumors, keyPackageRef } = await seedV09Account();
    const target = memoryDatabase();
    const marker = memoryMarker();

    const report = await runV09Migration({ source, target, marker });
    expect(report?.groups).toMatchObject([
      { groupId: legacyGroup.groupId, status: "migrated" },
    ]);
    expect(report?.groups[0].counts.messages).toBe(2);
    expect(report?.keyPackages.migrated).toBe(1);
    expect(report?.invites.migrated).toBe(1);
    expect(marker.value?.completedAt).toBeTypeOf("number");

    const client = makeTestClient(network, { signer, database: target });
    const [group] = await client.groups.loadAll();
    try {
      expect(group.groupData?.name).toBe("Saved with 0.7.0");
      const timeline = await group.store.getTimeline({ kinds: [9] });
      expect(timeline.map((rumor) => rumor.id).sort()).toEqual(
        rumors.map((rumor) => rumor.id).sort(),
      );
      expect(await client.keyPackages.has(keyPackageRef)).toBe(true);
    } finally {
      group.dispose();
    }

    // Completed: a later start does not copy again.
    expect(await runV09Migration({ source, target, marker })).toBeNull();
  });

  it("never re-runs a started migration, even one that failed or threw", async () => {
    const target = memoryDatabase();
    const failed = memoryMarker();
    const source: V09Stores = {
      groupStateStore: kv([["abcd", new Uint8Array([1, 2, 3])]]),
    };
    const report = await runV09Migration({ source, target, marker: failed });
    expect(report?.groups[0].status).toBe("failed");
    expect(failed.value?.completedAt).toBeTypeOf("number");
    expect(
      await runV09Migration({ source, target, marker: failed }),
    ).toBeNull();

    const thrown = memoryMarker();
    const broken: V09Stores = {
      groupStateStore: {
        getItem: async () => null,
        keys: async () => {
          throw new Error("read failed");
        },
      },
    };
    await expect(
      runV09Migration({ source: broken, target, marker: thrown }),
    ).rejects.toThrow("read failed");
    expect(thrown.value?.startedAt).toBeTypeOf("number");
    expect(thrown.value?.completedAt).toBeUndefined();
    expect(
      await runV09Migration({ source: broken, target, marker: thrown }),
    ).toBeNull();
  });

  it("keeps the marker in localStorage and refuses to start without it", async () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    });
    try {
      const marker = localStorageMarker("pk");
      expect(marker.read()).toBeNull();
      expect(marker.write({ startedAt: 1 })).toBe(true);
      expect(JSON.parse(data.get("marmot:pk:migrated-v0.10")!)).toEqual({
        startedAt: 1,
      });
      expect(marker.read()).toEqual({ startedAt: 1 });
    } finally {
      vi.unstubAllGlobals();
    }

    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    try {
      await expect(
        runV09Migration({
          source: { groupStateStore: kv<Uint8Array>() },
          target: memoryDatabase(),
          marker: localStorageMarker("pk"),
        }),
      ).rejects.toThrow("not started");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
