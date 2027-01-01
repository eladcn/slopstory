import { type Room } from '@colyseus/sdk';
import {
  ANNOUNCE_LIFETIME_MS,
  GUEST_KIND_WORD,
  KIND_GUEST,
  LOOKS,
  MAX_PLAYERS,
  VIEWPORT_H,
  expToNext,
  type Look,
  type WorldTheme,
} from '@slopstory/shared';
import { loopPoints, type AudioEngine } from './audio';

// Structure, classes and copy come from design/hud/hud.html, and the bottom-right strip from
// design/combat/combat.html; every value is a token from design/system/tokens.css.

export type ConnectionState = 'joining' | 'connected' | 'reconnecting' | 'disconnected';

export interface RosterPlayer {
  id: string;
  name: string;
  local: boolean;
  kind: string;
  look: string;
}

/** The player's own progression numbers — only ever written from a server state change. */
export interface SelfStats {
  level: number;
  exp: number;
  hp: number;
  maxHp: number;
}

/** One mob's bar over its body: the seat `tagSeat` gave it, and the hp the wire is reporting for it. */
export interface MobBar {
  id: string;
  hp: number;
  maxHp: number;
  worldX: number;
  worldY: number;
}

/** The mob the top-centre chip is answering for, with the numbers read off `MONSTER_KINDS`. */
export interface EngagedMob {
  id: string;
  name: string;
  hp: number;
  maxHp: number;
}

export type FloatKind = 'damage' | 'kill' | 'exp';

export interface Hud {
  setConnection(state: ConnectionState, handle?: string): void;
  setRoster(players: RosterPlayer[]): void;
  updateSelf(self: SelfStats): void;
  setMobBars(bars: MobBar[], cameraScrollX: number): void;
  setEngagedMob(mob: EngagedMob | undefined): void;
  spawnFloat(
    kind: FloatKind,
    text: string,
    worldX: number,
    worldY: number,
    cameraScrollX: number,
  ): void;
  /** The centred level-up banner: the numbers are the caller's, read off the wire, and it holds no control. */
  announceLevelUp(banner: { level: number; fromMaxHp: number; toMaxHp: number }): void;
  setSkin(skin: 'day' | 'high-contrast'): void;
  setOnReconnect(cb: () => void): void;
  /** The sound column's three states: nothing, the player's own silence, or the browser's (design/sound/). */
  setSound(state: 'muted' | 'blocked' | undefined): void;
  setOnMute(cb: () => void): void;
  setOnEnableSound(cb: () => void): void;
  destroy(): void;
}

const HINT_STORAGE_KEY = 'slopstory.hud.hint';
// past the sheet's 900 ms rise: a float whose animationend never came (a hidden tab, or jsdom, which never
// animates at all) is still let go by this timer, so the stage cannot fill up with old numbers
const FLOAT_LIFETIME_MS = 1500;
// whoever authors damage owns the real low-HP rule; the strip only renders the state the server
// sends, and the word changes with the hue so the fill is never the only signal (WCAG 1.4.1).
const HP_LOW_FRACTION = 0.25;

const PILL: Record<ConnectionState, { text: string; cls: string }> = {
  joining: { text: 'Joining', cls: 'pill--warn' },
  connected: { text: 'Connected', cls: 'pill--ok' },
  reconnecting: { text: 'Reconnecting', cls: 'pill--warn' },
  disconnected: { text: 'Disconnected', cls: 'pill--bad' },
};

