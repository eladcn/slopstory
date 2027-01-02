import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import {
  CHARACTER_NAME_INVALID,
  LOOKS,
  MAIN_WORLD,
  NAME_TAKEN,
  type Look,
} from '@slopstory/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { enterAccount, mountCharacterCreation, type CharacterCreation } from '../src/character';

// jsdom only: the Create screen is imported with no Phaser in sight, exactly like gate.test.ts reads
// the gate. The stubbed fetch is the whole server — every error slot must hold a word it answered.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tokensCss = readFileSync(path.join(repoRoot, 'design/system/tokens.css'), 'utf8');
const ORIGIN = 'http://localhost:2567';
const NAME_HINT = '2-12 letters, numbers, apostrophe, dash';
const UNREACHABLE = 'The server did not answer. Try again, or play as guest.';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const text = (el: Element | null | undefined): string => el?.textContent ?? '';

async function until(what: string, probe: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await wait(10);
  }
}

interface Recorded {
  url: string;
  init?: RequestInit;
}

interface Mounted {
  dom: JSDOM;
  doc: Document;
  root: HTMLElement;
  creation: CharacterCreation;
  created: { name: string; look: Look }[];
  backs: number[];
  calls: Recorded[];
}

const realFetch = globalThis.fetch;

function response(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mount(
  respond: (url: string, init?: RequestInit) => Promise<Response> | Response,
): Mounted {
  const dom = new JSDOM('<div id="app"></div>', { url: ORIGIN });
  const doc = dom.window.document;
  const root = doc.getElementById('app')!;
  const created: { name: string; look: Look }[] = [];
  const backs: number[] = [];
  const calls: Recorded[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof fetch;
  const creation = mountCharacterCreation(root, {
    mapName: MAIN_WORLD.name,
    onCreate: (character) => created.push(character),
    onBack: () => backs.push(1),
  });
  return { dom, doc, root, creation, created, backs, calls };
}

const dialog = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('[role="dialog"]')!;
const nameInput = (m: Mounted): HTMLInputElement =>
  m.root.querySelector<HTMLInputElement>('input[name="name"]')!;
const hint = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('.field .field__hint')!;
const errorEl = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('.field__error')!;
const foot = (m: Mounted): HTMLElement =>
  m.root.querySelector<HTMLElement>('.dialog__foot .field__hint')!;
const cta = (m: Mounted): HTMLButtonElement =>
  m.root.querySelector<HTMLButtonElement>('.foot-links .button--primary')!;
const back = (m: Mounted): HTMLButtonElement =>
  m.root.querySelector<HTMLButtonElement>('.foot-links .link')!;
const well = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('.cc-well')!;
const tag = (m: Mounted): HTMLElement => well(m).querySelector<HTMLElement>('.nametag')!;
const previewSprite = (m: Mounted): HTMLElement => well(m).querySelector<HTMLElement>('.sprite')!;
const radios = (m: Mounted): HTMLInputElement[] => [
  ...m.root.querySelectorAll<HTMLInputElement>('.look input[type="radio"]'),
];
const cards = (m: Mounted): HTMLElement[] => [...m.root.querySelectorAll<HTMLElement>('.look')];

/** Types through the input event a real keystroke raises — the only way the screen can hear a name. */
function type(m: Mounted, value: string): void {
  nameInput(m).value = value;
  nameInput(m).dispatchEvent(new m.dom.window.Event('input', { bubbles: true }));
}

/** The group is native: jsdom cannot move a selection on its own, so the test sets it and clicks. */
function pick(m: Mounted, index: number): void {
  const radio = radios(m)[index]!;
  radio.checked = true;
  radio.click();
}

function key(m: Mounted, target: Element, keyName: string): void {
  target.dispatchEvent(
    new m.dom.window.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }),
  );
}

const posts = (m: Mounted): Recorded[] => m.calls.filter((c) => c.url === '/character');

interface Doors {
  worlds: number[];
  creates: number[];
  landed: number[];
  account(): void;
  guest(): void;
}

/** The two gate doors wired exactly as main.ts wires them, over the same stubbed fetch: one `entered`
 * flag behind the early return, behind what each door sets, and behind the `started()` the probe asks.
 */
