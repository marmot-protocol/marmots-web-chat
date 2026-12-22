/**
 * Every browser store an account's Marmot data lives under shares the
 * `marmot:<pubkey>` prefix (see `setup.ts`): the account database
 * (`…:account`, key packages with private keys and invites), one database per
 * group (`…:group:<id>`), the decrypted media cache (`…:media`), the legacy
 * v0.9 LocalForage database (exactly `marmot:<pubkey>`), and `localStorage`
 * keys such as the v0.9 migration marker.
 */
function accountPrefix(pubkey: string): string {
  return `marmot:${pubkey}`;
}

/** Whether a database or `localStorage` key belongs to the account. */
function belongsTo(name: string, prefix: string): boolean {
  return name === prefix || name.startsWith(`${prefix}:`);
}

function deleteDatabase(name: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${name}: still open in another tab`)),
      timeoutMs,
    );
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => {
      clearTimeout(timer);
      resolve();
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(
        new Error(`${name}: ${request.error?.message ?? "delete failed"}`),
      );
    };
    // `blocked` fires while another connection is open; the library's
    // adapters close theirs on `versionchange`, so keep waiting for success.
  });
}

/**
 * Delete everything this browser stores for an account's Marmot data: all of
 * its IndexedDB databases and its `localStorage` keys. Call it only after the
 * account's {@link MarmotAccount} has stopped.
 * @param pubkey - The account's hex pubkey.
 * @param timeoutMs - How long to wait for each database to be released.
 * @returns One line per store that could not be deleted.
 */
export async function deleteAccountStorage(
  pubkey: string,
  timeoutMs = 10_000,
): Promise<string[]> {
  const prefix = accountPrefix(pubkey);
  const failures: string[] = [];

  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && belongsTo(key, prefix)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {}

  let names: string[];
  if (typeof indexedDB.databases === "function") {
    names = (await indexedDB.databases())
      .map((db) => db.name)
      .filter((name): name is string => !!name && belongsTo(name, prefix));
  } else {
    // Without enumeration only the fixed names are known; group databases
    // stay behind.
    names = [prefix, `${prefix}:account`, `${prefix}:media`];
    failures.push(
      "This browser cannot list databases, so per-group message databases were not deleted",
    );
  }
  const results = await Promise.allSettled(
    names.map((name) => deleteDatabase(name, timeoutMs)),
  );
  for (const result of results)
    if (result.status === "rejected")
      failures.push(
        `Could not delete ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
      );
  return failures;
}
