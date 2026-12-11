import type { Rumor } from "applesauce-common/helpers/gift-wrap";
import type { MarmotDatabase } from "@internet-privacy/marmot-ts";
import {
  legacyKeyValueMessages,
  migrateV09Database,
  type LegacyKeyValueReader,
  type V09MigrationReport,
  type V09Stores,
} from "@internet-privacy/marmot-ts/databases/migrate-v0.9";

/**
 * The LocalForage (IndexedDB) database marmot-ts 0.9 versions of this app used
 * for one account. Each v0.9 store was an object store inside it.
 */
function legacyDatabaseName(pubkey: string): string {
  return `marmot:${pubkey}`;
}

/** How long to wait for another tab's migration before skipping this start. */
const LOCK_TIMEOUT_MS = 30_000;

/** What {@link runV09Migration} records about the one migration run. */
export interface V09MigrationMarker {
  /** Unix ms when the run started; recorded before any data is copied. */
  startedAt: number;
  /** Unix ms when the run resolved; absent if it threw or was interrupted. */
  completedAt?: number;
}

/** Where the migration marker is kept, outside the legacy database. */
export interface V09MarkerStore {
  read(): V09MigrationMarker | null;
  /** @returns Whether the marker was persisted. */
  write(marker: V09MigrationMarker): boolean;
}

/**
 * The account's migration marker in `localStorage`
 * (`marmot:<pubkey>:migrated-v0.10`).
 * @param pubkey - Account the marker belongs to.
 * @returns A marker store; reads as absent and refuses writes when
 * `localStorage` is unavailable.
 */
