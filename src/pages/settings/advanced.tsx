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
            Keeps fork history and unreadable events. Applies after reload.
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
