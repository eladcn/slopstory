import { GUEST_KIND_WORD, KIND_CHARACTER, KIND_GUEST, PLAYER_W } from '@slopstory/shared';
import { token } from './tokens';

/** One avatar's tag, as design/world/sprite-anatomy.html §6 draws it: bare, ink-haloed, identity-coloured. */
export interface TagLook {
  fontFamily: string;
  fontSize: string;
  color: string;
  /** the kind word's ink: muted, never a hue — the word is the signal (WCAG 1.4.1) */
  kindColor: string;
  shadowColor: string;
  strokeColor: string;
  strokeThickness: number;
  shadowOffset: number;
  gap: number;
}

/** Read once the document is up: every value is a token, never a colour written down here. */
export function tagLook(local: boolean): TagLook {
  return {
    fontFamily: token('--font-hud'),
    fontSize: token('--text-xs'),
    color: token(local ? '--nameplate-local' : '--nameplate-remote'),
    kindColor: token('--text-muted'),
    shadowColor: token('--border-ink'),
    strokeColor: token('--border-ink'),
    // the design's eight 1px --border-ink offsets add up to a ring: the stroke surrounds the glyph on every side, its lone 2px offset stays the shadow
    strokeThickness: 1,
    shadowOffset: 2,
    gap: Number.parseInt(token('--nametag-gap'), 10),
  };
}

/**
 * Which cached look a body wears: the mock's no-gold rule — `--nameplate-local` belongs to a
 * *character* (design/account/README.md), so even the player's own guest tag draws the remote colour.
 */
export function tagIdentity(kind: string, local: boolean): 'local' | 'remote' {
  return kind === KIND_CHARACTER && local ? 'local' : 'remote';
}

/** The word a guest carries beside its name; a character's tag is bare, so it answers nothing. */
export function kindWord(kind: string): string | undefined {
  return kind === KIND_GUEST ? GUEST_KIND_WORD : undefined;
}

/**
 * The tag for one avatar, derived only from the state entry its sprite is drawn from: the text is that
 * entry's `name` (the server deals names, a client never sends one), seated centred `gap` over the body.
 */
export function tagSeat(
  name: string,
  worldX: number,
  worldY: number,
  gap: number,
): { text: string; x: number; y: number } {
  return { text: name, x: worldX + PLAYER_W / 2, y: worldY - gap };
}