function wireDoors(
  respond: (url: string, init?: RequestInit) => Promise<Response> | Response,
): Doors {
  const worlds: number[] = [];
  const creates: number[] = [];
  const landed: number[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const response = await respond(url, init);
    if (url === '/character') landed.push(1); // the probe has answered; its continuation is next
    return response;
  }) as typeof fetch;
  let entered = false;
  const enterWorld = (): void => {
    entered = true;
    worlds.push(1);
  };
  const createCharacter = (): void => {
    entered = true;
    creates.push(1);
  };
  const enter = (mode: 'account' | 'guest'): void => {
    if (entered) return;
    if (mode === 'guest') enterWorld();
    else enterAccount({ enterWorld, createCharacter, started: () => entered });
  };
  return { worlds, creates, landed, account: () => enter('account'), guest: () => enter('guest') };
}

/** A `GET /character` that keeps the gate mounted and clickable while the player waits on it. */
function slowCharacter(status: number, ms: number) {
  return async (): Promise<Response> => {
    await wait(ms);
    return response({}, status);
  };
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('character creation', () => {
  it('draws the mock word for word, in the state the player arrives in', () => {
    const m = mount(() => response({}, 500));

    expect(text(m.root.querySelector('.dialog__title'))).toBe('Name your character');
    expect(text(m.root.querySelector('.dialog__sub'))).toBe(
      'Every player will read this over your head · one character per account',
    );
    expect(text(m.root.querySelector('.field__label'))).toBe('Character name');
    expect(text(hint(m))).toBe(NAME_HINT); // nothing typed: no counter (state-create-empty)
    expect([...m.root.querySelectorAll('.look__name')].map(text)).toEqual([...LOOKS]);
    expect([...m.root.querySelectorAll('.look__state')].map(text)).toEqual([
      'Chosen',
      'Chosen',
      'Chosen',
      'Chosen',
    ]);
    expect(text(m.root.querySelector('.cc-caption'))).toBe('As other players see you');
    expect(text(foot(m))).toBe('Type a name to continue');
    expect(text(cta(m))).toBe('Enter Fernhollow Glade');
    expect(text(back(m))).toBe('Not me — go back');
    expect(cta(m).disabled).toBe(true); // empty field: the CTA is genuinely unreachable
    expect(nameInput(m).getAttribute('aria-describedby')).toBe(hint(m).id);
    expect(errorEl(m).hidden).toBe(true);
    expect(text(errorEl(m))).toBe('');
    m.creation.unmount();
  });

  it('counts characters as they are typed, and the tag over the preview head types with them', () => {
    const m = mount(() => response({}, 500));

    type(m, 'Pip');
    expect(text(hint(m))).toBe(`${NAME_HINT} · 9 characters left`);
    expect(text(tag(m))).toBe('Pip'); // the nametag follows every keystroke, not just the first
    expect(text(foot(m))).toBe('Your name cannot be changed later');
    expect(cta(m).disabled).toBe(false);

    type(m, 'Pippin');
    expect(text(hint(m))).toBe(`${NAME_HINT} · 6 characters left`);
    expect(text(tag(m))).toBe('Pippin');

    type(m, '');
    expect(text(hint(m))).toBe(NAME_HINT); // no counter without a name
    expect(text(tag(m))).toBe(''); // an unlabelled body: there is no name to print yet
    expect(text(foot(m))).toBe('Type a name to continue');
    expect(cta(m).disabled).toBe(true);
    m.creation.unmount();
  });

  it('previews the real body on its shadow, the tag at --nametag-gap, the tunic following the card', () => {
    const m = mount(() => response({}, 500));

    expect(well(m).querySelector('.shadow')).not.toBeNull();
    const body = previewSprite(m);
    expect(body.classList.contains('sprite')).toBe(true);
    expect(body.classList.contains('sprite-hero--idle_0')).toBe(true);
    expect(tag(m).classList.contains('nametag')).toBe(true);
    expect(tag(m).classList.contains('nametag--local')).toBe(true);
    expect(tag(m).style.bottom).toContain('var(--nametag-gap)');

    expect(body.className).toBe('sprite sprite-hero--idle_0'); // Hollow carries no swap class
    pick(m, 2);
    expect(previewSprite(m).className).toBe('sprite sprite-hero--idle_0 sprite--look-3');
    expect(cards(m)[2]!.classList.contains('look--checked')).toBe(true);
    expect(cards(m)[0]!.classList.contains('look--checked')).toBe(false);
    expect(radios(m)[2]!.checked).toBe(true);
    expect(radios(m).filter((r) => r.checked)).toHaveLength(1);
    pick(m, 3);
    expect(previewSprite(m).className).toBe('sprite sprite-hero--idle_0 sprite--look-4');

    // source text, not behaviour: this pins that the sheet owns the focus ring so the screen adds
    // none. Arrow-key movement inside the group is native and jsdom does not implement it.
    expect(tokensCss).toMatch(/\.look:has\(input:focus-visible\)/);

    // the wash belongs to the body's feet line: any drift between the two reddens this case
    const shadow = well(m).querySelector<HTMLElement>('.shadow')!;
    expect(shadow.style.bottom).toBe('var(--space-4)');
    expect(shadow.style.bottom).toBe(previewSprite(m).style.bottom);

    // the class owns the wash, so its size and ink are read off the sheet, never typed here
    const shadowRule = /\.shadow\s*\{[^}]*\}/.exec(tokensCss)?.[0];
    if (shadowRule === undefined) throw new Error('tokens.css has no .shadow rule');
    expect(shadowRule).toMatch(/width:\s*var\(--shadow-w\)/);
    expect(shadowRule).toMatch(/background:\s*var\(--shadow-color\)/);
    expect(shadowRule.includes('box-shadow')).toBe(false);

    // and no seat under the client compensates for a border the sheet already absorbed
    const seatsUnder = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? seatsUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
      );
    for (const file of seatsUnder(path.join(repoRoot, 'packages/client/src'))) {
      for (const seat of readFileSync(file, 'utf8').matchAll(/bottom:[^;"'`]*/g)) {
        expect(seat[0].includes('var(--border-1)'), `${file} floats its shadow`).toBe(false);
      }
    }

    m.creation.unmount();
  });

  // an arrow key moves a native radio group by firing `change` and never `click`, so this case
  // dispatches only the event the keyboard fires and the pointer's arm cannot be what satisfies it
  it("moves the Chosen mark and the preview with the arrow key's own change event", () => {
    const m = mount(() => response({}, 500));
    const second = radios(m)[1]!;
    const before = m.root.querySelector<HTMLElement>('.look--checked')!;

    second.checked = true; // what the arrow does natively: checkedness moves before the event fires
    second.dispatchEvent(new m.dom.window.Event('change', { bubbles: true }));

    expect(m.root.querySelector<HTMLElement>('.look--checked')).not.toBe(before);
    expect(m.root.querySelector<HTMLElement>('.look--checked')).toBe(second.closest('.look'));
    expect(previewSprite(m).className).toBe('sprite sprite-hero--idle_0 sprite--look-2');
    expect(radios(m).filter((r) => r.checked)).toEqual([second]);
    m.creation.unmount();
  });

  it('is one native radio group with a name, four labelled cards and one checked', () => {
    const m = mount(() => response({}, 500));

    const group = m.root.querySelector<HTMLElement>('[role="radiogroup"]')!;
    expect(group.getAttribute('aria-label')).toBe('Starting look');
    expect(group.classList.contains('looks')).toBe(true);
    const names = new Set(radios(m).map((r) => r.name));
    expect(names.size).toBe(1);
    expect(group.querySelectorAll('input')).toHaveLength(4);
    expect(radios(m).filter((r) => r.checked)).toHaveLength(1);
    for (const radio of radios(m)) expect(radio.closest('label')).not.toBeNull();
    expect(m.root.querySelector(`label[for="${nameInput(m).id}"]`)).not.toBeNull();
    expect(nameInput(m).maxLength).toBe(12);
    m.creation.unmount();
  });

  it('keeps the tab order the DOM already has: name, four looks, back, CTA', () => {
    const m = mount(() => response({}, 500));
    const stops = [...m.root.querySelectorAll<HTMLElement>('input, button')];
    const wanted = [nameInput(m), ...radios(m), back(m), cta(m)];
    expect(stops).toHaveLength(wanted.length);
    stops.forEach((el, at) => expect(el).toBe(wanted[at]));
    m.creation.unmount();
  });

  it('posts one character whose look is the LOOKS name, and says Reserving while it flies', async () => {
    let release: ((r: Response) => void) | undefined;
    const m = mount(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );

    type(m, 'Pip');
    pick(m, 1);
    cta(m).click();
    await until('the dialog to go busy', () => dialog(m).getAttribute('aria-busy') === 'true');

    expect(m.calls).toHaveLength(1);
    expect(posts(m)[0]?.init?.method).toBe('POST');
    expect(posts(m)[0]?.init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(JSON.parse(String(posts(m)[0]?.init?.body))).toEqual({ name: 'Pip', look: 'Vesper' });

    expect(cta(m).getAttribute('aria-disabled')).toBe('true');
    expect(text(cta(m))).toBe('Enter Fernhollow Glade'); // the label holds still; the line speaks
    expect(text(foot(m))).toBe('Reserving Pip…');
    expect(foot(m).getAttribute('role')).toBe('status');
    expect(nameInput(m).disabled).toBe(true);
    expect(back(m).disabled).toBe(true);
    for (const radio of radios(m)) expect(radio.disabled).toBe(true);

    cta(m).click();
    cta(m).click();
    key(m, nameInput(m), 'Enter');
    expect(posts(m)).toHaveLength(1); // an aria-disabled CTA and a second Enter post nothing

    release?.(response({ name: 'Pip', look: 'Vesper' }, 201));
    await until('the character to be created', () => m.created.length === 1);
    expect(m.created).toEqual([{ name: 'Pip', look: 'Vesper' }]);
    m.creation.unmount();
  });

  it('creates with the stored name the server echoed, and only then is the world invited', async () => {
    const m = mount(() => response({ name: 'Pip', look: 'Ash' }, 201));

    type(m, ' Pip '); // the stored name is the server's normalisation, not the keyboard's
    pick(m, 3);
    cta(m).click();
    await until('the character to be created', () => m.created.length === 1);

    expect(m.created).toEqual([{ name: 'Pip', look: 'Ash' }]); // echoed, exactly once
    expect(m.created).toHaveLength(1);
    m.creation.unmount();
  });

  it("refuses a taken name with the server's own words and keeps the name and the look", async () => {
    const m = mount(() => response({ error: NAME_TAKEN }, 409));

    type(m, 'Pip');
    pick(m, 1);
    cta(m).click();
    await until('the refusal', () => text(errorEl(m)) === NAME_TAKEN);

    expect(text(errorEl(m))).toBe(NAME_TAKEN); // verbatim: the client never re-phrases a refusal
    expect(errorEl(m).getAttribute('role')).toBe('alert');
    expect(errorEl(m).hasAttribute('hidden')).toBe(false);
    expect(errorEl(m).style.display).not.toBe('none'); // the words are actually visible
    expect(nameInput(m).getAttribute('aria-invalid')).toBe('true');
    expect(nameInput(m).getAttribute('aria-describedby')).toBe(errorEl(m).id);
    expect(m.doc.activeElement).toBe(nameInput(m)); // focus is returned to the field at fault
    expect(nameInput(m).value).toBe('Pip'); // the typed name is kept
    expect(radios(m)[1]!.checked).toBe(true); // the chosen look is kept
    expect(cards(m)[1]!.classList.contains('look--checked')).toBe(true);
    expect(previewSprite(m).className).toBe('sprite sprite-hero--idle_0 sprite--look-2');
    expect(dialog(m)).not.toBeNull(); // the dialog stays open
    expect(text(foot(m))).toBe('Pick another name — the look is kept');
    expect(m.created).toEqual([]); // nothing was created, nothing starts

    // the taken state, before the next keystroke: the hint is the slot that is hidden and the
    // description aims at the error, so this pins the transition rather than one moment
    expect(hint(m).hidden).toBe(true);
    expect(nameInput(m).getAttribute('aria-describedby')).toBe(errorEl(m).id);

    type(m, 'Pipp'); // one more keystroke: the input handler routes the recovery through clearRefusal()

    expect(hint(m).hidden).toBe(false);
    expect(hint(m).style.display).toBe(''); // hiding is the pair, so the recovery must clear both
    expect(text(hint(m))).toMatch(/characters left$/); // the live counter is readable again
    expect(nameInput(m).getAttribute('aria-describedby')).toBe(hint(m).id);
    m.creation.unmount();
  });

  it('prints a validation refusal exactly as the shared validator wrote it', async () => {
    const m = mount(() => response({ error: CHARACTER_NAME_INVALID }, 400));

    type(m, 'Pip');
    cta(m).click();
    await until('the refusal', () => text(errorEl(m)) === CHARACTER_NAME_INVALID);

    expect(text(errorEl(m))).toBe(CHARACTER_NAME_INVALID);
    expect(nameInput(m).getAttribute('aria-invalid')).toBe('true');
    expect(m.created).toEqual([]);
    m.creation.unmount();
  });

  it("says a dead server in the gate's own words and hands the form back", async () => {
    let attempts = 0;
    let release: ((r: Response) => void) | undefined;
    const m = mount(() => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new TypeError('Failed to fetch'));
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });

    type(m, 'Pip');
    cta(m).click();
    await until('the dead-server line', () => text(foot(m)) === UNREACHABLE);

    expect(foot(m).getAttribute('role')).toBe('alert');
    expect(dialog(m).hasAttribute('aria-busy')).toBe(false);
    expect(nameInput(m).disabled).toBe(false); // the form works again — the state was not a wall
    expect(cta(m).hasAttribute('aria-disabled')).toBe(false);
    expect(m.created).toEqual([]); // nothing started on a server that never answered

    cta(m).click(); // and it still goes when the server comes back
    await until('the retry to be in flight', () => posts(m).length === 2);
    release?.(response({ name: 'Pip', look: 'Hollow' }, 201));
    await until('the character to be created', () => m.created.length === 1);
    expect(m.created).toEqual([{ name: 'Pip', look: 'Hollow' }]);
    m.creation.unmount();
  });

  it('submits on Enter only when the shared rule is met, and a disabled CTA does nothing', async () => {
    const m = mount(() => response({ name: 'Ab', look: 'Hollow' }, 201));

    type(m, 'a b'); // the shared validator's shape says no, so the screen says nothing
    key(m, nameInput(m), 'Enter');
    expect(posts(m)).toHaveLength(0);
    expect(cta(m).disabled).toBe(true);
    cta(m).click(); // a disabled CTA does not even fire a click
    expect(posts(m)).toHaveLength(0);

    type(m, 'Ab');
    expect(cta(m).disabled).toBe(false);
    key(m, nameInput(m), 'Enter');
    await until('the one post', () => posts(m).length === 1);
    await until('the character to be created', () => m.created.length === 1);
    expect(JSON.parse(String(posts(m)[0]?.init?.body))).toEqual({ name: 'Ab', look: 'Hollow' });
    expect(m.created).toEqual([{ name: 'Ab', look: 'Hollow' }]);

    // Enter on a chosen card submits too — that is where the keyboard player stands
    const m2 = mount(() => response({ name: 'Ab', look: 'Ember' }, 201));
    type(m2, 'Ab');
    pick(m2, 2);
    key(m2, radios(m2)[2]!, 'Enter');
    await until('the one post', () => posts(m2).length === 1);
    expect(JSON.parse(String(posts(m2)[0]?.init?.body))).toEqual({ name: 'Ab', look: 'Ember' });
    m.creation.unmount();
    m2.creation.unmount();
  });

  it('posts a valid look even when a hand-edited card carries a value outside LOOKS', async () => {
    const m = mount(() => response({ name: 'Pip', look: 'Vesper' }, 201));

    type(m, 'Pip');
    pick(m, 1);
    radios(m)[1]!.value = 'not-a-look'; // the design's hand-edited row: the DOM can hold anything
    cta(m).click();
    await until('the one post', () => posts(m).length === 1);

    const posted = JSON.parse(String(posts(m)[0]?.init?.body)) as { name: string; look: string };
    expect(LOOKS).toContain(posted.look); // never a string the DOM invented
    expect(posted.look).toBe('Vesper'); // the look the player actually chose
    m.creation.unmount();
  });

  it('goes back without posting anything and without starting anything', () => {
    const m = mount(() => response({}, 500));
    type(m, 'Pip');

    back(m).click();

    expect(m.backs).toHaveLength(1);
    expect(m.calls).toEqual([]);
    expect(m.created).toEqual([]);
    m.creation.unmount();
  });

  it('unmount leaves nothing behind, twice over', () => {
    const m = mount(() => response({}, 500));
    expect(m.root.children.length).toBeGreaterThan(0);

    m.creation.unmount();
    expect(m.root.children.length).toBe(0);
    m.creation.unmount(); // idempotent: a door taken twice still leaves an empty stage
    expect(m.root.children.length).toBe(0);
  });
});

