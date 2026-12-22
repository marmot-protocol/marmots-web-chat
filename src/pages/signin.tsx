import { useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  connectExtensionAccount,
  createNewAccount,
  importAccount,
} from "@/lib/accounts";
import { DEFAULT_NEW_ACCOUNT_RELAY } from "@/lib/settings";

export function SignInPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const signOutWarnings =
    (location.state as { signOutWarnings?: string[] } | null)
      ?.signOutWarnings ?? [];
  const [connecting, setConnecting] = useState(false);
  const [name, setName] = useState("");
  const [relay, setRelay] = useState(DEFAULT_NEW_ACCOUNT_RELAY);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);

  const connect = async () => {
    setConnecting(true);
    setError(null);
    try {
      await connectExtensionAccount();
      navigate("/groups");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  };

  const create = () => {
    setError(null);
    try {
      createNewAccount({
        name: name.trim() || undefined,
        relays: relay.trim() ? [relay.trim()] : undefined,
      });
      navigate("/groups");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const importKey = () => {
    setError(null);
    try {
      importAccount(secret.trim());
      navigate("/groups");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex h-dvh items-center justify-center overflow-y-auto p-4">
      <div className="flex w-full max-w-md flex-col gap-4">
        <header>
          <h1 className="font-semibold">Marmot Chat</h1>
          <p className="text-sm text-muted-foreground">
            Encrypted group chat on Nostr
          </p>
        </header>
        <Tabs defaultValue="create">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="create">New account</TabsTrigger>
            <TabsTrigger value="import">Import key</TabsTrigger>
          </TabsList>

          <TabsContent value="create" className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="name">Display name</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Alice"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="relay">Home relay</Label>
              <Input
                id="relay"
                value={relay}
                onChange={(e) => setRelay(e.target.value)}
              />
            </div>
            <Button className="w-full" onClick={create}>
              Generate identity
            </Button>
          </TabsContent>

          <TabsContent value="import" className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="secret">Private key (nsec or hex)</Label>
              <Input
                id="secret"
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="nsec1…"
              />
            </div>
            <Button
              className="w-full"
              onClick={importKey}
              disabled={!secret.trim()}
            >
              Import
            </Button>
          </TabsContent>
        </Tabs>
        <Button
          className="w-full"
          variant="outline"
          disabled={connecting}
          onClick={() => void connect()}
        >
          {connecting ? "Connecting…" : "Connect Nostr extension"}
        </Button>
        {error && <p className="text-sm text-destructive">{error}</p>}
        {signOutWarnings.length > 0 && (
          <div className="flex flex-col gap-1 text-sm text-muted-foreground">
            <p>Signed out, with some cleanup left undone:</p>
            {signOutWarnings.map((warning) => (
              <p key={warning} className="break-words text-xs">
                {warning}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
