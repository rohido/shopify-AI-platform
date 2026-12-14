import type { ContentIssueType, ContentSubject } from '@qa/engine';

/**
 * The labelled set for the content-quality eval (PLAN P12-05, D-064): 20 product descriptions and
 * 5 blog articles written clean, and copies with one known defect each — 100 products and 20
 * articles in all, a fifth of them left clean to count false alarms. Names are made up.
 */

export interface LabelledItem {
  id: string;
  subject: ContentSubject;
  /** Issue types a good model must report. */
  expected: ContentIssueType[];
  /** Types it may also report without being wrong (a thin text is also incomplete). */
  acceptable: ContentIssueType[];
  /** The words the defect put in, as a model would quote them. */
  evidence: string[];
}

interface BaseProduct {
  title: string;
  category: string;
  intro: string;
  features: string;
  /** Spec lines: what a shopper of the category needs to decide (sizes, materials, fit). */
  specs: string[];
  /** States one of the facts above differently. */
  contradiction: string;
  /** [measurement, the same measurement in another unit system]; null without two of a kind. */
  unitMix: [string, string] | null;
  /** [word in the text, a misspelling or misuse of it]. */
  typos: [string, string][];
}

interface BaseArticle {
  title: string;
  category: string;
  paragraphs: string[];
  contradiction: string;
  typos: [string, string][];
  thin: string;
}

