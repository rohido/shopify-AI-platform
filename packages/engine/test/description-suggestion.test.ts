import { describe, expect, it } from 'vitest';
import {
  DESCRIPTION_SUGGESTION_INSTRUCTIONS,
  type DescriptionSubject,
  descriptionSuggestionRequest,
  unverifiedFigures,
} from '../src/index.js';

const subject: DescriptionSubject = {
  title: 'Linen Shirt',
  productType: 'Shirts',
  vendor: 'Acme',
  options: [{ name: 'Size', values: ['S', 'M', 'L'] }],
  description: 'Soft linen shirt. Machine wash at 30 °C.',
  problems: ['Product description says little that is specific'],
};

describe('description suggestion task (P12-03)', () => {
  it('sends the product’s own data and its problems, labelled', () => {
    const request = descriptionSuggestionRequest(subject);
    expect(request).toMatchObject({
      instructions: DESCRIPTION_SUGGESTION_INSTRUCTIONS,
      schemaName: 'description_suggestion',
    });
    expect(request.input).toBe(
      [
        'Product: Linen Shirt',
        'Type: Shirts',
        'Brand: Acme',
        'Options: Size: S, M, L',
        'Problems to fix:',
        '- Product description says little that is specific',
        'Current description:',
        'Soft linen shirt. Machine wash at 30 °C.',
      ].join('\n'),
    );
    const bare = descriptionSuggestionRequest({
      ...subject,
      productType: null,
      vendor: null,
      options: [],
      description: ' ',
      problems: [],
    }).input;
    expect(bare).toContain('Type: not given\nBrand: not given\nOptions: none');
    expect(bare).toContain('Problems to fix:\n- none\nCurrent description:\n(none)');
  });

  it('flags figures the input doesn’t hold', () => {
    expect(
      unverifiedFigures(subject, 'Breathable linen, washable at 30 °C, 180 gsm, in 3 sizes.'),
    ).toEqual(['180', '3']);
    expect(unverifiedFigures(subject, 'Machine wash at 30 °C.')).toEqual([]);
  });
});
