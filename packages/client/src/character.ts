/// <reference types="vite/client" />
import '../../../design/world/sprites.css';
import { isLook, LOOKS, validateCharacterName, type Look } from '@slopstory/shared';

// Structure, classes and copy come from design/account/account.html (#state-create, -empty, -taken,
// -submitting) and design/account/README.md; every value is a token from design/system/tokens.css.
// The preview rides the real art: sprites.css draws the body and tokens.css swaps its tunic, so the
// card, the preview and the world read one source. The client owns no validation rule and invents no
// refusal string — `validateCharacterName` is the rule and the server's words are the refusals.

export interface CharacterCreation {
  unmount(): void;
}

export interface CharacterCreationOptions {
  /** MAIN_WORLD.name — the CTA interpolates it: `Enter Fernhollow Glade`. */
  mapName: string;
  /** Called only after a 201, with the stored name the server echoed. Only then does the world start. */
  onCreate: (character: { name: string; look: Look }) => void;
  /** `Not me — go back` returns to the gate; nothing is started. */
  onBack: () => void;
}

export interface AccountEntry {
  enterWorld(): void;
  createCharacter(): void;
  /** True once any door has been taken, so a probe that lands late can see it is already too late. */
  started(): boolean;
}

const TITLE = 'Name your character';
const SUB = 'Every player will read this over your head · one character per account';
const NAME_LABEL = 'Character name';
const NAME_HINT = '2-12 letters, numbers, apostrophe, dash';
const LOOK_LABEL = 'Look';
const CHOSEN = 'Chosen';
const CAPTION = 'As other players see you';
const NEED_NAME = 'Type a name to continue';
const CHANGE_LATER = 'Your name cannot be changed later';
const PICK_ANOTHER = 'Pick another name — the look is kept';
// The gate's own words for a server that did not answer (design/account/README.md, server-down row).
const UNREACHABLE = 'The server did not answer. Try again, or play as guest.';
// The upper bound of shared's validateCharacterName shape, written the way the mock writes it. The
// rule itself stays in the shared module; this is only the input's ceiling and the counter's base.
const NAME_MAX = 12;

let creationSeq = 0;

// The mock's two screen-local rules (its own <style> block) plus the two-column body and the sunken
// preview well, which the mock keeps inline — a client module cannot import a mock's <style>.
const SHEET = `
  .dialog--wide { width: calc(var(--tile) * 19); }
  .cc-body { display: flex; gap: var(--space-6); }
  .cc-form { flex: 1 1 auto; }
  .cc-looks-heading { display: block; margin-bottom: var(--space-2); }
  .cc-preview { flex: 0 0 calc(var(--tile) * 6); text-align: center; }
  .cc-well {
    position: relative;
    height: calc(var(--tile) * 4);
    background: var(--surface-sunken);
    box-shadow: var(--elevation-inset);
  }
  .cc-caption { margin-top: var(--space-2); text-align: center; }
  .foot-links { display: flex; align-items: center; gap: var(--space-4); }
`;

function ensureSheet(doc: Document): void {
  if (doc.getElementById('slop-character-style')) return;
  const style = doc.createElement('style');
  style.id = 'slop-character-style';
  style.textContent = SHEET;
  doc.head.append(style);
}

/** The tunic swap class the mock puts on every non-default look (look 1 is the authored tunic). */
function tunicClass(index: number): string {
  return index === 0
    ? 'sprite sprite-hero--idle_0'
    : `sprite sprite-hero--idle_0 sprite--look-${index + 1}`;
}

