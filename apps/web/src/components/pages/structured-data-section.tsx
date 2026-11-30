import type { StructuredData, StructuredProduct } from '@qa/core';
import { Badge } from '@/components/ui/badge';

const sourceLabel = (source: string) => (source === 'JSON_LD' ? 'JSON-LD' : 'Microdata');

function ProductItem({ product }: { product: StructuredProduct }) {
  const shown = product.offers.slice(0, 6);
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{product.name ?? '(no name)'}</span>
        <Badge variant="outline">{product.type}</Badge>
        <Badge variant="secondary">{sourceLabel(product.source)}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        {product.imageCount} image{product.imageCount === 1 ? '' : 's'} · brand{' '}
        {product.brand ?? '—'} ·{' '}
        {product.gtin
          ? `GTIN ${product.gtin}`
          : product.sku
            ? `SKU ${product.sku}`
            : 'no identifier'}
        {product.rating
          ? ` · rating ${product.rating.ratingValue ?? '?'} (${product.rating.reviewCount ?? product.rating.ratingCount ?? '?'} reviews)`
          : ''}
      </p>
      {shown.length > 0 ? (
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 text-left font-normal">Offer</th>
              <th className="py-1 text-right font-normal">Price</th>
              <th className="py-1 text-right font-normal">Availability</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((offer, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: offers have no stable id; order is stable
              <tr key={index} className="border-t">
                <td className="py-1">{offer.sku ?? `#${index + 1}`}</td>
                <td className="py-1 text-right tabular-nums">
                  {offer.price ?? '—'} {offer.priceCurrency ?? ''}
                </td>
                <td className="py-1 text-right">{offer.availability ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : product.priceRange ? (
        <p className="text-xs">
          Price range {product.priceRange.lowPrice ?? '?'}–{product.priceRange.highPrice ?? '?'}{' '}
          {product.priceRange.priceCurrency ?? ''}
        </p>
      ) : (
        <p className="text-xs text-destructive">No offers</p>
      )}
      {product.offers.length > shown.length ? (
        <p className="text-xs text-muted-foreground">
          + {product.offers.length - shown.length} more offers
        </p>
      ) : null}
    </div>
  );
}

/** What schema.org markup a page carries (P7-01), as the SEO checks read it. */
export function StructuredDataSection({ data }: { data: StructuredData }) {
  const invalid = data.blocks.filter((block) => block.error !== null);
  if (data.blocks.length === 0) {
    return <p className="text-sm text-muted-foreground">No JSON-LD or microdata on this page.</p>;
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {data.blocks.map((block, index) => (
          <Badge
            // biome-ignore lint/suspicious/noArrayIndexKey: blocks have no stable id; order is stable
            key={index}
            variant={block.error ? 'destructive' : 'outline'}
          >
            {block.error ? 'Invalid JSON-LD' : block.types.join(', ') || 'Untyped'} ·{' '}
            {sourceLabel(block.source)}
          </Badge>
        ))}
      </div>
      {invalid.map((block, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: errors have no stable id
        <p key={index} className="font-mono text-xs break-words text-destructive">
          {block.error}
        </p>
      ))}
      {data.products.map((product, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: products have no stable id on a page
        <ProductItem key={index} product={product} />
      ))}
      {data.breadcrumbs.map((list, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: breadcrumb lists have no stable id
        <p key={index} className="text-sm">
          <span className="text-muted-foreground">Breadcrumb: </span>
          {list.items
            .map((item) => `${item.position ?? '?'}. ${item.name ?? item.url ?? '—'}`)
            .join(' › ')}
        </p>
      ))}
      {data.articles.map((article, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: articles have no stable id on a page
        <p key={index} className="text-sm">
          <span className="text-muted-foreground">{article.type}: </span>
          {article.headline ?? '(no headline)'} · {article.datePublished ?? 'no date'} ·{' '}
          {article.author ?? 'no author'}
        </p>
      ))}
      {data.organizations.map((organization, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: organizations have no stable id on a page
        <p key={index} className="text-sm">
          <span className="text-muted-foreground">{organization.type}: </span>
          {organization.name ?? '(no name)'}
          {organization.logo ? ' · logo' : ''}
          {organization.sameAs > 0 ? ` · ${organization.sameAs} profiles` : ''}
        </p>
      ))}
    </div>
  );
}
