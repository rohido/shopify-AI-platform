import { FIGMA_APP_HOST } from '@qa/core';

/** `/design/<key>/…`, `/file/<key>/…`, `/proto/<key>/…`, and a branch's `/branch/<key>/…`. */
const FILE_PATH =
  /^\/(?:design|file|proto)\/([A-Za-z0-9]{10,64})(?:\/branch\/([A-Za-z0-9]{10,64}))?(?:\/|$)/;

export interface FigmaFileLink {
  /** The file to read; a branch link gives the branch's own key. */
  fileKey: string;
  /** The layer the link points at (`node-id=12-34` → `12:34`), if any. */
  nodeId: string | null;
}

/** The file a pasted Figma link points at, or null when it isn't a link to a design file. */
export function parseFigmaFileLink(input: string): FigmaFileLink | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    (host !== FIGMA_APP_HOST && !host.endsWith(`.${FIGMA_APP_HOST}`))
  ) {
    return null;
  }
  const match = FILE_PATH.exec(url.pathname);
  const fileKey = match?.[2] ?? match?.[1];
  if (!fileKey) {
    return null;
  }
  const node = url.searchParams.get('node-id');
  return { fileKey, nodeId: node && /^\d+[-:]\d+$/.test(node) ? node.replace('-', ':') : null };
}
