import type { SecurityFacts } from '@qa/core';
import { CheckIcon, InfoIcon, XIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDate, formatDateTime } from '@/lib/format';
import { CATEGORY_LABELS, SCAN_LEVEL_INFO } from '@/lib/security';
import { SecurityAccessCard } from './security-access-card';

function Flag({ ok, label }: { ok: boolean; label: string }) {
  return ok ? (
    <CheckIcon className="size-4 text-emerald-600" aria-label={`${label}: yes`} />
  ) : (
    <XIcon className="size-4 text-destructive" aria-label={`${label}: no`} />
  );
}

type HeaderState = SecurityFacts['headers'][number]['state'];

function HeaderStateCell({ state, name }: { state: HeaderState; name: string }) {
  switch (state) {
    case 'OK':
      return <Flag ok label={name} />;
    case 'FAILING':
      return <Flag ok={false} label={name} />;
    case 'PLATFORM':
      return (
        <Badge variant="secondary" aria-label={`${name}: managed by the platform`}>
          platform
        </Badge>
      );
    case 'NOT_APPLICABLE':
      return <span className="text-xs text-muted-foreground">n/a</span>;
  }
}

/**
 * Security dashboard: transport, header matrix, cookie flags, login/CORS/rate limits and the
 * third-party inventory.
 */