// Screen-local anchoring copied from the mock's <style>; the system classes come from tokens.css.
const SHEET = `
  .hud-anchor { position: absolute; z-index: 5; }
  .hud-map { top: var(--space-4); left: var(--space-4); }
  .hud-right { top: var(--space-4); right: var(--space-4); display: flex; flex-direction: column; align-items: flex-end; gap: var(--space-2); }
  .hud-controls { bottom: var(--space-4); left: var(--space-4); }
  .hud-me { bottom: var(--space-4); right: var(--space-4); }
  /* The status strip: step 1's "You" panel grown into the player's own numbers, same anchor.
   * Rows are label + meter; the meter prints its own number, so a bar never means anything alone. */
  .status { display: flex; flex-direction: column; gap: var(--space-2); min-width: calc(var(--tile) * 9); }
  .status__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-4); }
  .status__level { font-size: var(--text-md); color: var(--accent-gold); letter-spacing: var(--tracking-label); }
  .status__row { display: flex; align-items: center; gap: var(--space-2); }
  .status__label { font-size: var(--text-2xs); letter-spacing: var(--tracking-label); text-transform: uppercase; color: var(--text-muted); min-width: calc(var(--space-12) + var(--space-2)); }
  .status__label--low { color: var(--meter-hp-low); }
  .status .meter { flex: 1; }
  /* The mock anchors this --space-12 from the bottom; the camera keeps the local avatar screen-centred, so a
   * bottom-anchored panel would sit on the avatar and the canvas name tag drawn over it — the one body the
   * player looks for. Cleared by body + tag + a gap, each a token. */
  .hud-callout {
    bottom: calc(var(--avatar-h) + var(--space-16) + var(--space-12));
    left: 50%;
    transform: translateX(-50%);
  }
  .hud-map__name { font-size: var(--text-md); color: var(--text-primary); letter-spacing: var(--tracking-label); }
  .hud-map__sub { font-size: var(--text-2xs); color: var(--text-muted); letter-spacing: var(--tracking-label); text-transform: uppercase; }
  .roster { display: flex; flex-direction: column; gap: var(--space-1); margin-top: var(--space-1); }
  .roster__row { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-xs); color: var(--text-primary); letter-spacing: var(--tracking-label); }
  .roster__swatch { width: var(--space-3); height: var(--space-3); border: var(--border-1) solid var(--border-ink); }
  .roster__row--you { color: var(--nameplate-local); }
  .controls-list { display: flex; flex-direction: column; gap: var(--space-1); }
  .controls-list li { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-xs); color: var(--text-secondary); letter-spacing: var(--tracking-label); text-transform: uppercase; list-style: none; }
  .controls-list ul { margin: 0; padding: 0; }
  .callout__url { display: inline-block; margin-top: var(--space-2); padding: 0 var(--space-2); background: var(--surface-sunken); border: var(--border-1) solid var(--border-ink); color: var(--text-primary); font-size: var(--text-sm); }
  /* The engaged-mob chip, copied verbatim from design/combat/combat.html's <style>: the top-centre anchor
   * and the mob's name and number. The bar over the body answers "is it hurt"; this answers "how hurt". */
  .hud-target { top: var(--space-4); left: 50%; transform: translateX(-50%); }
  .target { display: flex; flex-direction: column; gap: var(--space-1); min-width: 208px; }
  .target__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-4); }
  .target__name { font-size: var(--text-sm); color: var(--mob-accent); letter-spacing: var(--tracking-label); }
  .target__hp { font-size: var(--text-sm); color: var(--text-primary); letter-spacing: var(--tracking-label); }
  .hud-dialog { text-align: center; min-width: calc(var(--tile) * 12); }
  /* The level-up banner, whose anchoring is copied from design/combat/combat.html's <style>: centred above
   * the chip, and above it in z too — the one thing worth interrupting for while the fight goes on. */
  .hud-announce { top: calc(var(--space-8) * 3); left: 50%; transform: translateX(-50%); z-index: 6; }
  .scrim { position: absolute; inset: 0; background: var(--surface-scrim); z-index: 4; }
`;