const MARKUP = (id: string, mapName: string): string => {
  const cards = LOOKS.map(
    (look, index) => `
          <label class="look${index === 0 ? ' look--checked' : ''}"><input type="radio" name="look-${id}" value="${look}"${index === 0 ? ' checked' : ''}>
            <span class="${tunicClass(index)}" style="position:static"></span>
            <span class="look__name">${look}</span><span class="look__state">${CHOSEN}</span></label>`,
  ).join('');
  return `
  <div class="scrim"></div>
  <div class="dialog dialog--wide" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
    <div class="dialog__title" id="${id}-title">${TITLE}</div>
    <div class="dialog__sub">${SUB}</div>
    <div class="dialog__body cc-body">
      <div class="cc-form">
        <div class="field">
          <label class="field__label" for="${id}-name">${NAME_LABEL}</label>
          <input class="input" id="${id}-name" name="name" maxlength="${NAME_MAX}" placeholder="pip" aria-describedby="${id}-hint">
          <span class="field__hint" id="${id}-hint">${NAME_HINT}</span>
          <span class="field__error" id="${id}-error" role="alert" hidden></span>
        </div>
        <span class="field__label cc-looks-heading">${LOOK_LABEL}</span>
        <div class="looks" role="radiogroup" aria-label="Starting look">${cards}
        </div>
      </div>
      <div class="cc-preview">
        <div class="cc-well">
          <div class="sprite sprite-hero--idle_0" style="left:calc(50% - var(--sprite-w) / 2);bottom:var(--space-4)"></div>
          <div class="shadow" style="left:50%;bottom:calc(var(--space-4) - var(--border-1))"></div>
          <span class="nametag nametag--local" style="left:50%;bottom:calc(var(--space-4) + var(--sprite-h) + var(--nametag-gap))"></span>
        </div>
        <p class="field__hint cc-caption">${CAPTION}</p>
      </div>
    </div>
    <div class="dialog__foot">
      <span class="field__hint">${NEED_NAME}</span>
      <div class="foot-links">
        <button class="link" type="button">Not me — go back</button>
        <button class="button button--primary" type="button" disabled>Enter ${mapName}</button>
      </div>
    </div>
  </div>`;
};

