import { validateHandle, validatePassword } from '@slopstory/shared';

// Structure, classes and copy come from design/account/account.html (#state-gate*, #state-continue) and
// design/account/README.md; every value is a token from design/system/tokens.css. Two departures from the
// mock, both deliberate: no Repeat password field (checking one would put a rule in the client, which the
// server owns), and nothing drawn behind the scrim because Phaser has not started yet.

export type EnterMode = 'guest' | 'account';

export interface Gate {
  unmount(): void;
}

const SIGN_IN = 'Sign in';
const CREATE = 'Create account';
const TRY_AGAIN = 'Try again';
const SIGNING_IN = 'Signing in…';
// design/account/README.md's Submitting row and account.html 1e: the CTA keeps its label and the live
// status line carries the words, so the button never renames itself mid-click. Its one rename is
// `Try again`, the label the mock gives it after the server failed to answer (1f).
const GUEST_NOTE =
  'A guest keeps nothing. Your name is dealt to you and your level goes when the tab closes.';
const CANNOT_REACH = 'Cannot reach the server';
const UNREACHABLE = 'The server did not answer. Try again, or play as guest.';
const ME_BUDGET_MS = 2000; // past this the visitor is not made to wait on the account service

let gateSeq = 0;

const MARKUP = (id: string): string => `
  <div class="scrim"></div>
  <div class="panel dialog" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}-brand">
    <div class="brand" data-view="gate">
      <div class="brand__name" id="${id}-brand">SlopStory</div>
      <div class="brand__tag">Fernhollow Glade · a world with other people in it</div>
    </div>
    <div class="dialog__title" id="${id}-title" data-view="continue" hidden></div>
    <div class="tabs" role="tablist" aria-label="Choose how to enter" data-view="gate">
      <button class="tab" role="tab" type="button" id="${id}-tab-in" data-tab="in" aria-controls="${id}-panel" aria-selected="true" tabindex="0">${SIGN_IN}</button>
      <button class="tab" role="tab" type="button" id="${id}-tab-up" data-tab="up" aria-controls="${id}-panel" aria-selected="false" tabindex="-1">${CREATE}</button>
    </div>
    <div class="dialog__body" id="${id}-panel" role="tabpanel" aria-labelledby="${id}-tab-in" data-view="gate">
      <span class="pill" hidden style="margin-bottom:var(--space-4)"><span class="pill__dot"></span></span>
      <div class="field">
        <label class="field__label" for="${id}-handle">Handle</label>
        <input class="input" id="${id}-handle" name="handle" autocomplete="username" maxlength="16" placeholder="pip">
        <span class="field__hint">3-16 letters, numbers, dot, dash, underscore</span>
        <span class="field__error" id="${id}-handle-error" role="alert" hidden></span>
      </div>
      <div class="field">
        <label class="field__label" for="${id}-password">Password</label>
        <input class="input" id="${id}-password" name="password" type="password" autocomplete="current-password">
        <button class="button button--ghost field__toggle" type="button" aria-pressed="false" aria-controls="${id}-password">Show</button>
        <span class="field__hint">At least 8 characters</span>
        <span class="field__error" id="${id}-password-error" role="alert" hidden></span>
      </div>
      <!-- width is inline: the mock's full-width CTA comes from .narrow-actions in its own <style>
           block, which a client module cannot import, and criterion 5 allows one new sheet class. -->
      <button class="button button--primary" type="button" style="width:100%">${SIGN_IN}</button>
      <p class="status-line">${GUEST_NOTE}</p>
    </div>
    <div class="dialog__foot" data-view="continue" hidden>
      <button class="link" type="button">Sign out</button>
      <button class="button button--primary" type="button"></button>
    </div>
    <div class="divider">or</div>
    <button class="button" type="button">Play as guest</button>
  </div>
`;