export function localStorageMarker(pubkey: string): V09MarkerStore {
  const key = `marmot:${pubkey}:migrated-v0.10`;
  return {
    read() {
      try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as V09MigrationMarker) : null;
      } catch {
        return null;
      }
    },
    write(marker) {
      try {
        localStorage.setItem(key, JSON.stringify(marker));
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Read-only key/value access to one object store of an open database. */
function objectStoreReader<T>(
  db: IDBDatabase,
  storeName: string,
): LegacyKeyValueReader<T> {
  const request = <R>(run: (store: IDBObjectStore) => IDBRequest<R>) =>
    new Promise<R>((resolve, reject) => {
      const req = run(
        db.transaction(storeName, "readonly").objectStore(storeName),
      );
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  return {
    // LocalForage stored values as-is with string keys, and `null` as undefined.
    getItem: async (key) => ((await request((s) => s.get(key))) as T) ?? null,
    keys: async () =>
      (await request((s) => s.getAllKeys())).map((key) => String(key)),
  };
}

/**
 * The v0.9 stores this app constructed its `MarmotClient` with, read from the
 * LocalForage database's object stores. Store names match the 0.9 `setup.ts`;
 * messages were kept in one shared store keyed `<groupHex>:<rumorId>`. Stores
 * the database does not have are left out, so nothing is ever created. The 0.9
 * media plaintext cache (`media`) has no v0.10 home and is left untouched.
 * @param db - The open legacy database; the caller closes it.
 * @returns Read-only sources for {@link migrateV09Database}, or `null` when
 * the database holds no group store.
 */
export function legacyV09Stores(db: IDBDatabase): V09Stores | null {
  const has = (name: string) => db.objectStoreNames.contains(name);
  const store = <T>(name: string) =>
    has(name) ? objectStoreReader<T>(db, name) : undefined;
  if (!has("groups")) return null;
  const messages = store<Rumor>("messages");
  return {
    groupStateStore: objectStoreReader(db, "groups"),
    keyPackageStore: store("keypackages"),
    inviteStore: store("invites"),
    ingestStateStore: store("ingest"),
    rewindStore: store("rewind"),
    removedMarkerStore: store("removed"),
    messages: messages && legacyKeyValueMessages(messages),
  };
}

/**
 * Opens an existing legacy database without a version, so no upgrade runs and
 * no object store is created. A missing database is not created either: its
 * upgrade transaction is aborted.
 * @param name - Database name.
 * @returns The open database, or `null` when it does not exist.
 */
function openExistingDatabase(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    let missing = false;
    const req = indexedDB.open(name);
    req.onupgradeneeded = () => {
      missing = true;
      req.transaction?.abort();
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = (event) => {
      if (missing) {
        event.preventDefault();
        resolve(null);
      } else reject(req.error);
    };
    req.onblocked = () => reject(new Error(`${name} is blocked`));
  });
}

/** Options for {@link runV09Migration}. */
export interface RunV09MigrationOptions {
  /** The account's v0.9 stores. */
  source: V09Stores;
  /** The v0.10 database the client will open. */
  target: MarmotDatabase;
  /** Where the run is recorded. */
  marker: V09MarkerStore;
  /** Extra relays for recovering v0.9 backfill cursors. */
  knownRelays?: string[];
}

/**
 * Copies v0.9 data into a v0.10 database, at most once. The source is only
 * read. The marker is written before copying starts and any started run is
 * final, even one that threw: a later run cannot tell key packages or invites
 * the client has since deleted from ones never copied, and would restore them.
 * Groups that failed are reported, not retried. Must run before any
 * `MarmotClient` opens `target`.
 * @param options - Source stores, target database, and marker store.
 * @returns The library report, or `null` when a run already started.
 */
export async function runV09Migration({
  source,
  target,
  marker,
  knownRelays,
}: RunV09MigrationOptions): Promise<V09MigrationReport | null> {
  if (marker.read()) return null;
  const startedAt = Date.now();
  if (!marker.write({ startedAt }))
    throw new Error(
      "cannot record the migration in localStorage, so it was not started",
    );
  const report = await migrateV09Database(source, target, { knownRelays });
  marker.write({ startedAt, completedAt: Date.now() });
  return report;
}

/** Whether the browser may have the account's v0.9 database. */
async function mayHaveLegacyDatabase(pubkey: string): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  if (typeof indexedDB.databases !== "function") return true;
  try {
    const name = legacyDatabaseName(pubkey);
    return (await indexedDB.databases()).some((db) => db.name === name);
  } catch {
    return true;
  }
}

/**
 * Migrates an account's v0.9 LocalForage data into its v0.10 database, once.
 * The old database is opened read-only and left unchanged. Concurrent tabs are
 * serialized with a Web Lock when available; a tab that waits longer than
 * {@link LOCK_TIMEOUT_MS} throws and retries on its next start. Call before
 * constructing the `MarmotClient`.
 * @param pubkey - Account whose data to migrate.
 * @param target - The account's v0.10 database.
 * @param knownRelays - Extra relays for recovering backfill cursors.
 * @returns The report of a run that did work, or `null` when there was nothing
 * to migrate or a run had already started.
 */
export async function migrateV09Account(
  pubkey: string,
  target: MarmotDatabase,
  knownRelays?: string[],
): Promise<V09MigrationReport | null> {
  const marker = localStorageMarker(pubkey);
  if (marker.read()) return null;
  if (!(await mayHaveLegacyDatabase(pubkey))) return null;
  const run = async () => {
    // Another tab may have run it while this one waited for the lock.
    if (marker.read()) return null;
    const db = await openExistingDatabase(legacyDatabaseName(pubkey));
    if (!db) return null;
    try {
      const source = legacyV09Stores(db);
      if (!source) return null;
      return await runV09Migration({ source, target, marker, knownRelays });
    } finally {
      db.close();
    }
  };
  if (typeof navigator === "undefined" || !navigator.locks) return run();
  try {
    return await navigator.locks.request(
      `marmot-migrate-v09:${pubkey}`,
      { signal: AbortSignal.timeout(LOCK_TIMEOUT_MS) },
      run,
    );
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    )
      throw new Error(
        "another tab is still migrating; skipped for now and will retry on the next start",
      );
    throw error;
  }
}

/**
 * Summarizes a migration report as warning lines for the notice banner.
 * @param report - Result of {@link migrateV09Account}.
 * @returns One line per failed or degraded group plus account warnings.
 */
export function describeV09MigrationIssues(
  report: V09MigrationReport,
): string[] {
  const lines: string[] = [];
  for (const group of report.groups) {
    const id = group.groupId.slice(0, 8);
    if (group.status === "failed")
      lines.push(
        `Group ${id} could not be migrated from the previous version: ${group.warnings.join("; ") || "unknown error"}`,
      );
    else if (group.status === "stateOnly")
      lines.push(
        `Group ${id} was migrated without its fork history; earlier forks cannot be recovered.`,
      );
  }
  for (const warning of report.warnings)
    lines.push(`Migration warning: ${warning}`);
  return lines;
}