const PRODUCTS: BaseProduct[] = [
  {
    title: 'Organic Cotton Crew Tee',
    category: 'Apparel / T-shirts',
    intro: 'A soft, everyday crew-neck tee cut for a relaxed fit.',
    features:
      'The fabric is garment-dyed for a lived-in look and keeps its shape after many washes.',
    specs: [
      'Material: 100% organic cotton jersey, 180 g/m².',
      'Sizes: XS to XXL; the model wears size M.',
      'Size M measures 52 cm across the chest and 71 cm in length.',
      'Care: machine wash at 30 °C, tumble dry low.',
    ],
    contradiction: 'Its polyester blend dries quickly after a workout.',
    unitMix: ['71 cm in length', '28 inches in length'],
    typos: [
      ['everyday', 'everday'],
      ['washes', 'washs'],
    ],
  },
  {
    title: 'Merino Wool Beanie',
    category: 'Accessories / Hats',
    intro: 'A fine-knit beanie that keeps you warm without bulk.',
    features: 'It regulates temperature and resists odour, so it stays fresh on multi-day trips.',
    specs: [
      'Material: 100% extra-fine merino wool.',
      'Size: one size, stretches to fit heads from 54 to 60 cm around.',
      'Care: hand wash cold and dry flat.',
    ],
    contradiction: 'The acrylic yarn makes it fully machine washable at 60 °C.',
    unitMix: ['from 54 to 60 cm around', 'from 54 cm to 23.6 inches around'],
    typos: [
      ['temperature', 'temprature'],
      ['fresh', 'fesh'],
    ],
  },
  {
    title: 'Linen Button-Down Shirt',
    category: 'Apparel / Shirts',
    intro: 'A breathable button-down shirt for warm days and travel.',
    features:
      'Stone-washed linen softens with every wear, and the mother-of-pearl buttons add a quiet finish.',
    specs: [
      'Material: 100% European flax linen.',
      'Fit: regular; sizes S to XXL. Size M has a 104 cm chest and a 74 cm back length.',
      'Care: machine wash at 40 °C; iron while damp.',
    ],
    contradiction: 'Its wrinkle-free cotton never needs ironing.',
    unitMix: ['a 74 cm back length', 'a 29 inch back length'],
    typos: [
      ['breathable', 'breatheable'],
      ['softens', 'softins'],
    ],
  },
  {
    title: 'Ridgeline Trail Running Shoes',
    category: 'Footwear / Running',
    intro: 'Lightweight trail shoes with grip for wet rock and loose gravel.',
    features:
      'A rock plate under the forefoot protects against sharp stones, and the mesh upper drains quickly after stream crossings.',
    specs: [
      'Sizes: UK 5 to 13, regular width.',
      'Upper: recycled polyester mesh; outsole: sticky rubber with 5 mm lugs.',
      'Heel-to-toe drop: 6 mm; weight: 290 g per shoe (UK 8).',
    ],
    contradiction: 'The waterproof membrane keeps every drop of water out on stream crossings.',
    unitMix: ['5 mm lugs', '0.2 inch lugs'],
    typos: [
      ['Lightweight', 'Lightwieght'],
      ['protects', 'protets'],
    ],
  },
  {
    title: 'Stoneware Coffee Mug',
    category: 'Kitchen / Mugs',
    intro: 'A hand-glazed stoneware mug with a generous handle.',
    features:
      'Each glaze pools a little differently in the kiln, so no two mugs look exactly alike.',
    specs: [
      'Capacity: 350 ml.',
      'Size: 9 cm tall, 8.5 cm across the rim.',
      'Care: dishwasher and microwave safe.',
    ],
    contradiction: 'Please wash it by hand only; it is not dishwasher safe.',
    unitMix: ['8.5 cm across the rim', '3.3 inches across the rim'],
    typos: [
      ['generous', 'generus'],
      ['differently', 'diffrently'],
    ],
  },
  {
    title: 'Cast Iron Skillet',
    category: 'Kitchen / Cookware',
    intro: 'A cast iron skillet that goes from hob to oven to table.',
    features:
      'It arrives seasoned with vegetable oil and builds a better non-stick surface the more you cook with it.',
    specs: [
      'Diameter: 26 cm at the rim; depth: 5 cm; weight: 2.4 kg.',
      'Suitable for gas, electric, induction and ceramic hobs, and ovens up to 260 °C.',
      'Care: hand wash, dry immediately and wipe with a little oil.',
    ],
    contradiction: 'The lightweight aluminium body weighs under 1 kg.',
    unitMix: ['depth: 5 cm', 'depth: 2 inches'],
    typos: [
      ['seasoned', 'seasonned'],
      ['surface', 'surfase'],
    ],
  },
  {
    title: 'Harlow Oak Dining Table',
    category: 'Furniture / Tables',
    intro: 'A solid oak dining table that seats six in comfort.',
    features:
      'The top is finished with a hard-wax oil that brings out the grain and resists everyday spills.',
    specs: [
      'Dimensions: 180 cm long, 90 cm wide, 75 cm high.',
      'Material: solid European oak top and legs.',
      'Delivered flat-packed; the legs attach with four bolts.',
    ],
    contradiction: 'An engineered pine veneer keeps the price low.',
    unitMix: ['90 cm wide', '35 inches wide'],
    typos: [
      ['comfort', 'confort'],
      ['resists', 'resits'],
    ],
  },
  {
    title: 'Elm Velvet Three-Seat Sofa',
    category: 'Furniture / Sofas',
    intro: 'A deep three-seat sofa upholstered in soft cotton velvet.',
    features:
      'Feather-wrapped foam cushions hold their shape while staying soft, and the removable covers make cleaning easy.',
    specs: [
      'Dimensions: 220 cm wide, 95 cm deep, 82 cm high; seat height 45 cm.',
      'Upholstery: 100% cotton velvet in sage green.',
      'Frame: kiln-dried hardwood.',
    ],
    contradiction: 'Its leather upholstery wipes clean in seconds.',
    unitMix: ['95 cm deep', '37 inches deep'],
    typos: [
      ['upholstered', 'upolstered'],
      ['cushions', 'cushons'],
    ],
  },
  {
    title: 'Brass Floor Lamp',
    category: 'Lighting / Floor lamps',
    intro: 'A slim floor lamp in brushed brass with a linen drum shade.',
    features: 'The shade spreads a warm, even light that suits reading corners and living rooms.',
    specs: [
      'Height: 155 cm; shade diameter: 40 cm.',
      'Bulb: E27 fitting, max 60 W, bulb not included.',
      'Cable: 2 m fabric cable with a foot switch.',
    ],
    contradiction: 'An E14 bulb is included in the box.',
    unitMix: ['shade diameter: 40 cm', 'shade diameter: 16 inches'],
    typos: [
      ['brushed', 'brushd'],
      ['spreads', 'spreds'],
    ],
  },
  {
    title: 'Leather Card Wallet',
    category: 'Accessories / Wallets',
    intro: 'A slim card wallet made from vegetable-tanned leather.',
    features:
      'It holds up to six cards and a few folded notes, and develops a rich patina with use.',
    specs: [
      'Material: full-grain vegetable-tanned leather, hand-stitched with waxed thread.',
      'Size: 10.5 × 7.5 cm, 0.6 cm thick when empty.',
    ],
    contradiction: 'The vegan polyurethane shell is easy to wipe clean.',
    unitMix: ['0.6 cm thick when empty', '0.25 inches thick when empty'],
    typos: [
      ['slim', 'slimm'],
      ['develops', 'develpos'],
    ],
  },
  {
    title: 'Waxed Canvas Daypack',
    category: 'Bags / Backpacks',
    intro: 'A daypack in waxed cotton canvas with leather straps.',
    features: 'The waxed finish sheds light rain, and a padded sleeve holds a laptop.',
    specs: [
      'Capacity: 20 litres.',
      'Size: 45 cm high, 30 cm wide, 14 cm deep; weight 1.1 kg.',
      'Material: waxed cotton canvas with vegetable-tanned leather trims.',
    ],
    contradiction: 'Its fully waterproof shell keeps everything dry in a downpour.',
    unitMix: ['14 cm deep', '5.5 inches deep'],
    typos: [
      ['finish', 'finsh'],
      ['padded', 'paded'],
    ],
  },
  {
    title: 'Insulated Steel Water Bottle',
    category: 'Outdoor / Bottles',
    intro: 'A double-walled bottle that keeps drinks cold for 24 hours or hot for 12.',
    features:
      'The leak-proof lid has a carry loop, and the powder-coated finish won’t sweat in a bag.',
    specs: [
      'Capacity: 750 ml.',
      'Material: 18/8 stainless steel with a BPA-free lid.',
      'Size: 26 cm tall, 7.5 cm in diameter; weight 380 g.',
      'Care: hand wash only.',
    ],
    contradiction: 'Toss it in the dishwasher whenever you like.',
    unitMix: ['7.5 cm in diameter', '3 inches in diameter'],
    typos: [
      ['double-walled', 'dubble-walled'],
      ['leak-proof', 'leek-proof'],
    ],
  },
  {
    title: 'Vitamin C Brightening Serum',
    category: 'Skincare / Serums',
    intro: 'A lightweight serum with 15% vitamin C to brighten dull skin.',
    features:
      'Ferulic acid and vitamin E keep the formula stable, and it absorbs quickly under moisturiser.',
    specs: [
      'Size: 30 ml in an amber glass bottle with a dropper.',
      'Key ingredients: 15% L-ascorbic acid, 0.5% ferulic acid, 1% vitamin E.',
      'Use: apply four drops each morning after cleansing, then sunscreen.',
    ],
    contradiction: 'This formula contains no vitamin C, so it suits very sensitive skin.',
    unitMix: null,
    typos: [
      ['brighten', 'brigthen'],
      ['absorbs', 'absorbes'],
    ],
  },
  {
    title: 'Lavender Soy Candle',
    category: 'Home fragrance / Candles',
    intro: 'A hand-poured candle scented with French lavender and a hint of cedar.',
    features: 'Soy wax burns cleanly and slowly, and the cotton wick is free of lead.',
    specs: [
      'Burn time: about 45 hours.',
      'Size: 200 g of wax in a 9 cm amber glass jar.',
      'Trim the wick to 5 mm before each use.',
    ],
    contradiction: 'Its paraffin wax gives an extra-strong scent throw.',
    unitMix: ['Trim the wick to 5 mm', 'Trim the wick to 0.2 inches'],
    typos: [
      ['scented', 'sented'],
      ['slowly', 'slowley'],
    ],
  },
  {
    title: 'Huila Single-Origin Coffee Beans',
    category: 'Coffee / Whole beans',
    intro: 'Whole beans from a single farm in Huila, Colombia, roasted to a medium profile.',
    features:
      'Expect notes of red apple, caramel and milk chocolate, with a sweet, rounded finish.',
    specs: [
      'Weight: 250 g (8.8 oz); roasted to order and shipped within two days.',
      'Process: washed; varieties: Caturra and Castillo.',
      'Best for filter and espresso; grind just before brewing.',
    ],
    contradiction: 'This dark roast blends beans from three countries.',
    unitMix: null,
    typos: [
      ['roasted', 'rosted'],
      ['caramel', 'carmel'],
    ],
  },
  {
    title: 'Clear Slim Phone Case',
    category: 'Accessories / Phone cases',
    intro: 'A slim, clear case that shows off your phone’s colour.',
    features:
      'Raised edges protect the screen and camera, and an anti-yellowing coating keeps it clear for longer.',
    specs: [
      'Compatible with: Nova 9 and Nova 9 Pro (not the Nova 9 Max).',
      'Material: shock-absorbing TPU bumper with a polycarbonate back.',
      'Works with wireless charging.',
    ],
    contradiction: 'It fits every phone model on the market.',
    unitMix: null,
    typos: [
      ['protect', 'protekt'],
      ['coating', 'coatting'],
    ],
  },
  {
    title: 'Pulse Wireless Earbuds',
    category: 'Electronics / Audio',
    intro: 'True wireless earbuds with active noise cancelling and a compact charging case.',
    features:
      'Three sizes of silicone tips give a secure seal, and transparency mode lets you hear announcements without taking them out.',
    specs: [
      'Battery: 8 hours per charge, 32 hours with the case; USB-C and wireless charging.',
      'Connectivity: Bluetooth 5.3, pairs with two devices at once.',
      'Water resistance: IPX4, for sweat and splashes.',
    ],
    contradiction: 'They are fully waterproof, so you can swim with them.',
    unitMix: null,
    typos: [
      ['secure', 'secuer'],
      ['announcements', 'anouncements'],
    ],
  },
  {
    title: 'Natural Rubber Yoga Mat',
    category: 'Fitness / Yoga',
    intro: 'A yoga mat made from natural rubber with a polyurethane top layer.',
    features:
      'The surface stays grippy even when your hands are damp, and alignment lines help you place your hands and feet.',
    specs: [
      'Size: 183 × 68 cm, 4 mm thick; weight 2.5 kg.',
      'Material: natural tree rubber base and polyurethane top; contains latex.',
      'Care: wipe with a damp cloth and keep out of direct sunlight.',
    ],
    contradiction: 'Being latex-free, it is safe for people with latex allergies.',
    unitMix: ['4 mm thick', '0.16 inches thick'],
    typos: [
      ['grippy', 'gripy'],
      ['alignment', 'allignment'],
    ],
  },
  {
    title: 'Wooden Building Blocks, 50 Pieces',
    category: 'Toys / Building',
    intro: 'A set of 50 beech-wood blocks in eight shapes for stacking and building.',
    features: 'Each block is sanded smooth and finished with water-based, child-safe paint.',
    specs: [
      'Age: 18 months and up; meets EN 71 toy safety standards.',
      'Contents: 50 blocks, the largest 12 cm long, in a cotton storage bag.',
      'Care: wipe clean; do not soak in water.',
    ],
    contradiction: 'Contains small parts and is not suitable for children under 3 years.',
    unitMix: null,
    typos: [
      ['stacking', 'staking'],
      ['smooth', 'smoth'],
    ],
  },
  {
    title: 'Mulberry Silk Pillowcase',
    category: 'Bedding / Pillowcases',
    intro: 'A pillowcase in 22-momme mulberry silk that is gentle on hair and skin.',
    features:
      'Silk creates less friction than cotton, which helps reduce morning frizz, and a hidden zip keeps the pillow in place.',
    specs: [
      'Material: 100% grade 6A mulberry silk, 22 momme.',
      'Size: standard, 50 × 75 cm.',
      'Care: hand wash cold, or machine wash on a delicate cycle in a mesh bag.',
    ],
    contradiction: 'The envelope closure means there is no zip to snag.',
    unitMix: ['50 × 75 cm', '50 cm × 29.5 inches'],
    typos: [
      ['gentle', 'gentel'],
      ['friction', 'fricton'],
    ],
  },
];