const MARKUP = `
  <div class="hud-anchor hud-map panel">
    <div class="hud-map__name"></div>
    <div class="hud-map__sub">Map 1 of 1</div>
  </div>

  <div class="hud-anchor hud-right">
    <span class="pill pill--warn"><span class="pill__dot"></span>Joining</span>
    <div class="hud-sound"></div>
    <div class="panel" role="status" aria-live="polite" aria-label="Players in this map" aria-busy="true">
      <span class="label visually-hidden">Loading player list</span>
      <span class="skeleton label" style="display:block;width:88px" aria-hidden="true">&nbsp;</span>
      <div class="roster">
        <span class="skeleton roster__row" style="display:block;width:120px;color:transparent" aria-hidden="true">&nbsp;</span>
      </div>
    </div>
  </div>

  <div class="hud-anchor hud-controls panel">
    <span class="label">Controls</span>
    <div class="controls-list">
      <ul>
        <li><span class="kbd">←</span><span class="kbd">→</span> Run</li>
        <li><span class="kbd">Space</span> Jump</li>
        <li><span class="kbd">↓</span><span class="kbd">Space</span> Drop through</li>
        <li><span class="kbd">↑</span> Climb ladder</li>
        <li><span class="kbd">J</span> Attack</li>
        <li><span class="kbd">M</span> Mute</li>
        <li><span class="kbd">H</span> Hide this</li>
      </ul>
    </div>
  </div>

  <div class="hud-anchor hud-callout panel" role="status" hidden>
    <div class="hud-map__name" style="font-size:var(--text-sm)">You are the only one here</div>
    <div style="font-size:var(--text-sm);color:var(--text-secondary);margin-top:var(--space-1)">Open this address in a second tab to bring a friend into the same map.</div>
    <span class="callout__url"></span>
  </div>

  <div class="hud-anchor hud-me panel status" aria-busy="true">
    <span class="visually-hidden">Loading your health and experience</span>
    <div class="status__head">
      <span class="label">You</span>
      <div class="roster__row roster__row--you"><span class="roster__swatch" style="background:var(--avatar-local)"></span></div>
      <span class="status__level skeleton" style="color:transparent;width:var(--space-12)" aria-hidden="true">&nbsp;</span>
    </div>
    <div class="status__row status__row--hp">
      <span class="status__label">HP</span>
      <div class="meter"><span class="skeleton" style="position:absolute;inset:0" aria-hidden="true">&nbsp;</span></div>
    </div>
    <div class="status__row status__row--exp">
      <span class="status__label">EXP</span>
      <div class="meter"><span class="skeleton" style="position:absolute;inset:0" aria-hidden="true">&nbsp;</span></div>
    </div>
  </div>

  <div class="scrim" hidden></div>

  <div class="hud-anchor hud-callout panel hud-dialog" role="alertdialog" hidden>
    <div class="hud-map__name" style="color:var(--state-danger)">Lost connection</div>
    <div style="font-size:var(--text-sm);color:var(--text-secondary);margin:var(--space-2) 0 var(--space-4)"></div>
    <button class="button button--primary" type="button">Reconnect</button>
  </div>
`;

let dialogSeq = 0;

/** The mock's screen-local styles, injected once per document by either entry point. */
function ensureSheet(doc: Document): void {
  if (doc.getElementById('slop-hud-style')) return;
  const style = doc.createElement('style');
  style.id = 'slop-hud-style';
  style.textContent = SHEET;
  doc.head.append(style);
}

/**
 * The art never arrived, so there is no map to draw. The same scrim + `alertdialog` pair the
 * lost-connection state uses, carrying only the art copy; `BootScene` reports through here.
 */
export function reportArtFailure(root: HTMLElement): void {
  const doc = root.ownerDocument;
  ensureSheet(doc);
  root.classList.add('stage');

  const scrim = doc.createElement('div');
  scrim.className = 'scrim';

  const dialog = doc.createElement('div');
  dialog.className = 'hud-anchor hud-callout panel hud-dialog';
  const titleId = `slop-art-${++dialogSeq}-title`;
  const title = doc.createElement('div');
  title.className = 'hud-map__name';
  title.id = titleId;
  title.style.color = 'var(--state-danger)';
  title.textContent = 'Art failed to load';
  const button = doc.createElement('button');
  button.className = 'button button--primary';
  button.type = 'button';
  button.textContent = 'Reload';
  button.addEventListener('click', () => doc.defaultView?.location.reload());
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.append(title, button);

  root.append(scrim, dialog);
}

/** The room surface wireRoom needs, so this module stays free of Phaser and of the SDK at runtime. */
interface WireRoom {
  sessionId: string;
  state?: {
    players?: {
      has(id: string): boolean;
      get(id: string): { name: string; handle: string; kind: string; look: string } | undefined;
      forEach(
        cb: (
          player: {
            name: string;
            level: number;
            exp: number;
            hp: number;
            maxHp: number;
            kind: string;
            look: string;
          },
          id: string,
        ) => void,
      ): void;
    };
  };
  onStateChange: { (cb: () => void): void; remove(cb: () => void): void };
  onDrop: { (cb: (code: number) => void): void; remove(cb: (code: number) => void): void };
  onReconnect: { (cb: () => void): void; remove(cb: () => void): void };
  onLeave: { (cb: (code: number) => void): void; remove(cb: (code: number) => void): void };
}

