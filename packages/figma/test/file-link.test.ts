import { FIGMA_APP_HOST } from '@qa/core';
import { describe, expect, it } from 'vitest';
import { parseFigmaFileLink } from '../src/file-link.js';

const APP = `https://www.${FIGMA_APP_HOST}`;
const KEY = 'AbCdEfGhIj123';

describe('Figma file links', () => {
  it('reads the file from design, file and prototype links, and a branch’s own key', () => {
    expect(parseFigmaFileLink(` ${APP}/design/${KEY}/Store?node-id=12-34&t=abc `)).toEqual({
      fileKey: KEY,
      nodeId: '12:34',
    });
    expect(parseFigmaFileLink(`${APP}/file/${KEY}/Store`)).toEqual({ fileKey: KEY, nodeId: null });
    expect(parseFigmaFileLink(`https://${FIGMA_APP_HOST}/proto/${KEY}`)?.fileKey).toBe(KEY);
    expect(parseFigmaFileLink(`${APP}/design/${KEY}/branch/BrAnChKeY9876/Store`)?.fileKey).toBe(
      'BrAnChKeY9876',
    );
  });

  it('refuses links that aren’t to a Figma design file', () => {
    for (const input of [
      'not a link',
      `http://www.${FIGMA_APP_HOST}/design/${KEY}/Store`,
      `https://elsewhere.example/design/${KEY}/Store`,
      `https://${FIGMA_APP_HOST}.elsewhere.example/design/${KEY}/Store`,
      `${APP}/board/${KEY}/Whiteboard`,
      `${APP}/design/short/Store`,
      `${APP}/files/recents-and-sharing`,
    ]) {
      expect(parseFigmaFileLink(input)).toBeNull();
    }
  });
});