const ARTICLES: BaseArticle[] = [
  {
    title: 'How to wash and care for linen',
    category: 'Care guides',
    paragraphs: [
      'Linen gets softer with every wash, so a little care goes a long way. Wash it at 40 °C with a mild detergent and skip the fabric softener, which coats the fibres and makes them less absorbent.',
      'Dry linen on a line or tumble dry on low heat, and take it out while it is still slightly damp. For a crisp look, iron it while damp; for a relaxed look, shake it out and let it hang.',
      'Store clean linen somewhere dry and airy. Plastic boxes trap moisture, so a cotton bag or an open shelf is better.',
    ],
    contradiction: 'Always wash linen at 90 °C with plenty of fabric softener to keep it soft.',
    typos: [
      ['detergent', 'detergant'],
      ['moisture', 'moistrue'],
    ],
    thin: 'Linen is great. Wash it carefully.',
  },
  {
    title: 'Choosing the right grind for your coffee',
    category: 'Coffee notes',
    paragraphs: [
      'The right grind size depends on how long water stays in contact with the coffee. The shorter the brew, the finer the grind.',
      'Espresso needs a fine grind, close to powdered sugar, because the water passes through in under 30 seconds. A pour-over takes about three minutes and works best with a medium grind, similar to sand. A French press steeps for four minutes, so use a coarse grind that looks like sea salt.',
      'Grind just before brewing: ground coffee loses much of its aroma within half an hour.',
    ],
    contradiction: 'For espresso, use the coarsest setting your grinder has.',
    typos: [
      ['contact', 'contakt'],
      ['aroma', 'arome'],
    ],
    thin: 'Grind matters. Try different sizes.',
  },
  {
    title: 'Five ways to wear a beanie this winter',
    category: 'Style notes',
    paragraphs: [
      'A good beanie is the easiest way to add warmth and colour to a winter outfit. Here are five ways we wear ours.',
      'Pull it low over the ears on cold commutes, or fold the cuff twice for a shorter, tidier shape. Push it back for a relaxed weekend look, match it to your scarf for a put-together outfit, or pick a bright shade to lift a dark coat.',
      'Whatever the style, merino wool keeps you warm without itching and doesn’t hold on to odours.',
    ],
    contradiction: 'Merino is famously itchy, so wear a cotton liner underneath.',
    typos: [
      ['easiest', 'easyest'],
      ['tidier', 'tidyer'],
    ],
    thin: 'Beanies are nice. Wear one.',
  },
  {
    title: 'Caring for your cast iron skillet',
    category: 'Care guides',
    paragraphs: [
      'Cast iron lasts for generations if you look after its seasoning, the thin layer of baked-on oil that keeps food from sticking.',
      'After cooking, rinse the pan with hot water and a brush; a drop of mild soap is fine. Dry it straight away on a low flame so no water is left to cause rust, then rub in a thin film of vegetable oil.',
      'If rust does appear, scrub it off with steel wool, then wash, dry and season the pan again in the oven at 220 °C for an hour.',
    ],
    contradiction: 'Leave the pan to soak overnight in soapy water to loosen any residue.',
    typos: [
      ['generations', 'generatons'],
      ['straight', 'strait'],
    ],
    thin: 'Cast iron is tough. Look after it.',
  },
  {
    title: 'Why we only use organic cotton',
    category: 'Our materials',
    paragraphs: [
      'Every tee and sweatshirt we make starts with organic cotton grown without synthetic pesticides or fertilisers.',
      'Organic farming relies on crop rotation and natural pest control, which keeps the soil healthier and protects the people who work the fields. Our cotton is certified to the Global Organic Textile Standard from field to finished garment.',
      'It costs a little more to grow, but it feels just as soft and lasts just as long as conventional cotton.',
    ],
    contradiction:
      'About half of our range still uses conventional cotton treated with pesticides.',
    typos: [
      ['pesticides', 'pestisides'],
      ['healthier', 'healthyer'],
    ],
    thin: 'We like organic cotton. It is good.',
  },
];

