// jsdom ships no type declarations; the HUD tests drive only this much of it, through the DOM lib types.
declare module 'jsdom' {
  interface JSDOMWindow extends Window {
    readonly KeyboardEvent: typeof KeyboardEvent;
  }

  export class JSDOM {
    constructor(markup?: string, options?: { url?: string });
    readonly window: JSDOMWindow;
  }
}
