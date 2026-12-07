'use client';

import type { VariantCheckDto, VariantMatrixDto } from '@qa/core';
import { CircleCheckIcon, CircleXIcon, MinusIcon } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const fileName = (url: string | null) => url?.split('?')[0]?.split('/').pop() ?? '—';
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/** One verdict: icon plus words, so it reads without colour. */
function Verdict({ check, children }: { check: VariantCheckDto; children: React.ReactNode }) {
  const icon =
    check === 'PASS' ? (
      <CircleCheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
    ) : check === 'FAIL' ? (
      <CircleXIcon className="size-4 shrink-0 text-red-600 dark:text-red-400" />
    ) : (
      <MinusIcon className="size-4 shrink-0 text-muted-foreground" />
    );
  const label = check === 'PASS' ? 'OK' : check === 'FAIL' ? 'Wrong' : 'Not checked';
  return (
    <span className="flex items-start gap-1.5">
      {icon}
      <span className="sr-only">{label}: </span>
      <span className={check === 'FAIL' ? 'font-medium' : undefined}>{children}</span>
    </span>
  );
}

/**
 * The variant matrix (P9-01): for each product and variant, what the platform serves for it and
 * what the page showed once a shopper picked it.
 */
export function VariantMatrix({ matrix }: { matrix: VariantMatrixDto }) {
  return (
    <section className="space-y-3" aria-labelledby="variant-matrix-heading">
      <div>
        <h2 id="variant-matrix-heading" className="text-base font-medium">
          Variant matrix
        </h2>
        <p className="text-sm text-muted-foreground">
          Each variant was picked like a shopper would. Expected values come from what the platform
          serves for the variant (in the visitor’s currency); admin values are shown for reference.
        </p>
      </div>
      {matrix.rows.length > 0 ? (
        <div className="overflow-x-auto rounded-lg ring-1 ring-foreground/10">
          <Table className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead>Variant</TableHead>
                <TableHead>Price</TableHead>
                <TableHead>Link</TableHead>
                <TableHead>Add to cart</TableHead>
                <TableHead>Photo</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {matrix.rows.map((row) => (
                <TableRow key={`${row.productUrl}-${row.variantId}`} className="align-top">
                  <TableCell className="min-w-44">
                    <span className="font-medium">{row.variant}</span>
                    <span className="block text-xs text-muted-foreground">
                      {row.product} · {row.variantId}
                    </span>
                    {row.note ? (
                      <span className="mt-1 block text-xs text-amber-700 dark:text-amber-400">
                        {row.note}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="min-w-40">
                    <Verdict check={row.checks.price}>
                      {row.shown?.price ?? '—'}
                      <span className="block text-xs text-muted-foreground">
                        expected {row.expected.price} {row.expected.currency ?? ''}
                        {row.admin ? ` · admin ${row.admin.price} ${row.admin.currency}` : ''}
                      </span>
                    </Verdict>
                  </TableCell>
                  <TableCell className="min-w-40">
                    <Verdict check={row.checks.url}>
                      <span className="break-all">{row.shown?.url ?? '—'}</span>
                    </Verdict>
                  </TableCell>
                  <TableCell className="min-w-36">
                    <Verdict check={row.checks.availability}>
                      {row.shown
                        ? row.shown.addToCart === 'ENABLED'
                          ? 'Enabled'
                          : 'Disabled'
                        : '—'}
                      <span className="block text-xs text-muted-foreground">
                        {row.expected.available ? 'in stock' : 'sold out'}
                      </span>
                    </Verdict>
                  </TableCell>
                  <TableCell className="min-w-40">
                    <Verdict check={row.checks.image}>
                      <span className="break-all">{fileName(row.shown?.image ?? null)}</span>
                      {row.expected.image ? (
                        <span className="block text-xs break-all text-muted-foreground">
                          expected {fileName(row.expected.image)}
                        </span>
                      ) : null}
                    </Verdict>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {matrix.deepLinks.length > 0 ? (
        <div className="space-y-1 text-sm">
          <h3 className="font-medium">Variant links</h3>
          <ul className="space-y-1">
            {matrix.deepLinks.map((link) => (
              <li key={`${link.productUrl}-${link.variantId}`}>
                <Verdict check={link.preselected && link.price !== 'FAIL' ? 'PASS' : 'FAIL'}>
                  {pathOf(link.productUrl)}?variant={link.variantId} ({link.variant}){' '}
                  {link.preselected ? 'opens this variant' : 'opens another variant'}
                  {link.preselected && link.price === 'FAIL' ? ', but shows another price' : ''}
                </Verdict>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {matrix.skipped.length > 0 ? (
        <div className="text-sm text-muted-foreground">
          <h3 className="font-medium text-foreground">Not checked</h3>
          <ul className="list-disc pl-5">
            {matrix.skipped.map((entry) => (
              <li key={entry.productUrl}>
                <span className="break-all">{pathOf(entry.productUrl)}</span>: {entry.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