export function SecurityFactsView({ facts }: { facts: SecurityFacts }) {
  const { https, httpRedirect } = facts;
  const level = SCAN_LEVEL_INFO[facts.scanLevel];
  return (
    <div className="space-y-4">
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Badge variant="outline">{level.label} scan</Badge>
        {level.description}
      </p>
      {facts.scripts ? (
        <p className="text-sm text-muted-foreground">
          {facts.scripts.scanned} of the site’s own scripts read · {facts.scripts.sourceMaps}{' '}
          {facts.scripts.sourceMaps === 1 ? 'source map' : 'source maps'} published
          {facts.scripts.skipped > 0 ? ` · ${facts.scripts.skipped} couldn’t be read` : ''}
        </p>
      ) : null}
      {facts.files ? (
        <p className="text-sm text-muted-foreground">
          {facts.files.probed} sensitive file paths checked · {facts.files.exposed} readable
        </p>
      ) : facts.scripts && facts.platformManaged ? (
        <p className="text-sm text-muted-foreground">
          Sensitive files aren’t probed here: the platform serves every path of the storefront.
        </p>
      ) : null}
      {facts.platformManaged ? (
        <Alert>
          <InfoIcon />
          <AlertDescription>
            This storefront is hosted by Shopify, which controls response headers and platform
            cookies. Gaps there are shown as information, not as defects for the merchant.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Card size="sm">
          <CardHeader>
            <CardTitle>HTTPS certificate</CardTitle>
            <CardDescription>What browsers see on port 443</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {https === null ? (
              <p className="text-muted-foreground">Not checked</p>
            ) : https.reachable ? (
              <>
                <p className="flex items-center gap-2">
                  <Flag ok={https.authorized} label="Valid certificate" />
                  {https.authorized ? 'Valid certificate' : `Invalid: ${https.error ?? 'unknown'}`}
                </p>
                <p className="text-muted-foreground">
                  {https.issuer ?? 'Unknown issuer'} · {https.protocol ?? 'unknown protocol'}
                </p>
                {https.validTo ? (
                  <p className="text-muted-foreground">Expires {formatDateTime(https.validTo)}</p>
                ) : null}
              </>
            ) : (
              <p className="flex items-center gap-2">
                <Flag ok={false} label="HTTPS available" />
                HTTPS unavailable{https.error ? ` (${https.error})` : ''}
              </p>
            )}
          </CardContent>
        </Card>
        <Card size="sm">
          <CardHeader>
            <CardTitle>HTTP → HTTPS</CardTitle>
            <CardDescription>How plain http:// is answered</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {httpRedirect === null ? (
              <p className="text-muted-foreground">Not checked</p>
            ) : httpRedirect.status === null ? (
              <p className="text-muted-foreground">
                No response on port 80 ({httpRedirect.error ?? 'unknown'})
              </p>
            ) : (
              <>
                <p className="flex items-center gap-2">
                  <Flag
                    ok={
                      [301, 308].includes(httpRedirect.status) &&
                      (httpRedirect.location ?? '').startsWith('https://')
                    }
                    label="Permanent redirect to HTTPS"
                  />
                  HTTP {httpRedirect.status}
                </p>
                {httpRedirect.location ? (
                  <p className="break-all text-muted-foreground">→ {httpRedirect.location}</p>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Security headers</CardTitle>
          <CardDescription className="break-all">
            {facts.checkedUrl ?? 'No page checked'}
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Header</TableHead>
                <TableHead>Value</TableHead>
                <TableHead className="w-24 text-center">Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {facts.headers.map((header) => (
                <TableRow key={header.name}>
                  <TableCell className="font-mono text-xs whitespace-nowrap">
                    {header.name}
                  </TableCell>
                  <TableCell
                    className="max-w-md truncate font-mono text-xs text-muted-foreground"
                    title={header.value ?? undefined}
                  >
                    {header.value ?? 'not sent'}
                  </TableCell>
                  <TableCell>
                    <span className="flex justify-center">
                      <HeaderStateCell state={header.state} name={header.name} />
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card size="sm">
          <CardHeader>
            <CardTitle>Cookies</CardTitle>
            <CardDescription>Names and flags only — values are never stored</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {facts.cookies.length === 0 ? (
              <p className="text-sm text-muted-foreground">No cookies were set during the crawl.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead className="text-center">Secure</TableHead>
                    <TableHead className="text-center">HttpOnly</TableHead>
                    <TableHead>SameSite</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {facts.cookies.map((cookie) => (
                    <TableRow key={cookie.name}>
                      <TableCell className="font-mono text-xs">{cookie.name}</TableCell>
                      <TableCell>
                        <span className="flex justify-center">
                          <Flag ok={cookie.secure} label="Secure" />
                        </span>
                      </TableCell>
                      <TableCell>
                        <span className="flex justify-center">
                          <Flag ok={cookie.httpOnly} label="HttpOnly" />
                        </span>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {cookie.sameSite ?? 'not set'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        {/* Audits before P11-05 have none of these facts. */}
        {facts.cors ? <SecurityAccessCard facts={facts} /> : null}
        {/* Five columns: the inventory gets the full width. */}
        <Card size="sm" className="md:col-span-2">
          <CardHeader>
            <CardTitle>Third-party scripts & frames</CardTitle>
            <CardDescription>Every external domain running code on the storefront</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {facts.thirdParties.length === 0 ? (
              <p className="text-sm text-muted-foreground">No external scripts or frames found.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Domain</TableHead>
                    <TableHead>What it is</TableHead>
                    <TableHead className="text-right">Pages</TableHead>
                    <TableHead className="text-right">Scripts</TableHead>
                    <TableHead>First seen</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {facts.thirdParties.map((party) => (
                    <TableRow key={party.host}>
                      <TableCell className="text-sm">
                        <span className="flex flex-wrap items-center gap-1.5">
                          {party.host}
                          {party.owner === 'PLATFORM' ? (
                            <Badge variant="secondary">platform</Badge>
                          ) : null}
                          {party.isNew ? <Badge variant="outline">new</Badge> : null}
                          {party.suspicious.length > 0 ? (
                            <Badge variant="destructive" title={party.suspicious.join('; ')}>
                              suspicious
                            </Badge>
                          ) : null}
                        </span>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {party.vendor
                          ? `${party.vendor} · ${CATEGORY_LABELS[party.category]}`
                          : 'Unknown vendor'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{party.pages}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {party.bytes === null
                          ? '—'
                          : `${Math.max(1, Math.round(party.bytes / 1024))} KB`}
                      </TableCell>
                      <TableCell className="text-muted-foreground whitespace-nowrap">
                        {party.firstSeen
                          ? formatDate(party.firstSeen)
                          : party.isNew
                            ? 'this audit'
                            : '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
