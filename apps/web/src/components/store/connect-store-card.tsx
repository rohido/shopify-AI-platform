'use client';

import { SHOPIFY_STORE_DOMAIN } from '@qa/core';
import { PlugIcon, ShieldCheckIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { TextField } from '@/components/common/text-field';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  useConnectClientCredentials,
  useConnectToken,
  useStartShopifyOAuth,
} from '@/lib/api/store';
import { errorMessage } from '@/lib/forms';

function useShopField(initial: string) {
  const [shop, setShop] = useState(initial);
  return {
    shop,
    field: (
      <TextField
        label="Shop domain"
        placeholder={`your-store.${SHOPIFY_STORE_DOMAIN}`}
        value={shop}
        autoComplete="off"
        onChange={(event) => setShop(event.target.value)}
        description={`The store’s permanent ${SHOPIFY_STORE_DOMAIN} address (Settings → Domains in Shopify).`}
        required
      />
    ),
  };
}

function OAuthForm({
  projectId,
  platformAppAvailable,
  shopHint,
}: {
  projectId: string;
  platformAppAvailable: boolean;
  shopHint: string;
}) {
  const { shop, field } = useShopField(shopHint);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const start = useStartShopifyOAuth(projectId);
  const needsApp = !platformAppAvailable;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        start.mutate(
          { shopDomain: shop, ...(clientId || clientSecret ? { clientId, clientSecret } : {}) },
          {
            onSuccess: ({ authorizeUrl }) => window.location.assign(authorizeUrl),
            onError: (error) => toast.error(errorMessage(error)),
          },
        );
      }}
    >
      <p className="text-sm text-muted-foreground">
        The merchant approves read-only access in Shopify, then returns here. Tokens renew
        automatically and live updates (webhooks) keep the data fresh.
      </p>
      {field}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label={needsApp ? 'App client ID' : 'App client ID (optional)'}
          value={clientId}
          autoComplete="off"
          onChange={(event) => setClientId(event.target.value)}
          required={needsApp}
        />
        <TextField
          label={needsApp ? 'App client secret' : 'App client secret (optional)'}
          type="password"
          value={clientSecret}
          autoComplete="off"
          onChange={(event) => setClientSecret(event.target.value)}
          required={needsApp}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {needsApp
          ? 'Use the client ID and secret of this client’s app from the Shopify Dev Dashboard (custom distribution).'
          : 'Leave empty to use the platform app, or enter a client-specific Dev Dashboard app.'}
      </p>
      <Button type="submit" disabled={start.isPending}>
        Continue to Shopify
      </Button>
    </form>
  );
}

function ClientCredentialsForm({ projectId, shopHint }: { projectId: string; shopHint: string }) {
  const { shop, field } = useShopField(shopHint);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const connect = useConnectClientCredentials(projectId);
  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        // mutateAsync: the form unmounts as soon as the store is connected, which would drop mutate callbacks.
        try {
          await connect.mutateAsync({ shopDomain: shop, clientId, clientSecret });
          toast.success('Store connected — first sync started');
        } catch (error) {
          toast.error(errorMessage(error));
        }
      }}
    >
      <p className="text-sm text-muted-foreground">
        For an app made in the same Shopify organization as the store. One app serves all stores of
        that organization: install it on each and use the same ID and secret. First turn on Settings
        → Access requests → Enable bulk queries in the app’s Dev Dashboard.
      </p>
      {field}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Client ID"
          value={clientId}
          autoComplete="off"
          onChange={(event) => setClientId(event.target.value)}
          required
        />
        <TextField
          label="Client secret"
          type="password"
          value={clientSecret}
          autoComplete="off"
          onChange={(event) => setClientSecret(event.target.value)}
          required
        />
      </div>
      <Button type="submit" disabled={connect.isPending}>
        Connect store
      </Button>
    </form>
  );
}

function TokenForm({ projectId, shopHint }: { projectId: string; shopHint: string }) {
  const { shop, field } = useShopField(shopHint);
  const [accessToken, setAccessToken] = useState('');
  const connect = useConnectToken(projectId);
  return (
    <form
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        try {
          await connect.mutateAsync({ shopDomain: shop, accessToken });
          toast.success('Store connected — first sync started');
        } catch (error) {
          toast.error(errorMessage(error));
        }
      }}
    >
      <p className="text-sm text-muted-foreground">
        Only for stores that already have a legacy custom app made in the Shopify admin (new ones
        can no longer be created). No live updates: data refreshes on every audit or “Sync now”.
      </p>
      {field}
      <TextField
        label="Admin API access token"
        type="password"
        placeholder="shpat_…"
        value={accessToken}
        autoComplete="off"
        onChange={(event) => setAccessToken(event.target.value)}
        required
      />
      <Button type="submit" disabled={connect.isPending}>
        Connect store
      </Button>
    </form>
  );
}

/**
 * Shopify lets an app's tokens work only from the addresses on its IP allowlist, and requires one
 * for apps installed on other organizations' stores (D-074).
 */
function AllowlistNote({ addresses }: { addresses: readonly string[] }) {
  return (
    <Alert>
      <ShieldCheckIcon />
      <AlertTitle>Allow this platform in the app’s IP allowlist</AlertTitle>
      <AlertDescription>
        <p>
          Shopify requires an allowlist for apps installed on another organization’s store. In the
          Dev Dashboard, open the app → Settings → IP allowlist, and add:
        </p>
        <ul className="flex flex-wrap gap-2 pt-1">
          {addresses.map((address) => (
            <li key={address}>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                {address}
              </code>
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/** Three ways to connect a store (DECISIONS D-027); credentials are stored encrypted, never shown again. */
export function ConnectStoreCard({
  projectId,
  platformAppAvailable,
  outboundAddresses,
  shopHint = '',
  reason,
}: {
  projectId: string;
  platformAppAvailable: boolean;
  /** Empty when the operator hasn't configured them. */
  outboundAddresses: readonly string[];
  shopHint?: string;
  reason?: string | null;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PlugIcon className="size-4" />
          Connect the Shopify store
        </CardTitle>
        <CardDescription>
          Read-only access to products, inventory, collections and content. Public storefront audits
          work without it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {reason ? (
          <Alert>
            <AlertDescription>{reason}</AlertDescription>
          </Alert>
        ) : null}
        {outboundAddresses.length > 0 ? <AllowlistNote addresses={outboundAddresses} /> : null}
        <Tabs defaultValue="oauth">
          <TabsList
            variant="line"
            className="w-full justify-start overflow-x-auto [scrollbar-width:none]"
          >
            <TabsTrigger value="oauth">App install</TabsTrigger>
            <TabsTrigger value="client">Client credentials</TabsTrigger>
            <TabsTrigger value="token">Access token</TabsTrigger>
          </TabsList>
          <TabsContent value="oauth" className="pt-4">
            <OAuthForm
              projectId={projectId}
              platformAppAvailable={platformAppAvailable}
              shopHint={shopHint}
            />
          </TabsContent>
          <TabsContent value="client" className="pt-4">
            <ClientCredentialsForm projectId={projectId} shopHint={shopHint} />
          </TabsContent>
          <TabsContent value="token" className="pt-4">
            <TokenForm projectId={projectId} shopHint={shopHint} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
