// design/system/tokens.css is the only source of colours and sizes; nothing here restates a value.

/** Custom property `--name` off the document root, as authored, trimmed. */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The same token as the number Phaser wants. Handles 3- and 6-digit hex. */
export function tokenColor(name: string): number {
  const hex = token(name).replace('#', '');
  const rgb = hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex;
  return parseInt(rgb, 16);
}

/** The same token as a unit count — the number behind a `32px` geometry token. */
export function tokenPx(name: string): number {
  return Number.parseInt(token(name), 10);
}
