import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deleteAccountStorage } from "@/lib/marmot/account-storage";

const PK = "ab".repeat(32);
const OTHER = "cd".repeat(32);

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
}

function fakeIndexedDB(names: string[], failing: string[] = []) {
  const deleted: string[] = [];
  return {
    deleted,
    databases: vi.fn(async () => names.map((name) => ({ name, version: 1 }))),
    deleteDatabase: vi.fn((name: string) => {
      const request: {
        error: Error | null;
        onsuccess?: () => void;
        onerror?: () => void;
      } = { error: null };
      queueMicrotask(() => {
        if (failing.includes(name)) {
          request.error = new Error("boom");
          request.onerror?.();
        } else {
          deleted.push(name);
          request.onsuccess?.();
        }
      });
      return request;
    }),
  };
}

describe("deleteAccountStorage", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("deletes only the account's databases and localStorage keys", async () => {
    const idb = fakeIndexedDB([
      `marmot:${PK}`,
      `marmot:${PK}:account`,
      `marmot:${PK}:group:00ff`,
      `marmot:${PK}:media`,
      `marmot:${OTHER}:account`,
      `marmot:${PK}x`,
    ]);
    vi.stubGlobal("indexedDB", idb);
    localStorage.setItem(`marmot:${PK}:migrated-v0.10`, "{}");
    localStorage.setItem(`marmot:${OTHER}:migrated-v0.10`, "{}");
    localStorage.setItem("marmot-key-package-slot", "slot");

    expect(await deleteAccountStorage(PK)).toEqual([]);

    expect(idb.deleted.sort()).toEqual(
      [
        `marmot:${PK}`,
        `marmot:${PK}:account`,
        `marmot:${PK}:group:00ff`,
        `marmot:${PK}:media`,
      ].sort(),
    );
    expect(localStorage.getItem(`marmot:${PK}:migrated-v0.10`)).toBeNull();
    expect(localStorage.getItem(`marmot:${OTHER}:migrated-v0.10`)).toBe("{}");
    expect(localStorage.getItem("marmot-key-package-slot")).toBe("slot");
  });

  it("reports databases it could not delete", async () => {
    const idb = fakeIndexedDB(
      [`marmot:${PK}:account`, `marmot:${PK}:media`],
      [`marmot:${PK}:media`],
    );
    vi.stubGlobal("indexedDB", idb);

    const failures = await deleteAccountStorage(PK);

    expect(idb.deleted).toEqual([`marmot:${PK}:account`]);
    expect(failures).toEqual([expect.stringContaining(`marmot:${PK}:media`)]);
  });
});
