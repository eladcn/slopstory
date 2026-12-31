// jsdom ships no type declarations; the HUD tests drive only this much of it, through the DOM lib types.
declare module 'jsdom' {
  interface JSDOMWindow extends Window {
    readonly KeyboardEvent: {
      new (type: string, init?: KeyboardEventInit): KeyboardEvent;
      prototype: KeyboardEvent;
    };
    readonly Event: { new (type: string, init?: EventInit): Event; prototype: Event };
  }

  export class JSDOM {
    constructor(markup?: string, options?: { url?: string });
    readonly window: JSDOMWindow;
  }
}
