import { useEffect, useRef, useState } from "react";

/**
 * Consume an async iterable (e.g. an `async *` generator) into React state.
 *
 * The bridge that lets marmot-ts's async generators — `watchKeyPackages()`
 * and `watchInvites()` — drive a React tree: every yielded value becomes a
 * state update. On unmount the signal passed to `factory` is aborted (marmot-ts
 * watchers stop at once on it) and the generator is `return()`-ed so its
 * `finally` runs. `factory` is re-invoked only when `deps` change.
 * @param factory - Creates the iterable; pass `signal` to watchers that accept it.
 * @param initial - Value before the first yield.
 * @param deps - Recreate the iterable when these change.
 * @returns The latest yielded value.
 * @example const invites = useAsyncIterable((signal) => client.watchInvites({ signal }), [], [client]);
 */
export function useAsyncIterable<T>(
  factory: (signal: AbortSignal) => AsyncIterable<T>,
  initial: T,
  deps: React.DependencyList = [],
): T {
  const [value, setValue] = useState<T>(initial);
  const factoryRef = useRef(factory);
  factoryRef.current = factory;

  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    const iterator = factoryRef.current(abort.signal)[Symbol.asyncIterator]();

    (async () => {
      try {
        while (active) {
          const next = await iterator.next();
          if (next.done || !active) break;
          setValue(next.value);
        }
      } catch (err) {
        if (active) console.error("[marmot] async iterable error", err);
      }
    })();

    return () => {
      active = false;
      abort.abort();
      void iterator.return?.(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return value;
}
