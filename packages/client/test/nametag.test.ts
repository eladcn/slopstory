import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { GUEST_KIND_WORD, KIND_CHARACTER, KIND_GUEST } from '@slopstory/shared';
import { describe, expect, it } from 'vitest';
import { kindWord, tagIdentity, tagLook } from '../src/nametag';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tokensCss = readFileSync(path.join(repoRoot, 'design/system/tokens.css'), 'utf8');

// token() reads the document root through the platform globals, so this file hands it the very
// value the sheet authors (hud.test.ts reads the same file as data); nothing here writes a colour down.
const dom = new JSDOM('<div></div>');
const globals = globalThis as Record<string, unknown>;
globals.document = dom.window.document;
globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);

describe('tagIdentity', () => {
  it('keeps the gold off a guest: only a character on your own seat wears the local colour', () => {
    expect(tagIdentity(KIND_CHARACTER, true)).toBe('local');
    expect(tagIdentity(KIND_GUEST, true)).toBe('remote'); // the mock's guest tag draws nametag--remote
    expect(tagIdentity(KIND_CHARACTER, false)).toBe('remote');
    expect(tagIdentity(KIND_GUEST, false)).toBe('remote');
    expect(tagIdentity('anything-else', true)).toBe('remote');
  });
});

describe('kindWord', () => {
  it('says the word for a guest and nothing at all for a character', () => {
    expect(kindWord(KIND_GUEST)).toBe(GUEST_KIND_WORD);
    expect(kindWord(KIND_CHARACTER)).toBeUndefined();
    expect(kindWord('')).toBeUndefined();
  });
});

describe('tagLook', () => {
  it('reads the kind word in muted ink, the value the sheet authors for --text-muted', () => {
    const authored = /--text-muted:\s*([^;]+);/.exec(tokensCss)?.[1]?.trim();
    expect(authored).toBeTruthy();
    dom.window.document.documentElement.style.setProperty('--text-muted', authored!);
    expect(tagLook(true).kindColor).toBe(authored);
    expect(tagLook(false).kindColor).toBe(authored);
  });
});
