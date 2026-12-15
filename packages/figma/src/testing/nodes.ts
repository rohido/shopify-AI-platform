/** Layers of mock designs, as Figma's REST API returns them. */

export type Json = Record<string, unknown>;

export const rgb = (hex: string, a = 1) => ({
  r: Number.parseInt(hex.slice(1, 3), 16) / 255,
  g: Number.parseInt(hex.slice(3, 5), 16) / 255,
  b: Number.parseInt(hex.slice(5, 7), 16) / 255,
  a,
});
export const solid = (hex: string) => [{ type: 'SOLID', color: rgb(hex) }];
export const box = (x: number, y: number, width: number, height: number) => ({
  absoluteBoundingBox: { x, y, width, height },
});

export interface TextSpec {
  id: string;
  name: string;
  text: string;
  at: [number, number, number, number];
  font: [family: string, weight: number, size: number, lineHeight: number];
  color: string;
  extra?: Json;
}

export const text = ({ id, name, text: characters, at, font, color, extra }: TextSpec): Json => ({
  id,
  name,
  type: 'TEXT',
  ...box(...at),
  fills: solid(color),
  characters,
  style: {
    fontFamily: font[0],
    fontWeight: font[1],
    fontSize: font[2],
    lineHeightPx: font[3],
    lineHeightUnit: 'PIXELS',
    letterSpacing: 0,
    textAlignHorizontal: 'LEFT',
    ...extra,
  },
});

export const frame = (
  id: string,
  name: string,
  at: [number, number, number, number],
  background: string,
  children: Json[],
): Json => ({ id, name, type: 'FRAME', ...box(...at), fills: solid(background), children });
