import { use$ } from "applesauce-react/hooks";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { debugMode$ } from "@/lib/settings";
import { FindPeopleSettings } from "@/pages/settings/find-people";

/** Configure people search and advanced developer options. */
export function AdvancedSettings() {
  const debugMode = use$(debugMode$) ?? false;
  return (
    <div className="flex flex-col gap-8">
      <FindPeopleSettings />
      <section className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">Advanced</h2>
          <p className="text-xs text-muted-foreground">
            Debug mode configures the marmot engine to retain and process{" "}
            <em>everything</em>: the full per-group fork-history tree is
            persisted (so it survives reloads) and undecryptable events are kept
            for retry. Each group then gets a debug view with a fork graph and
            pending-events list, so you can see at a glance when a fork happens
            and which branch your client is following. Takes effect after you
            sign in again or reload.
          </p>
        </header>
        <div>
          <FieldGroup>
            <Field orientation="horizontal">
              <FieldLabel htmlFor="d-enabled">Enable debug mode</FieldLabel>
              <Switch
                id="d-enabled"
                checked={debugMode}
                onCheckedChange={(v) => debugMode$.next(v)}
              />
            </Field>
          </FieldGroup>
        </div>
      </section>
    </div>
  );
}
