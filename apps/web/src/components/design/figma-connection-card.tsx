'use client';

import { FIGMA_TOKEN_SCOPES, type FigmaConnectionDto } from '@qa/core';
import { AlertTriangleIcon, PaletteIcon, UnplugIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { TextField } from '@/components/common/text-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useConnectFigma, useDisconnectFigma } from '@/lib/api/design';
import { formatDate } from '@/lib/format';
import { errorMessage } from '@/lib/forms';

/**
 * The workspace's Figma account (D-056): one token for every project. Write-only: Figma checks it,
 * and it is never shown again.
 */
export function FigmaConnectionCard({
  connection,
  editable,
}: {
  connection: FigmaConnectionDto | null;
  editable: boolean;
}) {
  const connect = useConnectFigma();
  const disconnect = useDisconnectFigma();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string>();
  const [replacing, setReplacing] = useState(false);
  const invalid = connection?.status === 'INVALID';
  const showForm = editable && (connection === null || invalid || replacing);

  function reset() {
    setToken('');
    setError(undefined);
    setReplacing(false);
  }

  function submit() {
    setError(undefined);
    connect.mutate(
      { token },
      {
        onSuccess: (connected) => {
          reset();
          toast.success(`Figma connected as ${connected.handle}`);
        },
        onError: (failure) => setError(errorMessage(failure)),
      },
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <PaletteIcon className="size-4" />
          Figma
          {connection ? (
            <Badge variant={invalid ? 'destructive' : 'secondary'}>
              {invalid ? 'Token refused' : `Connected as ${connection.handle}`}
            </Badge>
          ) : null}
        </CardTitle>
        <CardDescription>
          {connection
            ? `Connected on ${formatDate(connection.connectedAt)} for every project in this workspace. Audits compare with the frames already read, so a token that runs out only stops new reads.`
            : 'Compare the store with its design. Connect the workspace’s Figma account once, then add each project’s design files.'}
        </CardDescription>
      </CardHeader>
      {invalid && connection?.statusMessage ? (
        <CardContent>
          <Alert variant="destructive">
            <AlertTriangleIcon />
            <AlertDescription>{connection.statusMessage}</AlertDescription>
          </Alert>
        </CardContent>
      ) : null}
      {showForm ? (
        <>
          <CardContent>
            <form
              id="figma-token"
              onSubmit={(event) => {
                event.preventDefault();
                if (token.trim()) {
                  submit();
                }
              }}
            >
              <TextField
                label="Personal access token"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                error={error}
                onChange={(event) => setToken(event.target.value)}
                description={
                  <>
                    In Figma, open Settings → Security → Personal access tokens and create one with
                    read access to{' '}
                    {FIGMA_TOKEN_SCOPES.map((scope, index) => (
                      <span key={scope}>
                        {index > 0 ? ', ' : ''}
                        <code className="font-mono text-xs">{scope}</code>
                      </span>
                    ))}
                    . Figma lets a token last at most 90 days. Stored encrypted, never shown again.
                  </>
                }
              />
            </form>
          </CardContent>
          <CardFooter className="justify-end gap-2 pt-4">
            {replacing ? (
              <Button variant="outline" onClick={reset}>
                Cancel
              </Button>
            ) : null}
            <Button
              type="submit"
              form="figma-token"
              disabled={connect.isPending || token.trim() === ''}
            >
              {connect.isPending ? <Spinner data-icon="inline-start" /> : null}
              {connection ? 'Replace token' : 'Connect Figma'}
            </Button>
          </CardFooter>
        </>
      ) : null}
      {!showForm && editable && connection ? (
        <CardFooter className="justify-end gap-2 pt-4">
          <Button variant="outline" onClick={() => setReplacing(true)}>
            Replace token
          </Button>
          <AlertDialog>
            <AlertDialogTrigger
              render={
                <Button variant="ghost">
                  <UnplugIcon data-icon="inline-start" />
                  Disconnect
                </Button>
              }
            />
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Disconnect Figma?</AlertDialogTitle>
                <AlertDialogDescription>
                  The token is deleted for every project. Design files keep the frames already read;
                  reading them again needs a new connection.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={() =>
                    disconnect.mutate(undefined, {
                      onSuccess: () => toast.success('Figma disconnected'),
                      onError: (failure) => toast.error(errorMessage(failure)),
                    })
                  }
                >
                  Disconnect
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardFooter>
      ) : null}
      {!editable && connection === null ? (
        <CardContent>
          <p className="text-sm text-muted-foreground">Ask a workspace admin to connect Figma.</p>
        </CardContent>
      ) : null}
    </Card>
  );
}