// ---- issue #70, the door that must not open twice ----
// The gate is still mounted and clickable while `GET /character` is in flight, so `Play as guest` and
// a second `Continue` are both reachable during that await. These two cases ride main.ts's one latch.

describe('the doors the account probe races', () => {
  it('a guest door taken mid-probe is the only door: the late 404 mounts nothing over the world', async () => {
    const w = wireDoors(slowCharacter(404, 40));

    w.account(); // the probe is in flight; the gate is still on screen
    w.guest(); // so `Play as guest` is clickable, and this is what the player reaches for
    await until('the probe to land', () => w.landed.length === 1);
    await wait(10); // one more turn for the probe's own continuation, which must now do nothing

    expect(w.worlds).toEqual([1]); // the world was started, exactly once
    expect(w.creates).toEqual([]); // and the late 404 mounted no Create screen over it
  });

  it('a second Continue while the first probe flies mounts one Create screen and starts no world', async () => {
    const w = wireDoors(slowCharacter(404, 40));

    w.account();
    w.account(); // the double click: both probes are in flight at once
    await until('the Create screen to be mounted', () => w.creates.length >= 1);
    await wait(10); // the second probe lands here, and finds the door already taken

    expect(w.creates).toHaveLength(1); // no second screen stacked on the first
    expect(w.worlds).toEqual([]);
  });
});
