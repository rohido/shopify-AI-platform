'use client';

import type { ProjectDto } from '@qa/core';
import {
  CheckCircle2Icon,
  CopyIcon,
  KeyRoundIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { TextField } from '@/components/common/text-field';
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
import { useCheckVerification, useUpdateProject, useVerification } from '@/lib/api/projects';
import { formatDate, formatDateTime } from '@/lib/format';
import { errorMessage } from '@/lib/forms';

/** Write-only storefront password for password-protected (dev/staging) Shopify stores. */
export function StorefrontPasswordCard({
  project,
  editable,
}: {
  project: ProjectDto;
  editable: boolean;
}) {
  const update = useUpdateProject(project.id);
  const [password, setPassword] = useState('');

  function save(value: string | null) {
    update.mutate(
      { storefrontPassword: value },
      {
        onSuccess: () => {
          setPassword('');
          toast.success(
            value === null ? 'Storefront password removed' : 'Storefront password saved',
          );
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRoundIcon className="size-4" />
          Storefront password
          {project.hasStorefrontPassword ? <Badge variant="secondary">Set</Badge> : null}
        </CardTitle>
        <CardDescription>
          Only for stores behind Shopify&apos;s password page. Stored encrypted and never shown
          again.
        </CardDescription>
      </CardHeader>
      {editable ? (
        <>
          <CardContent>
            <form
              id={`storefront-password-${project.id}`}
              onSubmit={(event) => {
                event.preventDefault();
                if (password.trim()) {
                  save(password);
                }
              }}
            >
              <TextField
                label={project.hasStorefrontPassword ? 'Replace password' : 'Password'}
                type="password"
                autoComplete="off"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </form>
          </CardContent>
          <CardFooter className="justify-end gap-2 pt-4">
            {project.hasStorefrontPassword ? (
              <Button variant="outline" disabled={update.isPending} onClick={() => save(null)}>
                Remove
              </Button>
            ) : null}
            <Button
              type="submit"
              form={`storefront-password-${project.id}`}
              disabled={update.isPending || password.trim() === ''}
            >
              {update.isPending ? <Spinner data-icon="inline-start" /> : null}
              Save password
            </Button>
          </CardFooter>
        </>
      ) : null}
    </Card>
  );
}

const NO_SIGNATURE = { signatureInput: '', signature: '' };

/**
 * Write-only crawler access signature (P9-09): the merchant's own authorization for this audit,
 * without which Shopify holds its requests to the strictest bot limits.
 */
export function CrawlerAccessCard({
  project,
  editable,
}: {
  project: ProjectDto;
  editable: boolean;
}) {
  const update = useUpdateProject(project.id);
  const [values, setValues] = useState(NO_SIGNATURE);
  const [error, setError] = useState<string>();
  const access = project.crawlerAccess;
  const expired = access?.expiresAt ? new Date(access.expiresAt) <= new Date() : false;
  const complete = values.signatureInput.trim() !== '' && values.signature.trim() !== '';

  function save(crawlerSignature: typeof NO_SIGNATURE | null) {
    setError(undefined);
    update.mutate(
      { crawlerSignature },
      {
        onSuccess: () => {
          setValues(NO_SIGNATURE);
          toast.success(crawlerSignature ? 'Crawler access saved' : 'Crawler access removed');
        },
        onError: (failure) => setError(errorMessage(failure)),
      },
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <ShieldCheckIcon className="size-4" />
          Crawler access
          {access ? (
            <Badge variant={expired ? 'destructive' : 'secondary'}>
              {expired
                ? 'Expired'
                : access.expiresAt
                  ? `Until ${formatDate(access.expiresAt)}`
                  : 'Set'}
            </Badge>
          ) : null}
        </CardTitle>
        <CardDescription>
          Shopify holds bots that don’t identify themselves to its strictest limits, which can stop
          an audit midway. Let this one through: in the Shopify admin, open Online Store →
          Preferences → Crawler access, create a signature for {project.normalizedDomain} and paste
          its values here. Stored encrypted, never shown again and sent to your store only.
        </CardDescription>
      </CardHeader>
      {editable ? (
        <>
          <CardContent>
            <form
              id={`crawler-access-${project.id}`}
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (complete) {
                  save(values);
                }
              }}
            >
              <TextField
                label="Signature-Input"
                placeholder='sig1=("@authority" …);expires=…'
                autoComplete="off"
                spellCheck={false}
                value={values.signatureInput}
                onChange={(event) => setValues({ ...values, signatureInput: event.target.value })}
              />
              <TextField
                label="Signature"
                placeholder="sig1=:…:"
                autoComplete="off"
                spellCheck={false}
                value={values.signature}
                error={error}
                onChange={(event) => setValues({ ...values, signature: event.target.value })}
              />
            </form>
          </CardContent>
          <CardFooter className="justify-end gap-2 pt-4">
            {access ? (
              <Button variant="outline" disabled={update.isPending} onClick={() => save(null)}>
                Remove
              </Button>
            ) : null}
            <Button
              type="submit"
              form={`crawler-access-${project.id}`}
              disabled={update.isPending || !complete}
            >
              {update.isPending ? <Spinner data-icon="inline-start" /> : null}
              {access ? 'Replace signature' : 'Save signature'}
            </Button>
          </CardFooter>
        </>
      ) : null}
    </Card>
  );
}

/** DNS TXT ownership proof; verified domains get full crawl limits (unverified: 50 pages). */
export function VerificationCard({
  projectId,
  editable,
}: {
  projectId: string;
  editable: boolean;
}) {
  const verification = useVerification(projectId);
  const check = useCheckVerification(projectId);

  if (verification.isPending) {
    return <LoadingRows rows={2} />;
  }
  if (verification.isError) {
    return <ErrorState error={verification.error} onRetry={() => void verification.refetch()} />;
  }
  const data = verification.data;
  const verified = data.status === 'VERIFIED';

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success('Copied');
    } catch {
      toast.error('Copy failed — select the text instead');
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {verified ? (
            <CheckCircle2Icon className="size-4 text-emerald-600" />
          ) : (
            <ShieldQuestionIcon className="size-4" />
          )}
          Domain verification
          <Badge variant={verified ? 'secondary' : 'outline'}>
            {verified ? 'Verified' : 'Not verified'}
          </Badge>
        </CardTitle>
        <CardDescription>
          {verified
            ? `Verified via ${data.method === 'SHOPIFY' ? 'Shopify connection' : 'DNS'}${data.verifiedAt ? ` on ${formatDateTime(data.verifiedAt)}` : ''}. Full crawl limits apply.`
            : 'Unverified stores get passive checks only and at most 50 pages per audit. Prove ownership with a DNS TXT record.'}
        </CardDescription>
      </CardHeader>
      {verified ? null : (
        <>
          <CardContent className="space-y-3 text-sm">
            <p>Add a TXT record at your DNS provider on either name:</p>
            <ul className="space-y-1">
              {data.recordNames.map((name) => (
                <li key={name}>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{name}</code>
                </li>
              ))}
            </ul>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 font-mono text-xs">
                {data.recordValue}
              </code>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Copy TXT value"
                onClick={() => void copy(data.recordValue)}
              >
                <CopyIcon />
              </Button>
            </div>
          </CardContent>
          {editable ? (
            <CardFooter className="justify-end pt-4">
              <Button
                disabled={check.isPending}
                onClick={() =>
                  check.mutate(undefined, {
                    onSuccess: () => toast.success('Domain verified'),
                    onError: (error) => toast.error(errorMessage(error)),
                  })
                }
              >
                {check.isPending ? <Spinner data-icon="inline-start" /> : null}
                Verify now
              </Button>
            </CardFooter>
          ) : null}
        </>
      )}
    </Card>
  );
}
