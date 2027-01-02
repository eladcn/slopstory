import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { freezeStage, mountKicked, type KickedSelf } from '../src/kicked';

// jsdom only: the dialog is imported with no Phaser in sight, exactly like gate.test.ts reads the gate.
const TITLE = 'Signed in somewhere else';
const BODY =
  'Your account signed in from another browser, so this tab is no longer playing. ' +
  'Anything you press here does nothing. Your progress was saved before the connection closed.';
const FOOT_HINT = 'Nothing on this screen will move you again';
const PLAY = 'Play here instead';

const text = (el: Element | null | undefined): string => el?.textContent ?? '';

const SNAPSHOT: KickedSelf = {
  name: 'Pip',
  map: 'Fernhollow Glade',
  channel: 2,
  pose: { left: 40, top: 100, width: 24, height: 48 },
};

interface Mounted {
  doc: Document;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  presses: number;
  unmount(): void;
}

function mount(snapshot: KickedSelf = SNAPSHOT): Mounted {
  const dom = new JSDOM('<div id="app"><canvas></canvas></div>', { url: 'http://localhost:2567' });
  const doc = dom.window.document;
  const root = doc.getElementById('app')!;
  const canvas = root.querySelector('canvas')!;
  let presses = 0;
  const dialog = mountKicked(root, { ...snapshot, onPlayHere: () => void presses++ });
  return {
    doc,
    root,
    canvas,
    get presses() {
      return presses;
    },
    unmount: () => dialog.unmount(),
  };
}

const dialogEl = (doc: Document): HTMLElement | null =>
  doc.querySelector('[role="alertdialog"][aria-modal="true"]');
const buttonOf = (doc: Document): HTMLButtonElement | null =>
  [...doc.querySelectorAll('button')].find((b) => b.textContent === PLAY) ?? null;

describe('the kicked dialog', () => {
  it('says exactly what the mock says, from the last frame it was given', () => {
    const { doc } = mount();
    const dialog = dialogEl(doc)!;
    expect(dialog).not.toBeNull();
    expect(dialog.classList.contains('dialog')).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBe(dialog.querySelector('.dialog__title')?.id);
    expect(dialog.getAttribute('aria-describedby')).toBe(
      dialog.querySelector('.dialog__body p')?.id,
    );
    expect(text(dialog.querySelector('.dialog__title'))).toBe(TITLE);
    expect(text(dialog.querySelector('.dialog__body p'))).toBe(BODY);
    expect(text(dialog.querySelector('.dialog__foot .field__hint'))).toBe(FOOT_HINT);
    expect(text(buttonOf(doc))).toBe(PLAY);
    expect(text(dialog.querySelector('.dialog__sub'))).toBe('Pip · Fernhollow Glade · channel 2');
  });

  it('focuses its one button on arrival, and that button is the only focusable thing up', () => {
    const { doc } = mount();
    const button = buttonOf(doc)!;
    expect(doc.activeElement).toBe(button);
    const focusables = doc.body.querySelectorAll(
      'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    expect(focusables).toHaveLength(1);
    expect(focusables[0]).toBe(button);
  });

  it('swallows Esc: nothing closes, nothing unmounts, nothing is called', () => {
    const { doc, root } = mount();
    const before = root.childNodes.length;
    const event = new doc.defaultView!.KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    buttonOf(doc)!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(dialogEl(doc)).not.toBeNull();
    expect(root.childNodes.length).toBe(before);
  });

  it('presses exactly once: a second click does nothing', () => {
    const m = mount();
    buttonOf(m.doc)!.click();
    buttonOf(m.doc)!.click();
    expect(m.presses).toBe(1);
  });

  it('freezes the canvas and paints the hurt body at the pose it was handed', () => {
    const { doc, canvas } = mount();
    expect(canvas.classList.contains('stage--frozen')).toBe(true);
    const hero = doc.querySelector<HTMLElement>('.sprite.sprite-hero--hurt_0')!;
    expect(hero).not.toBeNull();
    // the overlay carries the filter and nothing else: `.stage` would paint an opaque sky over the
    // frozen world the dialog is meant to show behind it
    expect(hero.parentElement?.className).toBe('stage--frozen');
    expect(hero.style.left).toBe('40px');
    expect(hero.style.top).toBe('100px');
    expect(hero.style.width).toBe('24px');
    expect(hero.style.height).toBe('48px');
  });

  it('unmount removes every node it added and undoes the canvas class', () => {
    const m = mount();
    m.unmount();
    expect(m.root.children).toHaveLength(1);
    expect(m.root.firstElementChild).toBe(m.canvas);
    expect(m.canvas.classList.contains('stage--frozen')).toBe(false);
    expect(dialogEl(m.doc)).toBeNull();
  });

  it('freezeStage adds the one class and hands back its own undo', () => {
    const dom = new JSDOM('<div class="stage"></div>');
    const el = dom.window.document.querySelector<HTMLElement>('.stage')!;
    const undo = freezeStage(el);
    expect(el.classList.contains('stage--frozen')).toBe(true);
    undo();
    expect(el.classList.contains('stage--frozen')).toBe(false);
  });

  it('wears the mock value out of the real tokens.css, not one invented here', () => {
    const sheet = readFileSync(
      fileURLToPath(new URL('../../../design/system/tokens.css', import.meta.url)),
      'utf8',
    );
    const rule = /\.stage--frozen\s*\{([^}]*)\}/.exec(sheet)?.[1] ?? '';
    expect(/filter:\s*([^;]+);/.exec(rule)?.[1]?.trim()).toBe('saturate(.35) brightness(.8)');
  });
});
