import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it } from 'vitest';
import { validateHandle, validatePassword } from '@slopstory/shared';
import { mountGate, type EnterMode, type Gate } from '../src/gate';

// jsdom only: the gate is imported with no Phaser in sight, exactly like hud.test.ts reads the HUD.
const ORIGIN = 'http://localhost:2567';
const NAME_TAKEN = 'That name is taken';
const THROTTLED = 'Too many attempts. You can try again in 37 seconds.';
const UNREACHABLE = 'The server did not answer. Try again, or play as guest.';
const GOOD_PASSWORD = 'correct-horse-battery';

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
  gate: Gate;
  enters: EnterMode[];
  calls: Recorded[];
}

const realFetch = globalThis.fetch;

function response(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mount(respond: (url: string) => Promise<Response> | Response): Mounted {
  const dom = new JSDOM('<div id="app"></div>', { url: ORIGIN });
  const doc = dom.window.document;
  const root = doc.getElementById('app')!;
  const enters: EnterMode[] = [];
  const calls: Recorded[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url);
  }) as typeof fetch;
  return {
    dom,
    doc,
    root,
    gate: mountGate(root, (mode) => enters.push(mode)),
    enters,
    calls,
  };
}

/** The single /auth/me probe has landed and its aria-busy is gone. */
async function settled(m: Mounted): Promise<void> {
  await until('the /auth/me probe to answer', () => !dialog(m).hasAttribute('aria-busy'));
}

const dialog = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('[role="dialog"]')!;
const cta = (m: Mounted): HTMLButtonElement =>
  m.root.querySelector<HTMLButtonElement>('.dialog__body .button--primary')!;
const guest = (m: Mounted): HTMLButtonElement =>
  button(m, 'Play as guest') ?? fail('no Play as guest button');
const tab = (m: Mounted, label: string): HTMLButtonElement =>
  button(m, label) ?? fail(`no ${label} tab`);
const button = (m: Mounted, label: string): HTMLButtonElement | undefined =>
  [...m.root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);
const need = (m: Mounted, label: string): HTMLButtonElement =>
  button(m, label) ?? fail(`no button reading ${label}`);
const input = (m: Mounted, name: string): HTMLInputElement =>
  m.root.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const errorOf = (m: Mounted, name: string): string =>
  text(input(m, name).closest('.field')?.querySelector('.field__error'));
const allErrors = (m: Mounted): string[] =>
  [...m.root.querySelectorAll<HTMLElement>('.field__error')].map(text);
// jsdom runs no cascade, so the inline style.display is what a browser would compute for the slot
const errorEl = (m: Mounted, name: string): HTMLElement =>
  input(m, name).closest('.field')!.querySelector<HTMLElement>('.field__error')!;
const errorDisplays = (m: Mounted): string[] =>
  [...m.root.querySelectorAll<HTMLElement>('.field__error')].map((el) => el.style.display);
const status = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('.status-line')!;
const pill = (m: Mounted): HTMLElement => m.root.querySelector<HTMLElement>('.pill')!;
const visible = (m: Mounted, selector: string): boolean =>
  !m.root.querySelector<HTMLElement>(selector)?.hasAttribute('hidden');

function fail(what: string): never {
  throw new Error(what);
}

