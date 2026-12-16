import { describe, expect, it } from 'vitest';
import { toJsonObject, toJsonValue } from './json.js';

describe('JSON for the database', () => {
  it('leaves what Postgres takes as it is', () => {
    const value = { title: 'Crêpes 🥞 “to go”', path: 'C:\\u0000', list: [1, null, 'a\nb'] };
    expect(toJsonObject(value)).toEqual(value);
    expect(toJsonObject({ ...value, half: '\ud83e' })).toEqual({ ...value, half: '\ufffd' });
  });

  it('takes out a NUL and half an emoji, in names as well', () => {
    const cut = 'Summer sale 🎉'.slice(0, -1);
    expect(toJsonValue([{ [`a${cut}`]: `b\0c${cut}` }, '🎉\0'])).toEqual([
      { 'aSummer sale \ufffd': 'bcSummer sale \ufffd' },
      '🎉',
    ]);
  });
});
