import { combineLatest } from "rxjs";

import { ProfileSearch } from "@/lib/open-ranking";
import { rankingMethod$, rankingService$ } from "@/lib/settings";

/**
 * The app's Open Ranking search, following the saved `rankingService$` and
 * `rankingMethod$` settings. Changes apply at once; an empty address turns
 * ranked search off.
 */
export const profileSearch = new ProfileSearch();

combineLatest([rankingService$, rankingMethod$]).subscribe(([url, method]) =>
  profileSearch.use(url, method),
);
