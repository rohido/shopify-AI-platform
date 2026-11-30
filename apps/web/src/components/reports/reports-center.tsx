'use client';

import type { AuditModule, ReportScope } from '@qa/core';
import { CopyIcon, DownloadIcon, FileTextIcon, Link2Icon } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  reportDownloadUrl,
  reportPreviewUrl,
  useCreateReport,
  useCreateShareLink,
  useReports,
  useRevokeShareLink,
  useShareLinks,
} from '@/lib/api/reports';
import { useTestRuns } from '@/lib/api/test-runs';
import { formatDateTime, formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { MODULE_INFO } from '@/lib/modules';
import { useActiveOrg } from '@/lib/org-context';

const SCOPE_LABEL: Record<ReportScope, string> = {
  EXECUTIVE: 'Executive summary',
  SEO: 'SEO report',
  SECURITY: 'Security report',
  CONTENT: 'Content & store data report',
  UI: 'UI report',
  UX: 'UX report',
};
const EXPIRY = [
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];
const size = (bytes: number | null) =>
  bytes === null ? '' : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function RunReports({ testRunId, modules }: { testRunId: string; modules: AuditModule[] }) {
  const { orgId, can } = useActiveOrg();
  const [scope, setScope] = useState<ReportScope>('EXECUTIVE');
  const [expiry, setExpiry] = useState('14');
  const [fresh, setFresh] = useState<string | null>(null);
  const reports = useReports(testRunId);
  const links = useShareLinks(testRunId);
  const create = useCreateReport(testRunId);
  const share = useCreateShareLink(testRunId);
  const revoke = useRevokeShareLink(testRunId);
  const scopes: ReportScope[] = ['EXECUTIVE', ...modules];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <Select
          items={scopes.map((value) => ({ value, label: SCOPE_LABEL[value] }))}
          value={scope}
          onValueChange={(value) => value && setScope(value as ReportScope)}
        >
          <SelectTrigger className="w-full sm:w-64" aria-label="Report">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {scopes.map((value) => (
              <SelectItem key={value} value={value}>
                {SCOPE_LABEL[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {can('MEMBER') ? (
          <>
            <Button
              disabled={create.isPending}
              onClick={async () => {
                try {
                  await create.mutateAsync(scope);
                  toast.success('Generating the PDF — it appears below when ready');
                } catch (error) {
                  toast.error(errorMessage(error));
                }
              }}
            >
              <FileTextIcon data-icon="inline-start" />
              Generate PDF
            </Button>
            <div className="flex items-center gap-2">
              <Select
                items={EXPIRY}
                value={expiry}
                onValueChange={(value) => value && setExpiry(value)}
              >
                <SelectTrigger className="w-28" aria-label="Link expires after">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                disabled={share.isPending}
                onClick={async () => {
                  try {
                    const link = await share.mutateAsync({ scope, expiresInDays: Number(expiry) });
                    setFresh(link.url);
                  } catch (error) {
                    toast.error(errorMessage(error));
                  }
                }}
              >
                <Link2Icon data-icon="inline-start" />
                Create share link
              </Button>
            </div>
          </>
        ) : null}
      </div>

      {fresh ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle className="text-sm">Share link created</CardTitle>
            <CardDescription>Copy it now — for security it is shown only once.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 sm:flex-row">
            <Input
              readOnly
              value={fresh}
              aria-label="Share link"
              onFocus={(event) => event.target.select()}
            />
            <Button
              variant="outline"
              onClick={async () => {
                await navigator.clipboard.writeText(fresh).catch(() => undefined);
                toast.success('Link copied');
              }}
            >
              <CopyIcon data-icon="inline-start" />
              Copy
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">PDF reports</CardTitle>
          </CardHeader>
          <CardContent>
            {reports.isPending ? (
              <LoadingRows rows={2} />
            ) : reports.isError ? (
              <ErrorState error={reports.error} onRetry={() => void reports.refetch()} />
            ) : reports.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">No PDFs generated for this audit yet.</p>
            ) : (
              <ul className="divide-y text-sm">
                {reports.data.map((report) => (
                  <li key={report.id} className="flex items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium">{SCOPE_LABEL[report.scope]}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatRelative(report.createdAt)} {size(report.sizeBytes)}
                        {report.error ? ` · ${report.error}` : ''}
                      </span>
                    </span>
                    {report.status === 'COMPLETED' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        nativeButton={false}
                        render={<a href={reportDownloadUrl(orgId, report.id)} download />}
                      >
                        <DownloadIcon data-icon="inline-start" />
                        Download
                      </Button>
                    ) : (
                      <Badge variant={report.status === 'FAILED' ? 'destructive' : 'secondary'}>
                        {report.status.toLowerCase()}
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Share links</CardTitle>
            <CardDescription>
              Read-only, expiring links for clients without an account
            </CardDescription>
          </CardHeader>
          <CardContent>
            {links.isPending ? (
              <LoadingRows rows={2} />
            ) : links.isError ? (
              <ErrorState error={links.error} onRetry={() => void links.refetch()} />
            ) : links.data.length === 0 ? (
              <p className="text-sm text-muted-foreground">No share links for this audit.</p>
            ) : (
              <ul className="divide-y text-sm">
                {links.data.map((link) => (
                  <li key={link.id} className="flex items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium">{SCOPE_LABEL[link.scope]}</span>
                      <span className="block text-xs text-muted-foreground">
                        {link.revokedAt
                          ? `Revoked ${formatRelative(link.revokedAt)}`
                          : link.active
                            ? `Expires ${formatDateTime(link.expiresAt)}`
                            : 'Expired'}{' '}
                        · {link.viewCount} views
                      </span>
                    </span>
                    {link.active && can('MEMBER') ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={revoke.isPending}
                        onClick={async () => {
                          try {
                            await revoke.mutateAsync(link.id);
                            toast.success('Link revoked');
                          } catch (error) {
                            toast.error(errorMessage(error));
                          }
                        }}
                      >
                        Revoke
                      </Button>
                    ) : (
                      <Badge variant="secondary">
                        {link.revokedAt ? 'revoked' : link.active ? 'active' : 'expired'}
                      </Badge>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Preview · {SCOPE_LABEL[scope]}</CardTitle>
          <CardDescription>Exactly what the PDF and share link show</CardDescription>
        </CardHeader>
        <CardContent>
          <iframe
            key={`${testRunId}-${scope}`}
            title={`${SCOPE_LABEL[scope]} preview`}
            src={reportPreviewUrl(orgId, testRunId, scope)}
            sandbox=""
            referrerPolicy="no-referrer"
            className="h-[900px] w-full rounded-md bg-white ring-1 ring-foreground/10"
          />
        </CardContent>
      </Card>
    </div>
  );
}

/** Reports center (P6-02/P6-03/P6-06): pick an audit, generate PDFs, share read-only links. */
export function ReportsCenter() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const runs = useTestRuns({ page: 1, pageSize: 50 });
  if (runs.isPending) {
    return <LoadingRows rows={4} />;
  }
  if (runs.isError) {
    return <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />;
  }
  const finished = runs.data.items.filter(
    (run) => run.status === 'COMPLETED' || run.status === 'PARTIAL',
  );
  if (finished.length === 0) {
    return (
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileTextIcon />
          </EmptyMedia>
          <EmptyTitle>No finished audits yet</EmptyTitle>
          <EmptyDescription>
            Reports are built from finished audits. Run an audit first.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const selected = finished.find((run) => run.id === params.get('run')) ?? finished[0];
  if (!selected) {
    return null;
  }
  const items = finished.map((run) => ({
    value: run.id,
    label: `${run.projectName} · ${formatDateTime(run.createdAt)}`,
  }));
  return (
    <div className="space-y-4">
      <Select
        items={items}
        value={selected.id}
        onValueChange={(value) =>
          value && router.replace(`${pathname}?run=${value}`, { scroll: false })
        }
      >
        <SelectTrigger className="w-full sm:w-96" aria-label="Audit">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-sm text-muted-foreground">
        Modules in this audit:{' '}
        {selected.modules.map((module) => MODULE_INFO[module].label).join(', ')}
      </p>
      <RunReports key={selected.id} testRunId={selected.id} modules={selected.modules} />
    </div>
  );
}
