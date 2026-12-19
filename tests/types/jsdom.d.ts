// jsdom ships without types and @types/jsdom is not installed: this declares what the tests use.
declare module 'jsdom' {
  export type DOMWindow = Window & typeof globalThis
  export interface ConstructorOptions {
    url?: string
    runScripts?: 'dangerously' | 'outside-only'
    beforeParse?(window: DOMWindow): void
  }
  export class JSDOM {
    constructor(html?: string, options?: ConstructorOptions)
    readonly window: DOMWindow
  }
}
