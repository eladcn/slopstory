import { describe, expect, it } from 'vitest';
import {
  CHARACTER_NAME_INVALID,
  LOOKS,
  LOOK_INVALID,
  NAME_TAKEN,
  isLook,
  normalizeCharacterName,
  validateCharacterName,
} from '../src/index';

describe('character name', () => {
  it('trims and collapses inner runs of whitespace to one space', () => {
    expect(normalizeCharacterName('  Pip   the   Bold ')).toBe('Pip the Bold');
    expect(normalizeCharacterName('\t Pip\n')).toBe('Pip');
    expect(normalizeCharacterName('Pip')).toBe('Pip');
  });

  it('accepts 2 to 12 ASCII letters, numbers, apostrophe and dash', () => {
    expect(validateCharacterName('Pi')).toBeNull();
    expect(validateCharacterName('a'.repeat(2))).toBeNull();
    expect(validateCharacterName('a'.repeat(12))).toBeNull();
    expect(validateCharacterName("O'Brien")).toBeNull();
    expect(validateCharacterName('Well-Said')).toBeNull();
  });

  it('refuses 1 char, 13 chars, punctuation and a surviving inner space', () => {
    expect(validateCharacterName('p')).toBe(CHARACTER_NAME_INVALID);
    expect(validateCharacterName('a'.repeat(13))).toBe(CHARACTER_NAME_INVALID);
    expect(validateCharacterName('Pip!')).toBe(CHARACTER_NAME_INVALID);
    expect(validateCharacterName('Pip x')).toBe(CHARACTER_NAME_INVALID);
    expect(validateCharacterName('')).toBe(CHARACTER_NAME_INVALID);
    expect(validateCharacterName('   ')).toBe(CHARACTER_NAME_INVALID);
  });
});

describe('look', () => {
  it('accepts each of the four looks and nothing else', () => {
    for (const look of LOOKS) expect(isLook(look)).toBe(true);
    expect(isLook('hollow')).toBe(false);
    expect(isLook('Gold')).toBe(false);
    expect(isLook('')).toBe(false);
    expect(isLook(undefined)).toBe(false);
  });
});

describe('copy', () => {
  it('keeps the three strings verbatim', () => {
    expect(CHARACTER_NAME_INVALID).toBe('Use 2-12 letters, numbers, apostrophe or dash');
    expect(LOOK_INVALID).toBe('Choose one of the four looks');
    expect(NAME_TAKEN).toBe('That name is taken');
  });
});