function key(m: Mounted, target: Element, keyName: string): void {
  const event = new m.dom.window.KeyboardEvent('keydown', {
    key: keyName,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
}

/** Fills both fields and presses the primary button of the tab that is showing. */
async function submit(m: Mounted, handle: string, password: string): Promise<void> {
  input(m, 'handle').value = handle;
  input(m, 'password').value = password;
  cta(m).click();
  await until('the request to settle', () => !cta(m).hasAttribute('aria-disabled'));
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('the entry gate', () => {
  it('opens on the gate over an empty stage, focused on the handle field', async () => {
    const m = mount((url) => (url === '/auth/me' ? response({}, 401) : response({}, 500)));
    await settled(m);

    expect([...m.root.querySelectorAll('.panel.dialog[role="dialog"]')].length).toBe(1);
    expect([...m.root.querySelectorAll('.field__label')].map(text)).toEqual(['Handle', 'Password']);
    expect(input(m, 'handle').placeholder).toBe('pip');
    expect([...m.root.querySelectorAll('.tab')].map(text)).toEqual(['Sign in', 'Create account']);
    expect(text(button(m, 'Play as guest'))).toBe('Play as guest');
    expect(text(cta(m))).toBe('Sign in');
    expect(text(status(m))).toBe(
      'A guest keeps nothing. Your name is dealt to you and your level goes when the tab closes.',
    );
    expect(m.doc.activeElement).toBe(input(m, 'handle'));
    expect(m.root.querySelectorAll('canvas').length).toBe(0); // no Phaser before a door is chosen
    expect(allErrors(m)).toEqual(['', '']);

    m.gate.unmount();
    expect(m.root.children.length).toBe(0);
  });

  it('plays as guest at once with nothing but the one probe in flight', async () => {
    const m = mount(() => response({}, 401));
    await settled(m);

    guest(m).click();

    expect(m.enters).toEqual(['guest']); // synchronous: the door was never locked
    expect(m.calls.map((c) => c.url)).toEqual(['/auth/me']);
    m.gate.unmount();
  });

  it('keeps the guest door open while /auth/me never answers, and stops saying busy at 2 s', async () => {
    const m = mount(() => new Promise<Response>(() => {}));

    expect(dialog(m).getAttribute('aria-busy')).toBe('true');
    expect(guest(m).hasAttribute('disabled')).toBe(false);
    guest(m).click();
    expect(m.enters).toEqual(['guest']);

    await wait(2100); // real timers: the wall never outlasts the patience it costs
    expect(dialog(m).hasAttribute('aria-busy')).toBe(false);
    m.gate.unmount();
  }, 10_000);

  it('puts the server refusal under the handle field and keeps the gate up', async () => {
    const m = mount((url) =>
      url === '/auth/register' ? response({ error: NAME_TAKEN }, 409) : response({}, 401),
    );
    await settled(m);

    tab(m, 'Create account').click();
    input(m, 'handle').value = 'pip';
    input(m, 'password').value = GOOD_PASSWORD;
    cta(m).click();
    await until('the refusal', () => errorOf(m, 'handle') === NAME_TAKEN);

    expect(errorOf(m, 'handle')).toBe(NAME_TAKEN);
    expect(errorOf(m, 'password')).toBe('');
    expect(input(m, 'handle').getAttribute('aria-invalid')).toBe('true');
    expect(m.doc.activeElement).toBe(input(m, 'handle'));
    expect(m.root.querySelector('[role="dialog"]')).not.toBeNull();
    expect(m.enters).toEqual([]);
    expect(allErrors(m).filter((t) => t !== '')).toEqual([NAME_TAKEN]); // nothing the server did not send
    expect(errorEl(m, 'handle').hasAttribute('hidden')).toBe(false);
    expect(errorEl(m, 'handle').style.display).not.toBe('none'); // the words are actually visible
    expect(errorEl(m, 'password').style.display).toBe('none');

    tab(m, 'Create account').click(); // selectTab -> clearErrors must re-hide the slot completely
    expect(errorDisplays(m)).toEqual(['none', 'none']);
    expect(allErrors(m)).toEqual(['', '']);

    const post = m.calls.find((c) => c.url === '/auth/register')!;
    expect(post.init?.method).toBe('POST');
    expect(post.init?.headers).toEqual({ 'content-type': 'application/json' });
    expect(post.init?.body).toBe(JSON.stringify({ handle: 'pip', password: GOOD_PASSWORD }));
    expect(post.init?.credentials).toBeUndefined();
    m.gate.unmount();
  });

  it('puts a password refusal on the password field', async () => {
    const weak = validatePassword('1234')!;
    const m = mount((url) =>
      url === '/auth/me' ? response({}, 401) : response({ error: weak }, 400),
    );
    await settled(m);

    await submit(m, 'pip', '1234');

    expect(errorOf(m, 'password')).toBe(weak);
    expect(errorEl(m, 'password').hasAttribute('hidden')).toBe(false);
    expect(errorEl(m, 'password').style.display).not.toBe('none');
    expect(errorOf(m, 'handle')).toBe('');
    expect(input(m, 'password').getAttribute('aria-invalid')).toBe('true');
    expect(input(m, 'password').getAttribute('aria-describedby')).toContain('-password-error');
    expect(m.enters).toEqual([]);
    expect(allErrors(m).filter((t) => t !== '')).toEqual([weak]);
    m.gate.unmount();
  });

  it('shows the throttled state with the server sentence and its own seconds', async () => {
    const m = mount((url) =>
      url === '/auth/me'
        ? response({}, 401)
        : response({ error: THROTTLED, retryAfterSeconds: 37 }, 429),
    );
    await settled(m);

    await submit(m, 'pip', GOOD_PASSWORD);

    expect(pill(m).className).toBe('pill pill--warn');
    expect(pill(m).hidden).toBe(false);
    expect(text(pill(m))).toBe('Wait 37s');
    expect(pill(m).querySelector('.pill__dot')).not.toBeNull();
    expect(status(m).getAttribute('role')).toBe('alert');
    expect(text(status(m))).toBe(THROTTLED);
    expect(allErrors(m)).toEqual(['', '']);
    expect(m.enters).toEqual([]);
    m.gate.unmount();
  });

  it('says the server did not answer and still lets the visitor in as a guest', async () => {
    const m = mount((url) =>
      url === '/auth/me' ? response({}, 401) : Promise.reject(new TypeError('Failed to fetch')),
    );
    await settled(m);

    await submit(m, 'pip', GOOD_PASSWORD);

    expect(pill(m).className).toBe('pill pill--bad');
    expect(status(m).getAttribute('role')).toBe('alert');
    expect(text(status(m))).toBe(UNREACHABLE);
    expect(text(cta(m))).toBe('Try again'); // 1f: the CTA asks for the retry the state offers
    expect(guest(m).hasAttribute('disabled')).toBe(false);
    guest(m).click();
    expect(m.enters).toEqual(['guest']);
    m.gate.unmount();
  });

  it('says what it is doing while a request is in flight, and a busy CTA does nothing', async () => {
    let release: ((r: Response) => void) | undefined;
    const m = mount((url) =>
      url === '/auth/me'
        ? response({}, 401)
        : new Promise<Response>((resolve) => {
            release = resolve;
          }),
    );
    await settled(m);

    input(m, 'handle').value = 'pip';
    input(m, 'password').value = GOOD_PASSWORD;
    cta(m).click();

    await until('the dialog to go busy', () => dialog(m).getAttribute('aria-busy') === 'true');
    expect(cta(m).getAttribute('aria-disabled')).toBe('true');
    expect(cta(m).hasAttribute('disabled')).toBe(false);
    expect(text(cta(m))).toBe('Sign in'); // 1e: the CTA keeps its label, the live line says what is happening
    expect(status(m).getAttribute('role')).toBe('status');
    expect(text(status(m))).toBe('Signing in…');

    cta(m).click();
    cta(m).click();
    expect(m.calls.filter((c) => c.url === '/auth/login').length).toBe(1);
    expect(m.enters).toEqual([]);

    release?.(response({ handle: 'pip' }, 201));
    await until('the account to enter', () => m.enters.length === 1);
    expect(m.enters).toEqual(['account']);
    m.gate.unmount();
  });

  it('welcomes a returning account back and posts nothing to let them in', async () => {
    const m = mount((url) =>
      url === '/auth/me' ? response({ handle: 'pip' }, 200) : response({}, 401),
    );
    await until('the Continue state', () => text(m.root.querySelector('.dialog__title')) !== '');

    expect(text(m.root.querySelector('.dialog__title'))).toBe('Welcome back, pip');
    expect(text(button(m, 'Continue as pip'))).toBe('Continue as pip');
    expect(text(button(m, 'Sign out'))).toBe('Sign out');
    expect(button(m, 'Play as guest')).toBeDefined();
    expect(m.root.querySelector('.tabs')?.hasAttribute('hidden')).toBe(true);
    // the sheet gives .tabs/.dialog__foot/.pill an explicit display that outranks the UA [hidden] rule,
    // so hiding is attribute + display together; a browser-only bug, pinned here where it is written
    const styles = [...m.root.querySelectorAll<HTMLElement>('[hidden]')].map(
      (el) => el.style.display,
    );
    expect(styles).toEqual(styles.map(() => 'none'));
    expect(m.doc.activeElement).toBe(button(m, 'Continue as pip'));

    need(m, 'Continue as pip').click();
    expect(m.enters).toEqual(['account']);
    expect(m.calls.map((c) => c.url)).toEqual(['/auth/me']); // no second form, no second request
    m.gate.unmount();
  });

  it('signs the returning account out and hands the form back', async () => {
    const m = mount((url) =>
      url === '/auth/me' ? response({ handle: 'pip' }, 200) : new Response(null, { status: 204 }),
    );
    await until('the Continue state', () => text(m.root.querySelector('.dialog__title')) !== '');

    need(m, 'Sign out').click();
    await until('the form back', () => visible(m, '.tabs'));

    expect(m.calls.map((c) => c.url)).toEqual(['/auth/me', '/auth/logout']);
    expect(m.calls[1]?.init?.method).toBe('POST');
    expect(visible(m, '.tabs')).toBe(true);
    expect(visible(m, '.dialog__body')).toBe(true);
    expect(text(cta(m))).toBe('Sign in');
    expect(m.enters).toEqual([]);
    m.gate.unmount();
  });

  it('moves the tab selection and the tabindex together, and nowhere else', async () => {
    const m = mount(() => response({}, 401));
    await settled(m);
    const inTab = tab(m, 'Sign in');
    const upTab = tab(m, 'Create account');

    expect([inTab.getAttribute('aria-selected'), upTab.getAttribute('aria-selected')]).toEqual([
      'true',
      'false',
    ]);
    expect(inTab.getAttribute('tabindex')).toBe('0');
    expect(upTab.getAttribute('tabindex')).toBe('-1');

    inTab.focus();
    key(m, inTab, 'ArrowRight');
    expect(upTab.getAttribute('aria-selected')).toBe('true');
    expect(upTab.getAttribute('tabindex')).toBe('0');
    expect(inTab.getAttribute('aria-selected')).toBe('false');
    expect(inTab.getAttribute('tabindex')).toBe('-1');
    expect(m.doc.activeElement).toBe(upTab);
    expect(text(cta(m))).toBe('Create account');
    expect(m.root.querySelectorAll('.tab[tabindex="0"]').length).toBe(1);

    key(m, upTab, 'ArrowLeft');
    expect(inTab.getAttribute('aria-selected')).toBe('true');
    expect(inTab.getAttribute('tabindex')).toBe('0');
    expect(m.root.querySelectorAll('.tab[tabindex="0"]').length).toBe(1);

    key(m, inTab, 'Escape'); // the gate has three doors and no way out
    expect(dialog(m)).not.toBeNull();
    expect(m.enters).toEqual([]);
    m.gate.unmount();
  });

  it('reveals the password only while Show is on', async () => {
    const m = mount(() => response({}, 401));
    await settled(m);
    const reveal = need(m, 'Show');

    reveal.click();
    expect(input(m, 'password').type).toBe('text');
    expect(reveal.getAttribute('aria-pressed')).toBe('true');
    expect(text(reveal)).toBe('Hide');

    need(m, 'Hide').click();
    expect(input(m, 'password').type).toBe('password');
    expect(reveal.getAttribute('aria-pressed')).toBe('false');
    expect(text(reveal)).toBe('Show');
    m.gate.unmount();
  });

  it('submits the visible tab on Enter, and nothing ever invents a refusal', async () => {
    const m = mount(() => response({ error: NAME_TAKEN }, 409));
    await settled(m);

    input(m, 'handle').value = 'pip';
    input(m, 'password').value = GOOD_PASSWORD;
    key(m, input(m, 'password'), 'Enter');
    await until('the refusal', () => errorOf(m, 'handle') === NAME_TAKEN);

    expect(m.calls.map((c) => c.url)).toEqual(['/auth/me', '/auth/login']);
    // every word in an error slot is a word the stubbed server said
    expect(allErrors(m).filter((t) => t !== '')).toEqual([NAME_TAKEN]);
    expect(validateHandle('pip')).toBeNull(); // the shape was fine: the client invented nothing here
    m.gate.unmount();
  });
});
