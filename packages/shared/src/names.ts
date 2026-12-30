/** The server's own display names, dealt in join order — Fernhollow Glade people, no licensed expression. */
export const PLAYER_NAMES = [
  'Pip',
  'Jo',
  'Ash',
  'Wren',
  'Bo',
  'Ida',
  'Ned',
  'Sunny',
  'Nim',
  'Tuk',
  'Sable',
  'Odo',
  'Marel',
  'Yarrow',
  'Bram',
  'Kestrel',
  'Toma',
  'Nessa',
  'Fern',
  'Alder',
  'Bracken',
  'Moss',
  'Reed',
  'Linden',
  'Rowan',
  'Juniper',
  'Sorrel',
  'Thistle',
  'Ember',
  'Birch',
];

/**
 * The name for a newcomer: the first authored name no live player holds, and once the authored list is
 * spent, that first name with the smallest free counter. `taken` is read once, at join.
 */
export function pickPlayerName(taken: ReadonlySet<string>): string {
  for (const name of PLAYER_NAMES) if (!taken.has(name)) return name;
  const base = PLAYER_NAMES[0]!;
  let counter = 2;
  while (taken.has(`${base}-${counter}`)) counter++;
  return `${base}-${counter}`;
}