export function mountCharacterCreation(
  root: HTMLElement,
  opts: CharacterCreationOptions,
): CharacterCreation {
  const doc = root.ownerDocument;
  ensureSheet(doc);
  const id = `slop-create-${++creationSeq}`;

  const tpl = doc.createElement('template');
  tpl.innerHTML = MARKUP(id, opts.mapName);
  const added = [...tpl.content.children];
  for (const node of added) root.append(node);

  const dialog = doc.getElementById(id)!;
  const q = <T extends HTMLElement>(selector: string): T => {
    const el = dialog.querySelector<T>(selector);
    if (!el) throw new Error(`character-creation markup is missing ${selector}`);
    return el;
  };

  const nameInput = q<HTMLInputElement>(`#${id}-name`);
  const hint = q<HTMLElement>(`#${id}-hint`);
  const error = q<HTMLElement>(`#${id}-error`);
  const foot = q<HTMLElement>('.dialog__foot .field__hint');
  const backBtn = q<HTMLButtonElement>('.foot-links .link');
  const cta = q<HTMLButtonElement>('.foot-links .button--primary');
  const previewSprite = q<HTMLElement>(`.cc-well .sprite`);
  const tag = q<HTMLElement>('.cc-well .nametag');
  const radios = [...dialog.querySelectorAll<HTMLInputElement>('.look input[type="radio"]')];
  const cards = [...dialog.querySelectorAll<HTMLElement>('.look')];

  let busy = false;
  let chosen = 0;

  // The sheet gives [hidden]-able slots an explicit display in places, so hiding is always the pair
  // — the same trap gate.ts documents for .pill and .dialog__foot.
  function hide(el: HTMLElement, yes: boolean): void {
    el.hidden = yes;
    el.style.display = yes ? 'none' : '';
  }

  function typed(): string {
    return nameInput.value;
  }

  // The rule is the shared validator's, whole: the CTA, Enter and the POST all ask the same question.
  function nameIsMine(): boolean {
    return validateCharacterName(typed()) === null;
  }

  function printHint(): void {
    const text = typed();
    hint.textContent =
      text === '' ? NAME_HINT : `${NAME_HINT} · ${NAME_MAX - text.length} characters left`;
  }

  function printTag(): void {
    tag.textContent = typed(); // no name yet → no label on the body (state-create-empty)
  }

  function say(text: string, role?: 'status' | 'alert'): void {
    foot.textContent = text;
    if (role) foot.setAttribute('role', role);
    else foot.removeAttribute('role');
  }

  function syncCta(): void {
    cta.disabled = !nameIsMine(); // `disabled` is reserved for the validation case, as the README has it
  }

  function clearRefusal(): void {
    hide(error, true);
    hide(hint, false); // the pair, so repointing aria-describedby never aims it at a display:none node
    error.textContent = '';
    nameInput.removeAttribute('aria-invalid');
    nameInput.setAttribute('aria-describedby', hint.id);
  }

  function chooseLook(index: number): void {
    chosen = index;
    cards.forEach((card, at) => card.classList.toggle('look--checked', at === index));
    previewSprite.className = tunicClass(index);
  }

  function setFieldsDisabled(yes: boolean): void {
    nameInput.disabled = yes;
    backBtn.disabled = yes;
    for (const radio of radios) radio.disabled = yes;
  }

  // state-create-submitting: the live line carries the words, the CTA keeps its label.
  function setBusy(on: boolean): void {
    busy = on;
    if (on) {
      dialog.setAttribute('aria-busy', 'true');
      cta.setAttribute('aria-disabled', 'true'); // never `disabled`: focus must always have a stop
      setFieldsDisabled(true);
      hide(hint, true);
      hide(error, true);
      say(`Reserving ${typed()}…`, 'status');
    } else {
      dialog.removeAttribute('aria-busy');
      cta.removeAttribute('aria-disabled');
      setFieldsDisabled(false);
      hide(hint, false);
      printHint();
    }
  }

  // The server's own sentence, printed where the name was typed (state-create-taken); the name and
  // the look are exactly what the player had, because a refused name is not a reason to redo either.
  function refuse(message: string): void {
    hide(hint, true);
    error.textContent = message; // the server's string, never a re-phrasing of it
    hide(error, false);
    nameInput.setAttribute('aria-invalid', 'true');
    nameInput.setAttribute('aria-describedby', error.id);
    say(PICK_ANOTHER);
    syncCta();
    nameInput.focus();
  }

  function unreachable(): void {
    clearRefusal();
    hide(hint, false);
    printHint();
    say(UNREACHABLE, 'alert');
    syncCta();
  }

  // the POST carries the card's LOOKS name, not its index — `isLook` accepts only those, and the
  // mock's value="1".."4" is mock furniture against a server contract that wins.
  const chosenLook = (): Look => {
    const value: unknown = radios.find((radio) => radio.checked)?.value;
    // `chosen` is only ever an index into LOOKS, so the fallback is one of the four by construction
    return isLook(value) ? value : LOOKS[chosen]!;
  };

  async function submit(): Promise<void> {
    if (busy || !nameIsMine()) return; // a disabled or aria-disabled CTA does nothing at all
    const name = typed();
    setBusy(true);
    try {
      const response = await fetch('/character', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, look: chosenLook() }),
      });
      const body = (await response.json().catch(() => null)) as {
        name?: unknown;
        look?: unknown;
        error?: unknown;
      } | null;
      if (response.ok && typeof body?.name === 'string') {
        // the stored name the server echoed, never what was typed at the keyboard
        opts.onCreate({
          name: body.name,
          look: (typeof body.look === 'string' ? body.look : chosenLook()) as Look,
        });
        return; // the screen's job is done; whoever made it takes it down with the world
      }
      setBusy(false);
      const message = typeof body?.error === 'string' ? body.error : undefined;
      if (message !== undefined) refuse(message);
      else unreachable();
    } catch {
      setBusy(false);
      unreachable(); // the gate's dead-server words; the back link is still a door
    }
  }

  nameInput.addEventListener('input', () => {
    if (busy) return;
    printHint();
    printTag();
    syncCta();
    if (error.textContent !== '') clearRefusal();
    say(nameIsMine() ? CHANGE_LATER : NEED_NAME);
  });

  radios.forEach((radio, index) => {
    // click for a pointer (jsdom included), change for the arrow keys that move a native selection
    const onPick = (): void => {
      if (!busy) chooseLook(index);
    };
    radio.addEventListener('click', onPick);
    radio.addEventListener('change', onPick);
  });

  cta.addEventListener('click', () => void submit());
  backBtn.addEventListener('click', () => {
    if (!busy) opts.onBack();
  });

  dialog.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null;
    // duck-typing, not instanceof: these modules must stay loadable where DOM classes are not globals
    const isField =
      target === nameInput ||
      (target?.tagName === 'INPUT' && (target as HTMLInputElement).type === 'radio');
    if (isField && event.key === 'Enter') {
      event.preventDefault(); // no <form>, so Enter here would otherwise do nothing at all
      void submit();
    }
  });

  printHint();
  printTag();
  syncCta();
  nameInput.focus();

  return {
    unmount(): void {
      for (const node of added) node.remove(); // every listener sat on one of these nodes
    },
  };
}

/**
 * The gate's account branch (issue #70 criterion 1): after a sign-in, a registration or a `Continue`
 * click, `GET /character` is asked exactly once. A 404 is the only answer that holds the world back —
 * it means an account with nothing to continue as, and the Create screen takes the gate's place.
 * Anything else, including a server that cannot be asked, proceeds as before the screen existed.
 */
export function enterAccount(entry: AccountEntry): void {
  void (async () => {
    let status = 200;
    try {
      status = (await fetch('/character')).status;
    } catch {
      status = 200; // not being able to ask is no reason to withhold the world
    }
    // the gate is still on screen while this probe flies: if another door was taken, this one is shut
    if (entry.started()) return;
    if (status === 404) entry.createCharacter();
    else entry.enterWorld();
  })();
}
