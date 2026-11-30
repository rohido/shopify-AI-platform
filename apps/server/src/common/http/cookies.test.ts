import { describe, expect, it } from 'vitest';
import { readCookie } from './cookies.js';

describe('readCookie', () => {
  it('reads one cookie among many', () => {
    expect(readCookie('a=1; qa_session=abc%2B; b=2', 'qa_session')).toBe('abc+');
  });

  it('handles missing headers, names and malformed values', () => {
    expect(readCookie(undefined, 'qa_session')).toBeUndefined();
    expect(readCookie('a=1', 'qa_session')).toBeUndefined();
    expect(readCookie('qa_session=%E0%A4%A', 'qa_session')).toBeUndefined();
    expect(readCookie('noequals; qa_session=x', 'qa_session')).toBe('x');
  });
});
