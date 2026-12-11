import { useEffect, useState } from "react";
import { use$ } from "applesauce-react/hooks";

import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  INVALID_RANKING_ADDRESS,
  parseRankingUrl,
  type RankingMethod,
} from "@/lib/open-ranking";
import { cleanText } from "@/lib/profile-search";
import { profileSearch } from "@/lib/ranking";
import { rankingMethod$, rankingService$ } from "@/lib/settings";

/** Radix Select can't hold "", which is how the service's default is saved. */
const DEFAULT_METHOD = "__default__";

type Loaded =
  | { state: "loading" }
  | { state: "ready"; methods: RankingMethod[] }
  | { state: "failed" };

/** Choose the ranking method the configured service searches people with. */
function RankingMethodField({ service }: { service: string }) {
  const method = use$(rankingMethod$) ?? "";
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });

  useEffect(() => {
    // Drop an answer for a service that is no longer configured.
    let current = true;
    setLoaded({ state: "loading" });
    profileSearch.methods(service).then(
      (methods) => current && setLoaded({ state: "ready", methods }),
      () => current && setLoaded({ state: "failed" }),
    );
    return () => {
      current = false;
    };
  }, [service]);

  const methods = loaded.state === "ready" ? loaded.methods : [];
  const chosen = methods.find((m) => m.id === method);
  // A saved method the service no longer offers; it ranks by its default.
  const unknown = loaded.state === "ready" && method !== "" && !chosen;

  return (
    <Field>
      <FieldLabel htmlFor="ranking-method">Ranking method</FieldLabel>
      <Select
        value={chosen ? chosen.id : DEFAULT_METHOD}
        onValueChange={(value) =>
          rankingMethod$.next(value === DEFAULT_METHOD ? "" : value)
        }
        disabled={loaded.state !== "ready" || methods.length === 0}
      >
        <SelectTrigger id="ranking-method" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_METHOD}>Service default</SelectItem>
          {methods.map((m) => (
            <SelectItem key={m.id} value={m.id}>
              {cleanText(m.name || m.id, 40)}
              {m.pov ? " (personalized)" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldDescription>
        {loaded.state === "loading" && "Asking the service for its methods…"}
        {loaded.state === "failed" &&
          "Couldn't load this service's methods. Searches use its default."}
        {loaded.state === "ready" &&
          methods.length === 0 &&
          "This service publishes no method for searching people."}
        {unknown &&
          `“${cleanText(method, 40)}” isn't offered by this service, so it ranks by its default.`}
        {chosen &&
          (cleanText(chosen.description, 200) ||
            "Ranks by the method you chose.")}
        {chosen?.pov &&
          " Personalized: your public key is sent with each search."}
      </FieldDescription>
    </Field>
  );
}

/**
 * Configure the Open Ranking service used to find people to @mention who
 * aren't in the chat. Off by default; an empty address turns it off.
 */
export function FindPeopleSettings() {
  const service = use$(rankingService$) ?? "";
  const [draft, setDraft] = useState(service);
  const [error, setError] = useState("");

  useEffect(() => setDraft(service), [service]);

  const save = () => {
    const url = draft.trim() ? parseRankingUrl(draft) : "";
    if (url === null) return setError(INVALID_RANKING_ADDRESS);
    setError("");
    // Methods belong to the service that offers them.
    if (url !== service) rankingMethod$.next("");
    rankingService$.next(url);
    setDraft(url);
  };

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Find people</h2>
        <p className="text-xs text-muted-foreground">
          Typing <code>@name</code> in a chat always searches that chat&apos;s
          members on this device. With an Open Ranking service set, the name you
          type after <code>@</code> is also sent to it, unsigned, to find people
          outside the chat. Nothing else is sent: not the chat, its members or
          your messages. Leave it empty to keep ranked search off.
        </p>
      </header>
      <FieldGroup>
        <Field data-invalid={!!error || undefined}>
          <FieldLabel htmlFor="ranking-service">
            Open Ranking service address
          </FieldLabel>
          <div className="flex gap-2">
            <Input
              id="ranking-service"
              value={draft}
              placeholder="https://ranking.example.com"
              aria-invalid={!!error || undefined}
              onChange={(e) => {
                setDraft(e.target.value);
                setError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") save();
              }}
            />
            <Button
              variant="outline"
              onClick={save}
              disabled={draft.trim() === service}
            >
              Save
            </Button>
          </div>
          {error ? (
            <FieldError>{error}</FieldError>
          ) : (
            <FieldDescription>
              {service
                ? `Ranked search is on, using ${service}.`
                : "Ranked search is off."}
            </FieldDescription>
          )}
        </Field>
        {service && <RankingMethodField service={service} />}
      </FieldGroup>
    </section>
  );
}
