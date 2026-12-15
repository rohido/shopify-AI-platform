/** Names of one typeface differ between a design tool, a theme and a font service. */

const WEIGHTS: readonly (readonly [words: RegExp, weight: number])[] = [
  [/\b(thin|hairline)\b/, 100],
  [/\b(extra|ultra) ?light\b/, 200],
  [/\b(semi|demi) ?bold\b|\bdemi\b/, 600],
  [/\b(extra|ultra) ?bold\b/, 800],
  [/\blight\b/, 300],
  [/\bmedium\b/, 500],
  [/\bbold\b/, 700],
  [/\b(black|heavy)\b/, 900],
];
/** Parts of a name that say which cut or file format it is, not which typeface. */
const CUTS =
  /\b(thin|hairline|(extra|ultra) ?light|light|regular|normal|roman|book|medium|(semi|demi) ?bold|demi|(extra|ultra) ?bold|bold|black|heavy|italic|oblique|variable|var|vf|web ?font|web|wf|pro|std|lt|mt)\b/g;
const SYSTEM = /^(-apple-system|blinkmacsystemfont|system-ui|ui-sans-serif|sans-serif|\.?sf.*)$/i;

const wordsOf = (family: string): string =>
  family
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

function typefaceOf(family: string): string {
  if (SYSTEM.test(family.trim())) {
    return 'system';
  }
  const words = wordsOf(family);
  // A typeface called only “Book” or “Black” keeps its name.
  return (words.replace(CUTS, '') || words).replace(/\s+/g, '');
}

/** “Proxima Nova” and `proxima-nova`, “Harmonia Sans” and `HarmoniaSansPro-Bold`. */
export const sameTypeface = (a: string, b: string): boolean => typefaceOf(a) === typefaceOf(b);

/**
 * How bold letters really are: a theme may load each weight as a font of its own
 * (`Gilroy-Bold` at `font-weight: 400`).
 */
export function drawnWeight({
  fontFamily,
  fontWeight,
}: {
  fontFamily: string;
  fontWeight: number;
}) {
  if (fontWeight !== 400) {
    return fontWeight;
  }
  const words = wordsOf(fontFamily);
  return WEIGHTS.find(([pattern]) => pattern.test(words))?.[1] ?? fontWeight;
}
