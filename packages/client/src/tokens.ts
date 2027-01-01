// design/system/tokens.css is the only source of colours and sizes; nothing here restates a value.

/** Custom property `--name` off the document root, as authored, trimmed. */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The same token as a unit count — the number behind a `32px` geometry token. */
export function tokenPx(name: string): number {
  return Number.parseInt(token(name), 10);
}