export function mountGate(root: HTMLElement, onEnter: (mode: EnterMode) => void): Gate {
  const doc = root.ownerDocument;
  const id = `slop-gate-${++gateSeq}`;

  const tpl = doc.createElement('template');
  tpl.innerHTML = MARKUP(id);
  const added = [...tpl.content.children];
  for (const node of added) root.append(node);

  const dialog = doc.getElementById(id)!;
  const q = <T extends HTMLElement>(selector: string): T => {
    const el = dialog.querySelector<T>(selector);
    if (!el) throw new Error(`gate markup is missing ${selector}`);
    return el;
  };

  const tabIn = q<HTMLButtonElement>('[data-tab="in"]');
  const tabUp = q<HTMLButtonElement>('[data-tab="up"]');
  const panel = q<HTMLElement>('.dialog__body');
  const title = q<HTMLElement>('.dialog__title');
  const pill = q<HTMLElement>('.pill');
  const pillDot = q<HTMLElement>('.pill__dot');
  const cta = q<HTMLButtonElement>('.dialog__body .button--primary');
  const statusLine = q<HTMLElement>('.status-line');
  const continueBtn = q<HTMLButtonElement>('.dialog__foot .button--primary');
  const signOutBtn = q<HTMLButtonElement>('.dialog__foot .link');
  const guestBtn = q<HTMLButtonElement>('.divider + .button');
  const toggle = q<HTMLButtonElement>('.field__toggle');
  const field = {
    handle: q<HTMLInputElement>(`#${id}-handle`),
    password: q<HTMLInputElement>(`#${id}-password`),
  };
  const error = {
    handle: q<HTMLElement>(`#${id}-handle-error`),
    password: q<HTMLElement>(`#${id}-password-error`),
  };

  let screen: 'gate' | 'continue' = 'gate';
  let tab: 'in' | 'up' = 'in';
  let busy = false;
  let probing = true;
  let unreachable = false;

  const label = (): string => (unreachable ? TRY_AGAIN : tab === 'in' ? SIGN_IN : CREATE);

  // The sheet gives .pill, .tabs and .dialog__foot an explicit display, which outranks the UA
  // `[hidden] { display: none }`, so `hidden` alone leaves them drawn. Both go together, always.
  function hide(el: HTMLElement, yes: boolean): void {
    el.hidden = yes;
    el.style.display = yes ? 'none' : '';
  }

  function clearErrors(): void {
    for (const which of ['handle', 'password'] as const) {
      hide(error[which], true);
      error[which].textContent = '';
      field[which].removeAttribute('aria-invalid');
      field[which].removeAttribute('aria-describedby');
    }
  }

  // One line, two homes: the mock draws the guest footnote under the guest button and a live line
  // under the primary button (design/account/account.html states 1a, 1e, 1f, 1g).
  function putLine(text: string, role?: 'status' | 'alert'): void {
    statusLine.textContent = text;
    if (role) statusLine.setAttribute('role', role);
    else statusLine.removeAttribute('role');
    hide(statusLine, text === '');
    (role ? panel : dialog).append(statusLine);
  }

  function show(next: 'gate' | 'continue', handle?: string, focus = true): void {
    screen = next;
    for (const el of dialog.querySelectorAll<HTMLElement>('[data-view]')) {
      hide(el, el.getAttribute('data-view') !== next);
    }
    dialog.setAttribute('aria-labelledby', next === 'gate' ? `${id}-brand` : `${id}-title`);
    clearErrors();
    hide(pill, true);
    if (next === 'gate') {
      putLine(GUEST_NOTE);
      if (focus) field.handle.focus();
    } else {
      title.textContent = `Welcome back, ${handle}`;
      continueBtn.textContent = `Continue as ${handle}`;
      putLine('');
      if (focus) continueBtn.focus();
    }
  }

  function setBusy(on: boolean): void {
    busy = on;
    if (on) {
      dialog.setAttribute('aria-busy', 'true');
      cta.setAttribute('aria-disabled', 'true'); // never `disabled`: focus must always have a stop
      hide(pill, true);
      putLine(SIGNING_IN, 'status');
    } else {
      dialog.removeAttribute('aria-busy');
      cta.removeAttribute('aria-disabled');
    }
    cta.textContent = label();
  }

  function showPill(cls: string, text: string): void {
    pill.className = `pill ${cls}`;
    pill.replaceChildren(pillDot, doc.createTextNode(text));
    hide(pill, false);
  }

  // Which field the server's words belong to is settled by the same validators the server runs, so the
  // client holds no copy of a rule and invents no wording of its own.
  function fieldAtFault(message: string, handle: string, password: string): 'handle' | 'password' {
    if (message === validateHandle(handle)) return 'handle';
    if (message === validatePassword(password)) return 'password';
    return 'handle'; // unmatched — `That name is taken` and friends — the handle is the field to fix
  }

  function refuse(message: string, handle: string, password: string): void {
    const which = fieldAtFault(message, handle, password);
    clearErrors();
    hide(pill, true);
    putLine(GUEST_NOTE); // what the mock says in this slot is about passwords; not ours to invent
    error[which].textContent = message; // the server's string, never a re-phrasing of it
    error[which].hidden = false;
    field[which].setAttribute('aria-invalid', 'true');
    field[which].setAttribute('aria-describedby', error[which].id);
    field[which].focus();
  }

  async function submit(): Promise<void> {
    if (busy || screen !== 'gate') return; // an aria-disabled CTA does nothing at all
    const handle = field.handle.value;
    const password = field.password.value;
    setBusy(true);
    try {
      const response = await fetch(tab === 'in' ? '/auth/login' : '/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handle, password }),
      });
      const body = (await response.json().catch(() => null)) as {
        error?: unknown;
        retryAfterSeconds?: unknown;
      } | null;
      const message = typeof body?.error === 'string' ? body.error : undefined;
      const seconds =
        typeof body?.retryAfterSeconds === 'number' ? body.retryAfterSeconds : undefined;
      // A body with no server sentence in it means nothing answered — that is the mock's 1f, whose CTA
      // reads Try again; any real refusal clears it.
      unreachable = response.ok ? false : message === undefined;
      setBusy(false);
      if (response.ok) onEnter('account');
      else if (message === undefined) {
        showPill('pill--bad', CANNOT_REACH);
        putLine(UNREACHABLE, 'alert');
      } else if (seconds !== undefined) {
        showPill('pill--warn', `Wait ${seconds}s`);
        putLine(message, 'alert');
      } else refuse(message, handle, password);
    } catch {
      unreachable = true;
      setBusy(false);
      showPill('pill--bad', CANNOT_REACH);
      putLine(UNREACHABLE, 'alert'); // the guest button is still here, so a dead server is still a door
    }
  }

  async function signOut(): Promise<void> {
    try {
      await fetch('/auth/logout', { method: 'POST' });
    } catch {
      // the session is dropped either way; the form is the only place left to go
    }
    unreachable = false;
    field.handle.value = '';
    field.password.value = '';
    field.password.type = 'password';
    toggle.setAttribute('aria-pressed', 'false');
    toggle.textContent = 'Show';
    show('gate');
  }

  function selectTab(next: 'in' | 'up', focus: boolean): void {
    tab = next;
    for (const button of [tabIn, tabUp]) {
      const on = button === (next === 'in' ? tabIn : tabUp);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
      button.setAttribute('tabindex', on ? '0' : '-1');
      if (on) {
        panel.setAttribute('aria-labelledby', button.id);
        if (focus) button.focus();
      }
    }
    field.password.setAttribute(
      'autocomplete',
      next === 'in' ? 'current-password' : 'new-password',
    );
    if (!busy) cta.textContent = label();
    hide(pill, true); // a fresh intent should not inherit the last one's warning
    unreachable = false;
    clearErrors();
  }

  function onKeydown(event: KeyboardEvent): void {
    const target = event.target;
    if (target === tabIn || target === tabUp) {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        selectTab(target === tabIn ? 'up' : 'in', true);
      }
      return;
    }
    // Escape is deliberately absent: the gate has three doors and no way out of it.
    if ((target === field.handle || target === field.password) && event.key === 'Enter') {
      event.preventDefault(); // no <form>, so Enter here would otherwise do nothing at all
      void submit();
    }
  }

  tabIn.addEventListener('click', () => selectTab('in', true));
  tabUp.addEventListener('click', () => selectTab('up', true));
  cta.addEventListener('click', () => void submit());
  guestBtn.addEventListener('click', () => onEnter('guest'));
  continueBtn.addEventListener('click', () => onEnter('account'));
  signOutBtn.addEventListener('click', () => void signOut());
  toggle.addEventListener('click', () => {
    const revealing = field.password.type === 'password';
    field.password.type = revealing ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(revealing));
    toggle.textContent = revealing ? 'Hide' : 'Show';
  });
  dialog.addEventListener('keydown', onKeydown);

  show('gate', undefined, false); // focus waits for the state that finally renders
  dialog.setAttribute('aria-busy', 'true'); // one probe, and it never holds the door shut
  const meTimer = setTimeout(() => {
    if (probing) dialog.removeAttribute('aria-busy');
  }, ME_BUDGET_MS);
  void (async () => {
    let handle: string | undefined;
    try {
      const response = await fetch('/auth/me');
      const body = response.ok ? ((await response.json()) as { handle?: unknown }) : null;
      handle = typeof body?.handle === 'string' ? body.handle : undefined;
    } catch {
      handle = undefined; // an unreachable server is a first visit with extra silence
    }
    probing = false;
    clearTimeout(meTimer);
    dialog.removeAttribute('aria-busy');
    show(handle ? 'continue' : 'gate', handle);
  })();

  return {
    unmount(): void {
      clearTimeout(meTimer);
      for (const node of added) node.remove();
    },
  };
}