export function createHud(root: HTMLElement, opts: { mapName: string; url: string }): Hud {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  root.classList.add('stage');

  ensureSheet(doc);

  const tpl = doc.createElement('template');
  tpl.innerHTML = MARKUP;
  const added = [...tpl.content.children];
  for (const node of added) root.append(node);

  const q = <T extends HTMLElement>(selector: string): T => {
    const el = root.querySelector<T>(selector);
    if (!el) throw new Error(`HUD markup is missing ${selector}`);
    return el;
  };

  const mapName = q<HTMLElement>('.hud-map .hud-map__name');
  mapName.textContent = opts.mapName;

  const pill = q<HTMLElement>('.pill');
  const pillDot = q<HTMLElement>('.pill .pill__dot');
  const rosterPanel = q<HTMLElement>('.hud-right .panel');
  const rosterLabel = q<HTMLElement>('.hud-right .label:not(.skeleton)');
  const roster = q<HTMLElement>('.roster');
  const hint = q<HTMLElement>('.hud-controls');
  const soundColumn = q<HTMLElement>('.hud-sound');
  const callout = q<HTMLElement>('.hud-callout[role="status"]');
  const calloutUrl = q<HTMLElement>('.callout__url');
  calloutUrl.textContent = opts.url;
  const meRow = q<HTMLElement>('.hud-me .roster__row');
  const strip = q<HTMLElement>('.hud-me');
  const stripLoading = q<HTMLElement>('.hud-me .visually-hidden');
  const stripLevel = q<HTMLElement>('.hud-me .status__level');
  const hpRow = q<HTMLElement>('.status__row--hp');
  const expRow = q<HTMLElement>('.status__row--exp');
  const scrim = q<HTMLElement>('.scrim');
  const dialog = q<HTMLElement>('[role="alertdialog"]');
  const dialogTitle = q<HTMLElement>('[role="alertdialog"] .hud-map__name');
  const dialogBody = dialog.querySelector<HTMLElement>('div:not(.hud-map__name)')!;
  const reconnect = q<HTMLButtonElement>('[role="alertdialog"] button');

  const ids = `slop-lost-${++dialogSeq}`;
  dialogTitle.id = `${ids}-title`;
  dialogBody.id = `${ids}-body`;
  dialog.setAttribute('aria-labelledby', dialogTitle.id);
  dialog.setAttribute('aria-describedby', dialogBody.id);
  dialogBody.textContent = `Your character has been left in ${opts.mapName}. Reconnect to carry on where you stopped.`;

  let connection: ConnectionState = 'joining';
  let rosterKey: string | undefined; // undefined until the first snapshot lands, so an empty roster still renders
  let selfKey: string | undefined; // same idea for the strip: no snapshot, no numbers
  let rosterCount = -1; // -1 while the roster is still a skeleton
  let calloutDismissed = false;
  let hintHidden = false;
  // the last state the sound column was drawn in: a rebuild would drop Tab focus off the Enable sound button
  let soundShown: 'muted' | 'blocked' | undefined;
  let onReconnect: (() => void) | undefined;
  let onMute: (() => void) | undefined;
  let onEnableSound: (() => void) | undefined;

  try {
    hintHidden = win?.localStorage.getItem(HINT_STORAGE_KEY) === 'hidden';
  } catch {
    hintHidden = false; // a locked-down browser still gets the HUD
  }
  hint.hidden = hintHidden;

  /**
   * One rule for both swatches: a guest wears the seat's plain avatar token, a character wears its
   * own tunic — the token's name handed to the DOM, never a number converted out of it, so the sheet
   * stays authoritative at paint time and a token edit repaints without a rebuild.
   */
  function swatchColor(player: RosterPlayer): string {
    if (player.kind === KIND_GUEST) return `var(--avatar-${player.local ? 'local' : 'remote'})`;
    return `var(--hero-look-${Math.max(1, LOOKS.indexOf(player.look as Look) + 1)}-tunic)`;
  }

  function row(player: RosterPlayer): HTMLElement {
    const el = doc.createElement('span');
    el.className = player.local ? 'roster__row roster__row--you' : 'roster__row';
    const swatch = doc.createElement('span');
    swatch.className = 'roster__swatch';
    swatch.style.background = swatchColor(player);
    el.append(swatch, doc.createTextNode(player.name));
    if (player.kind === KIND_GUEST) {
      // the sheet owns the word's muted ink through .nametag__kind; nothing is set on the node
      const word = doc.createElement('span');
      word.className = 'nametag__kind';
      word.textContent = ` ${GUEST_KIND_WORD}`;
      el.append(word);
    }
    // ` · You` stays last: readers of the local row anchor on that suffix
    if (player.local) el.append(doc.createTextNode(' · You'));
    return el;
  }

  function renderCallout(): void {
    callout.hidden = rosterCount !== 1 || calloutDismissed || connection === 'disconnected';
  }

  function setConnection(state: ConnectionState, handle = ''): void {
    connection = state;
    // only `connected` carries a name, and only the server's copy of it
    const label =
      state === 'connected' && handle ? `${handle} · ${PILL[state].text}` : PILL[state].text;
    pill.className = `pill ${PILL[state].cls}`;
    pill.replaceChildren(pillDot, doc.createTextNode(label));
    const down = state === 'disconnected';
    scrim.hidden = !down;
    dialog.hidden = !down;
    rosterPanel.hidden = down;
    renderCallout();
    if (down) reconnect.focus();
  }

  function setRoster(players: RosterPlayer[]): void {
    const key = players.map((p) => `${p.id}:${p.name}:${p.local}:${p.kind}:${p.look}`).join('|');
    if (key === rosterKey) return; // the live region speaks once per real change, never per frame
    rosterKey = key;
    rosterCount = players.length;
    rosterPanel.removeAttribute('aria-busy');
    rosterLabel.classList.remove('visually-hidden');
    rosterLabel.textContent = `Players ${players.length}/${MAX_PLAYERS}`;
    rosterPanel.querySelector('.skeleton.label')?.remove();
    roster.replaceChildren(...players.map(row));
    if (players.length > 1) calloutDismissed = false;
    renderCallout();

    const me = players.find((p) => p.local);
    if (me) {
      const swatch = doc.createElement('span');
      swatch.className = 'roster__swatch';
      swatch.style.background = swatchColor(me);
      meRow.replaceChildren(swatch, doc.createTextNode(me.name));
    }
  }

  /** The same clamped ratio a meter fill wears, as the percentage the sheet wants. */
  function percent(cur: number, max: number): string {
    return `${max > 0 ? Math.round(Math.min(1, Math.max(0, cur / max)) * 100) : 0}%`;
  }

  /** A meter draws a ratio it was given, clamped so an impossible one cannot reach the screen. */
  function renderMeter(row: HTMLElement, fillClass: string, cur: number, max: number): void {
    const meter = row.querySelector<HTMLElement>('.meter')!;
    const fill = doc.createElement('div');
    fill.className = `meter__fill ${fillClass}`;
    fill.style.width = percent(cur, max);
    const value = doc.createElement('span');
    value.className = 'meter__value';
    value.textContent = `${cur} / ${max}`;
    meter.replaceChildren(fill, value);
  }

  function updateSelf(self: SelfStats): void {
    const key = `${self.level}|${self.exp}|${self.hp}|${self.maxHp}`;
    if (key === selfKey) return; // the only writer of these four numbers is the snapshot that changed them
    selfKey = key;

    strip.removeAttribute('aria-busy');
    stripLoading.remove();
    stripLevel.className = 'status__level';
    stripLevel.removeAttribute('aria-hidden');
    stripLevel.removeAttribute('style');
    stripLevel.textContent = `Lv ${self.level}`;

    const ratio = self.maxHp > 0 ? self.hp / self.maxHp : 0;
    const low = ratio <= HP_LOW_FRACTION;
    const hpLabel = hpRow.querySelector<HTMLElement>('.status__label')!;
    hpLabel.className = low ? 'status__label status__label--low' : 'status__label';
    hpLabel.textContent = low ? 'HP · LOW' : 'HP';
    if (low) {
      strip.setAttribute('role', 'status'); // the word changes with the hue, so a screen reader hears it
      strip.setAttribute('aria-live', 'polite');
    }
    renderMeter(hpRow, low ? 'meter__fill--hp-low' : 'meter__fill--hp', self.hp, self.maxHp);
    renderMeter(expRow, 'meter__fill--xp', self.exp, expToNext(self.level));
  }

  // the three pieces of hit feedback, all world-seated: a bar per live mob, one chip, and the floats in flight
  const bars = new Map<string, HTMLElement>();
  const floats = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  let chip: HTMLElement | undefined;
  let chipKey: string | undefined; // undefined until a mob is engaged, so the live region speaks once per change
  let announce: HTMLElement | undefined; // the mock has one banner, so a second level-up re-raises this node
  let announceTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * The one world→stage conversion in this file, in the shape the deleted `setNameplates` used: x comes off
   * the camera, y comes off the floor of the stage. `.mob__bar` and `.float` carry position, transform and
   * width themselves, so nothing here sets any of those.
   */
  function place(el: HTMLElement, worldX: number, worldY: number, cameraScrollX: number): void {
    el.style.left = `${worldX - cameraScrollX}px`;
    el.style.bottom = `${VIEWPORT_H - worldY}px`;
  }

  /** One numberless meter per mob, seated where `tagSeat` said. No text, ever: the chip owns the number. */
  function setMobBars(next: MobBar[], cameraScrollX: number): void {
    const live = new Set<string>();
    for (const bar of next) {
      live.add(bar.id);
      let el = bars.get(bar.id);
      if (!el) {
        el = doc.createElement('div');
        el.className = 'meter meter--sm mob__bar';
        const fill = doc.createElement('div');
        fill.className = 'meter__fill meter__fill--hp';
        el.append(fill);
        bars.set(bar.id, el);
        root.append(el);
      }
      el.querySelector<HTMLElement>('.meter__fill')!.style.width = percent(bar.hp, bar.maxHp);
      place(el, bar.worldX, bar.worldY, cameraScrollX);
    }
    for (const [id, el] of bars) {
      if (live.has(id)) continue;
      el.remove();
      bars.delete(id);
    }
  }

  /** The top-centre chip, or nothing: a mob that is dead or forgotten leaves no zeroed number behind. */
  function setEngagedMob(mob: EngagedMob | undefined): void {
    if (!mob) {
      chip?.remove();
      chip = undefined;
      chipKey = undefined;
      return;
    }
    const key = `${mob.id}|${mob.name}|${mob.hp}|${mob.maxHp}`;
    if (chip && key === chipKey) return; // patches land ~19 Hz: a number that did not move writes no node
    chipKey = key;
    if (!chip) {
      const box = doc.createElement('div');
      box.className = 'hud-anchor hud-target panel target';
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
      const head = doc.createElement('div');
      head.className = 'target__head';
      const name = doc.createElement('span');
      name.className = 'target__name';
      const hp = doc.createElement('span');
      hp.className = 'target__hp';
      const meter = doc.createElement('div');
      meter.className = 'meter meter--sm';
      meter.setAttribute('aria-hidden', 'true');
      const fill = doc.createElement('div');
      fill.className = 'meter__fill meter__fill--hp';
      head.append(name, hp);
      meter.append(fill);
      box.append(head, meter);
      chip = box;
      root.append(box);
    }
    chip.querySelector<HTMLElement>('.target__name')!.textContent = mob.name;
    chip.querySelector<HTMLElement>('.target__hp')!.textContent = `${mob.hp} / ${mob.maxHp}`;
    chip.querySelector<HTMLElement>('.meter__fill')!.style.width = percent(mob.hp, mob.maxHp);
  }

  /** One transient word rising off a body: the kind and the text are the caller's, nothing is decided here. */
  function spawnFloat(
    kind: FloatKind,
    text: string,
    worldX: number,
    worldY: number,
    cameraScrollX: number,
  ): void {
    const el = doc.createElement('span');
    el.className = `float float--${kind}`;
    el.setAttribute('aria-hidden', 'true');
    el.textContent = text;
    place(el, worldX, worldY, cameraScrollX);
    const drop = (): void => {
      const timer = floats.get(el);
      if (timer !== undefined) clearTimeout(timer);
      floats.delete(el);
      el.remove();
    };
    el.addEventListener('animationend', drop);
    floats.set(el, setTimeout(drop, FLOAT_LIFETIME_MS));
    root.append(el);
  }

  /**
   * The level-up banner of design/combat/combat.html's #state-level-up, built from the numbers the wire
   * sent: it dismisses on `ANNOUNCE_LIFETIME_MS` because `.announce` carries no CSS animation to hang an
   * animationend on, and it is never focused and holds no control — the player is mid-fight.
   */
  function announceLevelUp(banner: { level: number; fromMaxHp: number; toMaxHp: number }): void {
    if (!announce) {
      const box = doc.createElement('div');
      box.className = 'hud-anchor hud-announce panel announce';
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
      const title = doc.createElement('div');
      title.className = 'announce__title';
      const body = doc.createElement('div');
      body.className = 'announce__body';
      announce = box;
      box.append(title, body);
      root.append(box);
    }
    announce.querySelector<HTMLElement>('.announce__title')!.textContent = `Level ${banner.level}`;
    announce.querySelector<HTMLElement>('.announce__body')!.textContent =
      `Max HP ${banner.fromMaxHp} → ${banner.toMaxHp} · HP refilled`;
    if (announceTimer !== undefined) clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
      announceTimer = undefined;
      announce?.remove();
      announce = undefined;
    }, ANNOUNCE_LIFETIME_MS);
  }

  function setSkin(skin: 'day' | 'high-contrast'): void {
    root.dataset.skin = skin;
  }

  /**
   * The one element of design/sound/: absence is the playing state, the player's own silence is a word in
   * neutral ink, and the browser's silence is a real button. The words tell the two apart, never the hue.
   */
  function setSound(state: 'muted' | 'blocked' | undefined): void {
    if (state === soundShown) return;
    soundShown = state;
    if (state === undefined) {
      soundColumn.replaceChildren();
      return;
    }
    if (state === 'muted') {
      const word = doc.createElement('span');
      word.className = 'pill pill--neutral';
      // the player cannot hear whether M did anything, so this word is the only confirmation they get
      word.setAttribute('role', 'status');
      // pressed with no pointer on screen: the word has to be spoken on the key itself, not on the next focus
      word.setAttribute('aria-live', 'polite');
      word.textContent = 'Sound off';
      soundColumn.replaceChildren(word);
      return;
    }
    const button = doc.createElement('button');
    button.className = 'pill pill--button pill--warn';
    button.type = 'button';
    const dot = doc.createElement('span');
    dot.className = 'pill__dot';
    button.append(dot, doc.createTextNode('Enable sound'));
    button.addEventListener('click', () => onEnableSound?.());
    soundColumn.replaceChildren(button);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.code === 'KeyM') {
      // the field answers for its own letters, and the check is by realm-safe tag, never instanceof
      const field = event.target as HTMLElement | null;
      const tag = field?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || field?.isContentEditable) return;
      onMute?.();
      return;
    }
    if (event.code === 'KeyH') {
      hintHidden = !hintHidden;
      hint.hidden = hintHidden;
      try {
        win?.localStorage.setItem(HINT_STORAGE_KEY, hintHidden ? 'hidden' : 'shown');
      } catch {
        // storage is a nicety here, never a dependency of playing
      }
      return;
    }
    if (event.code === 'Escape') {
      if (dialog.hidden && !callout.hidden) {
        calloutDismissed = true;
        renderCallout();
      }
      return;
    }
    if (event.code === 'Tab' && !dialog.hidden) {
      event.preventDefault(); // trapped: the dialog is the only thing left to reach
      reconnect.focus();
    }
  }

  function onContrast(event: MediaQueryListEvent): void {
    setSkin(event.matches ? 'high-contrast' : 'day');
  }

  const contrast = win?.matchMedia?.('(prefers-contrast: more)');
  if (contrast) {
    if (contrast.matches) setSkin('high-contrast');
    contrast.addEventListener?.('change', onContrast);
  }
  doc.addEventListener('keydown', onKeydown);
  reconnect.addEventListener('click', () => onReconnect?.());

  return {
    setConnection,
    setRoster,
    updateSelf,
    setMobBars,
    setEngagedMob,
    spawnFloat,
    announceLevelUp,
    setSkin,
    setSound,
    setOnReconnect(cb: () => void): void {
      onReconnect = cb;
    },
    setOnMute(cb: () => void): void {
      onMute = cb;
    },
    setOnEnableSound(cb: () => void): void {
      onEnableSound = cb;
    },
    destroy(): void {
      doc.removeEventListener('keydown', onKeydown);
      contrast?.removeEventListener?.('change', onContrast);
      for (const el of bars.values()) el.remove();
      bars.clear();
      for (const [el, timer] of floats) {
        clearTimeout(timer);
        el.remove();
      }
      floats.clear();
      chip?.remove();
      chip = undefined;
      chipKey = undefined;
      if (announceTimer !== undefined) clearTimeout(announceTimer);
      announceTimer = undefined;
      announce?.remove();
      announce = undefined;
      for (const el of added) el.remove();
    },
  };
}

