import '../../../design/world/sprites.css';

// The kicked tab's own dialog. Structure, classes and copy come from
// design/account/account.html (#state-kicked); every value is a token from tokens.css. The <a> the
// mock carries is dropped: a second focusable element while the dialog is up is a defect.
// Phaser-free for the gate/hud reason: jsdom mounts and tests it with no WebGL in sight.

export interface KickedPose {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The last frame this seat saw before the world stopped calling it ours. */
export interface KickedSelf {
  name: string;
  map: string;
  channel: number;
  pose: KickedPose;
}

export interface Kicked {
  unmount(): void;
}

const TITLE = 'Signed in somewhere else';
const BODY =
  'Your account signed in from another browser, so this tab is no longer playing. ' +
  'Anything you press here does nothing. Your progress was saved before the connection closed.';
const FOOT_HINT = 'Nothing on this screen will move you again';
const PLAY = 'Play here instead';

let dialogs = 0;

/** The kicked tab's one stage rule: the world behind the dialog is a picture, not a game. */
export function freezeStage(el: HTMLElement): () => void {
  el.classList.add('stage--frozen');
  return () => el.classList.remove('stage--frozen');
}

export function mountKicked(root: HTMLElement, opts: KickedSelf & { onPlayHere(): void }): Kicked {
  const doc = root.ownerDocument;
  const id = `slop-kicked-${++dialogs}`;
  const added: Element[] = [];

  // the body that just stopped, DOM art off sprites.css. It sits in the canvas's own stage, not a new
  // `.stage`: that class paints an opaque sky gradient and would hide the frozen world behind the dialog.
  const canvas = root.querySelector('canvas') ?? undefined;
  let unfreeze: (() => void) | undefined;
  if (canvas) {
    const stage = doc.createElement('div');
    stage.className = 'stage--frozen'; // the filter only: the hurt art desaturates with the world, as the mock has it
    Object.assign(stage.style, {
      position: 'absolute',
      left: `${canvas.offsetLeft}px`,
      top: `${canvas.offsetTop}px`,
      width: `${canvas.offsetWidth}px`,
      height: `${canvas.offsetHeight}px`,
    });
    const hero = doc.createElement('div');
    hero.className = 'sprite sprite-hero--hurt_0';
    Object.assign(hero.style, {
      position: 'absolute',
      left: `${opts.pose.left}px`,
      top: `${opts.pose.top}px`,
      width: `${opts.pose.width}px`,
      height: `${opts.pose.height}px`,
    });
    stage.append(hero);
    added.push(stage);
    (canvas.parentElement ?? root).append(stage);
    unfreeze = freezeStage(canvas);
  }

  const scrim = doc.createElement('div');
  scrim.className = 'scrim';

  const dialog = doc.createElement('div');
  dialog.className = 'dialog';
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  dialog.setAttribute('aria-describedby', `${id}-body`);

  const title = doc.createElement('div');
  title.className = 'dialog__title';
  title.id = `${id}-title`;
  title.textContent = TITLE;

  const sub = doc.createElement('div');
  sub.className = 'dialog__sub';
  sub.textContent = `${opts.name} · ${opts.map} · channel ${opts.channel}`;

  const body = doc.createElement('div');
  body.className = 'dialog__body';
  const words = doc.createElement('p');
  words.id = `${id}-body`;
  words.setAttribute(
    'style',
    'font-size:var(--text-sm);color:var(--text-secondary);max-width:52ch;margin:0',
  );
  words.textContent = BODY;
  body.append(words);

  const foot = doc.createElement('div');
  foot.className = 'dialog__foot';
  const hint = doc.createElement('span');
  hint.className = 'field__hint';
  hint.textContent = FOOT_HINT;
  const button = doc.createElement('button');
  button.className = 'button button--primary';
  button.type = 'button';
  button.textContent = PLAY;
  foot.append(hint, button);

  dialog.append(title, sub, body, foot);
  added.push(scrim, dialog);
  for (const node of added) root.append(node);

  let asked = false;
  button.addEventListener('click', () => {
    if (asked) return;
    asked = true; // the one press this dialog ever makes; a refusal brings a fresh dialog back
    opts.onPlayHere();
  });
  // Esc does nothing at all: the button is the only door out of a world that is no longer ours
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') event.preventDefault();
  });
  button.focus();

  return {
    unmount(): void {
      for (const node of added) node.remove();
      unfreeze?.();
    },
  };
}
