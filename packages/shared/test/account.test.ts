import { describe, expect, it } from 'vitest';
import {
  HANDLE_INVALID,
  PASSWORD_WEAK,
  normalizeHandle,
  validateHandle,
  validatePassword,
} from '../src/index';

describe('handle', () => {
  it('treats `Pip ` and `pip` as one handle', () => {
    expect(normalizeHandle('Pip ')).toBe('pip');
    expect(normalizeHandle('  PiP')).toBe('pip');
    expect(validateHandle('Pip ')).toBeNull();
    expect(validateHandle('pip')).toBeNull();
  });

  it('refuses a handle that is too short, too long, or shaped wrong', () => {
    expect(validateHandle('pi')).toBe(HANDLE_INVALID);
    expect(validateHandle('p'.repeat(17))).toBe(HANDLE_INVALID);
    expect(validateHandle('pi-x')).toBe(HANDLE_INVALID);
    expect(validateHandle('pi x')).toBe(HANDLE_INVALID);
    expect(validateHandle('   ')).toBe(HANDLE_INVALID);
  });

  it('keeps the refusal copy verbatim', () => {
    expect(HANDLE_INVALID).toBe('Use 3-16 letters, numbers or _');
    expect(PASSWORD_WEAK).toBe('Use at least 8 characters');
  });
});

describe('password', () => {
  it('refuses 7 characters and accepts 8 — nothing else', () => {
    expect(validatePassword('a'.repeat(7))).toBe(PASSWORD_WEAK);
    expect(validatePassword('a'.repeat(8))).toBeNull();
    expect(validatePassword('aaaaaaaa')).toBeNull();
  });
});
