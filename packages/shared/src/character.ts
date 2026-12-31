/** The copy lives only here: the client renders these strings verbatim. */
export const CHARACTER_NAME_INVALID = 'Use 2-12 letters, numbers, apostrophe or dash';
export const LOOK_INVALID = 'Choose one of the four looks';
export const NAME_TAKEN = 'That name is taken';

export const LOOKS = ['Hollow', 'Vesper', 'Ember', 'Ash'] as const;
export type Look = (typeof LOOKS)[number];

export const KIND_CHARACTER = 'character';
export const KIND_GUEST = 'guest';
/** The word, not a hue (WCAG 1.4.1). Rendered verbatim; `--text-muted` is its only styling. */
export const GUEST_KIND_WORD = '· Guest';

// ASCII only on purpose: the name column is COLLATE NOCASE and NOCASE folds ASCII only, so a
// non-ASCII letter could produce two rows that look like one name.
const CHARACTER_NAME_SHAPE = /^[A-Za-z0-9'-]{2,12}$/;

/** Trim, and collapse every run of inner whitespace to a single space. */
export function normalizeCharacterName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/** Validated after normalising, so `Pip ` and `Pip` are one name. */
export function validateCharacterName(name: string): string | null {
  return CHARACTER_NAME_SHAPE.test(normalizeCharacterName(name)) ? null : CHARACTER_NAME_INVALID;
}

export function isLook(value: unknown): value is Look {
  return (LOOKS as readonly unknown[]).includes(value);
}