const THIN_LINES = [
  'Our best seller. You will love it!',
  'High quality and great value. Order yours today.',
  'A must-have for every home.',
  'Simply the best. Buy now.',
];

const PLACEHOLDERS = [
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit.',
  '[Insert size chart here]',
  'Care instructions: TBD.',
  'Full description coming soon.',
];

const PRODUCT_DEFECTS: ContentIssueType[] = [
  'GRAMMAR',
  'THIN',
  'INCOMPLETE',
  'PLACEHOLDER',
  'UNIT_INCONSISTENCY',
  'CONTRADICTION',
];
const ARTICLE_DEFECTS: ContentIssueType[] = ['GRAMMAR', 'PLACEHOLDER', 'CONTRADICTION', 'THIN'];
const PRODUCT_DEFECTS_EACH = 4;
const ARTICLE_DEFECTS_EACH = 3;

/** `word` replaced once, as a whole word. */
function replaceWord(text: string, word: string, replacement: string): string {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`), replacement);
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

function productBody(base: BaseProduct, specs = base.specs, extra: string | null = null): string {
  return [`${base.intro} ${base.features}`, extra, specs.join('\n')]
    .filter((part): part is string => Boolean(part))
    .join('\n\n');
}

function productItem(
  base: BaseProduct,
  index: number,
  defect: ContentIssueType | null,
): LabelledItem {
  const subject = (body: string): ContentSubject => ({
    kind: 'PRODUCT',
    title: base.title,
    body,
    category: base.category,
  });
  const item = (body: string, evidence: string[], acceptable: ContentIssueType[] = []) => ({
    id: `product-${slug(base.title)}-${defect ? slug(defect) : 'clean'}`,
    subject: subject(body),
    expected: defect ? [defect] : [],
    acceptable,
    evidence,
  });
  switch (defect) {
    case null:
      return item(productBody(base), []);
    case 'GRAMMAR': {
      let body = productBody(base);
      for (const [word, wrong] of base.typos) {
        body = replaceWord(body, word, wrong);
      }
      return item(
        body,
        base.typos.map(([, wrong]) => wrong),
      );
    }
    case 'THIN': {
      const line = THIN_LINES[index % THIN_LINES.length] ?? '';
      return item(line, [], ['INCOMPLETE']);
    }
    case 'INCOMPLETE':
      // Only the sales copy: no size, material, capacity or compatibility left.
      return item(productBody(base, []), [], ['THIN']);
    case 'PLACEHOLDER': {
      const placeholder = PLACEHOLDERS[index % PLACEHOLDERS.length] ?? '';
      return item(productBody(base, base.specs, placeholder), [placeholder]);
    }
    case 'UNIT_INCONSISTENCY': {
      const [original, mixed] = base.unitMix ?? ['', ''];
      return item(productBody(base).replace(original, mixed), [mixed]);
    }
    case 'CONTRADICTION': {
      const body = productBody({ ...base, features: `${base.features} ${base.contradiction}` });
      return item(body, [base.contradiction]);
    }
  }
}

function articleItem(
  base: BaseArticle,
  index: number,
  defect: ContentIssueType | null,
): LabelledItem {
  const text = (paragraphs: string[]) => paragraphs.join('\n\n');
  const item = (body: string, evidence: string[]): LabelledItem => ({
    id: `article-${slug(base.title)}-${defect ? slug(defect) : 'clean'}`,
    subject: { kind: 'ARTICLE', title: base.title, body, category: base.category },
    expected: defect ? [defect] : [],
    acceptable: [],
    evidence,
  });
  switch (defect) {
    case 'GRAMMAR': {
      let body = text(base.paragraphs);
      for (const [word, wrong] of base.typos) {
        body = replaceWord(body, word, wrong);
      }
      return item(
        body,
        base.typos.map(([, wrong]) => wrong),
      );
    }
    case 'PLACEHOLDER': {
      const placeholder = PLACEHOLDERS[index % PLACEHOLDERS.length] ?? '';
      const [first, ...rest] = base.paragraphs;
      return item(text([first ?? '', placeholder, ...rest]), [placeholder]);
    }
    case 'CONTRADICTION': {
      const paragraphs = base.paragraphs.map((paragraph, at) =>
        at === 1 ? `${paragraph} ${base.contradiction}` : paragraph,
      );
      return item(text(paragraphs), [base.contradiction]);
    }
    case 'THIN':
      return item(base.thin, []);
    default:
      return item(text(base.paragraphs), []);
  }
}

/** The defects of one base text: `count` of `kinds`, starting at a different one for each base. */
function defectsFor(
  kinds: readonly ContentIssueType[],
  index: number,
  count: number,
  applies: (kind: ContentIssueType) => boolean,
): ContentIssueType[] {
  const chosen: ContentIssueType[] = [];
  for (let step = 0; step < kinds.length && chosen.length < count; step += 1) {
    const kind = kinds[(index + step) % kinds.length];
    if (kind && applies(kind)) {
      chosen.push(kind);
    }
  }
  return chosen;
}

/** The whole set, in a fixed order: each base text clean, then with each of its defects. */
export function contentQualitySet(): LabelledItem[] {
  const products = PRODUCTS.flatMap((base, index) => [
    productItem(base, index, null),
    ...defectsFor(
      PRODUCT_DEFECTS,
      index,
      PRODUCT_DEFECTS_EACH,
      (kind) => kind !== 'UNIT_INCONSISTENCY' || base.unitMix !== null,
    ).map((defect) => productItem(base, index, defect)),
  ]);
  const articles = ARTICLES.flatMap((base, index) => [
    articleItem(base, index, null),
    ...defectsFor(ARTICLE_DEFECTS, index, ARTICLE_DEFECTS_EACH, () => true).map((defect) =>
      articleItem(base, index, defect),
    ),
  ]);
  return [...products, ...articles];
}
