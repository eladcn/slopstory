import { PLAYER_W } from '@slopstory/shared';
import { token } from './tokens';

/** One avatar's tag, as design/world/sprite-anatomy.html §6 draws it: bare, ink-haloed, identity-coloured. */
export interface TagLook {
  fontFamily: string;
  fontSize: string;
  color: string;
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
    shadowColor: token('--border-ink'),
    strokeColor: token('--border-ink'),
    // the design's eight 1px --border-ink offsets add up to a ring: the stroke surrounds the glyph on every side, its lone 2px offset stays the shadow
    strokeThickness: 1,
    shadowOffset: 2,
    gap: Number.parseInt(token('--nametag-gap'), 10),
  };
}

/** A guest is told by a WORD, never a hue (design/account/account.html #state-guest): the tag and the
 * roster row both append this through `.nametag__kind`, which the sheet colours `--text-muted`. */
export const GUEST_WORD = ' · Guest';
export const KIND_CLASS = 'nametag__kind';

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
