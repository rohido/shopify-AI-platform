/**
 * Money as shoppers see it: amounts read from price texts with the currency's decimals, compared
 * with the platform's amounts in minor units (cents), which its cart and product JSON use.
 */

/** Amounts in a price text, read with the currency's decimals (“$1,299.00”, “1.299,00 €”, “₹1,29,999”). */
export function amountsIn(text: string, decimals = 2): number[] {
  return [...text.matchAll(/\d[\d.,  ' ]*\d|\d/g)].flatMap((match) => {
    const raw = match[0].replace(/[  ' ]/g, '');
    const lastDot = raw.lastIndexOf('.');
    const lastComma = raw.lastIndexOf(',');
    const last = Math.max(lastDot, lastComma);
    const fraction = last >= 0 ? raw.length - last - 1 : 0;
    // The last separator is the decimal one when the currency has decimals and it's followed by them.
    const decimal = last >= 0 && decimals > 0 && fraction === decimals;
    const whole = (decimal ? raw.slice(0, last) : raw).replace(/[.,]/g, '');
    const value = Number(decimal ? `${whole}.${raw.slice(last + 1)}` : whole);
    return Number.isFinite(value) ? [value] : [];
  });
}

/** Minor-unit digits of a currency (2 for USD, 0 for JPY, 3 for KWD). */
export function currencyDecimals(currency: string | null): number {
  if (!currency) {
    return 2;
  }
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** Whether any of the texts shows the amount (minor units, e.g. cents). */
export function showsAmount(texts: readonly string[], cents: number, decimals: number): boolean {
  return texts.some((text) =>
    amountsIn(text, decimals).some((amount) => Math.abs(amount - cents / 100) < 0.005),
  );
}
