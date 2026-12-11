import { kinds, type Rumor } from "applesauce-core/helpers/event";
import type { Filter } from "applesauce-core/helpers/filter";
import {
  BehaviorSubject,
  Observable,
  Subject,
  combineLatest,
  distinctUntilChanged,
  of,
} from "rxjs";
import {
  catchError,
  map,
  shareReplay,
  switchMap,
  takeUntil,
  tap,
} from "rxjs/operators";

/** Loading state for the local history window. */
export interface PaginationState {
  loadingOlder: boolean;
  exhausted: boolean;
}

/** The visible chat window and its loading state. */
export interface TimelineState extends PaginationState {
  /** Chat messages in the window, oldest first. */
  messages: Rumor[];
}

/** The part of `group.store` (an applesauce `AsyncRumorStore`) the window reads. */
export interface TimelineSource {
  timeline(filters: Filter): Observable<Rumor[]>;
}

/** Callbacks for the history window. */
export interface GroupTimelineOptions {
  onError: (error: unknown) => void;
}

const HISTORY_WINDOW = 50;

interface LoadedWindow {
  rumors: Rumor[];
  limit: number;
  exhausted: boolean;
}

/**
 * A growing window of a group's chat messages over `group.store`. The store's
 * live timeline already applies inserts and removals (fork retractions,
 * disappearing-message expiry, purges), so this class only owns the window
 * size. Loading older messages re-queries with a larger limit instead of a
 * timestamp cursor, so messages sharing a boundary second are never skipped.
 * The store is read only while someone subscribes; the window size persists.
 */
export class GroupTimeline {
  /** The window, oldest first, plus loading state; emits after the first read. */
  readonly state$: Observable<TimelineState>;
  /** Chat messages in the window, oldest first. */
  readonly messages$: Observable<Rumor[]>;
  /** Loading state for the window. */
  readonly pagination$: Observable<PaginationState>;
  readonly #limit$ = new BehaviorSubject(HISTORY_WINDOW);
  readonly #disposed$ = new Subject<void>();
  #current?: TimelineState;
  #closed = false;

  constructor(store: TimelineSource, options: GroupTimelineOptions) {
    let last: LoadedWindow = { rumors: [], limit: 0, exhausted: false };
    const loaded$ = this.#limit$.pipe(
      switchMap((limit) => {
        let exhausted: boolean | undefined;
        return store.timeline({ kinds: [kinds.ChatMessage], limit }).pipe(
          map((rumors) => {
            // Only the initial read says whether older rows exist; live
            // inserts grow the window and removals never refill it. Changes
            // landing during that read are folded into the first emission,
            // so a removal then can mark a full window exhausted (rare).
            exhausted ??= rumors.length < limit;
            return (last = { rumors, limit, exhausted });
          }),
          catchError((error) => {
            options.onError(error);
            return of((last = { ...last, limit }));
          }),
        );
      }),
    );
    this.state$ = combineLatest([this.#limit$, loaded$]).pipe(
      map(([requested, loaded]) => ({
        // Database timelines are newest first.
        messages: [...loaded.rumors].reverse(),
        exhausted: loaded.exhausted,
        loadingOlder: requested !== loaded.limit,
      })),
      tap((state) => (this.#current = state)),
      takeUntil(this.#disposed$),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
    this.messages$ = this.state$.pipe(map((state) => state.messages));
    this.pagination$ = this.state$.pipe(
      map(({ loadingOlder, exhausted }) => ({ loadingOlder, exhausted })),
      distinctUntilChanged(
        (a, b) =>
          a.loadingOlder === b.loadingOlder && a.exhausted === b.exhausted,
      ),
    );
  }

  /** Grow the window by one page; ignored while loading or when exhausted. */
  loadOlder(): void {
    const current = this.#current;
    if (this.#closed || !current || current.loadingOlder || current.exhausted)
      return;
    this.#limit$.next(this.#limit$.value + HISTORY_WINDOW);
  }

  /** Complete every subscriber and stop reading the store. */
  dispose(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#disposed$.next();
    this.#disposed$.complete();
    this.#limit$.complete();
  }
}