/** What the sound column says about an engine: the player's word beats the browser's button. */
export function syncSound(hud: Hud, sound: { muted(): boolean; blocked(): boolean }): void {
  hud.setSound(sound.muted() ? 'muted' : sound.blocked() ? 'blocked' : undefined);
}

/** One gesture's answer for the sound: wake the context, ask for the bed, and let the column speak for the result. */
export function wireSound(
  hud: Hud,
  readEngine: () => AudioEngine | undefined,
  theme: WorldTheme,
): () => void {
  const wake = (): void => {
    const eng = readEngine();
    if (!eng) return;
    eng.resume();
    eng.playTheme(theme.key, loopPoints(theme.durationSec, theme.loopFadeMs));
    syncSound(hud, eng);
  };
  hud.setOnEnableSound(wake); // the blocked button's own arm: its click is the criterion, not the pointerdown that precedes it
  return wake;
}

/** Maps the room's lifecycle onto the HUD. Returns a function that drops every listener it added. */
export function wireRoom(hud: Hud, room: WireRoom | Room): () => void {
  const target = room as WireRoom;
  let joining = true;
  let connected = false;
  let handle = '';
  // undefined = the pill is not showing the connected label, so the next one is written whatever it says
  let pillHandle: string | undefined;

  const onStateChange = (): void => {
    const players = target.state?.players;
    if (!players) return; // state is undefined for a moment after join
    const roster: RosterPlayer[] = [];
    let self: SelfStats | undefined;
    players.forEach((player, id) => {
      roster.push({
        id,
        name: player.name,
        local: id === target.sessionId,
        kind: player.kind,
        look: player.look,
      });
      if (id !== target.sessionId) return;
      self = { level: player.level, exp: player.exp, hp: player.hp, maxHp: player.maxHp };
    });
    hud.setRoster(roster);
    // self's handle arrives with the first patch, so the pill is re-read on every state change
    handle = players.get(target.sessionId)?.handle ?? '';
    if (self !== undefined) hud.updateSelf(self); // the strip's only source is this snapshot
    if (joining && players.has(target.sessionId)) {
      joining = false;
      connected = true;
    }
    // patches land ~19 Hz: the pill is rewritten only when the name on it actually changed
    if (connected && handle !== pillHandle) {
      pillHandle = handle;
      hud.setConnection('connected', handle);
    }
  };
  const onDrop = (): void => {
    connected = false;
    pillHandle = undefined;
    hud.setConnection('reconnecting');
  };
  const onReconnect = (): void => {
    connected = true;
    pillHandle = handle;
    hud.setConnection('connected', handle);
  };
  const onLeave = (): void => {
    connected = false;
    pillHandle = undefined;
    hud.setConnection('disconnected');
  };

  target.onStateChange(onStateChange);
  target.onDrop(onDrop);
  target.onReconnect(onReconnect);
  target.onLeave(onLeave);
  onStateChange(); // the snapshot may already be here — a state message only comes when something changes

  return () => {
    target.onStateChange.remove(onStateChange);
    target.onDrop.remove(onDrop);
    target.onReconnect.remove(onReconnect);
    target.onLeave.remove(onLeave);
  };
}
