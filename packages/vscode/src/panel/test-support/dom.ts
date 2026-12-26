// A small stand-in for the parts of the browser that the panel's page uses.

export interface KeyPress {
  readonly key: string;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  /** True for the events of a key that is held down. */
  readonly repeat?: boolean;
}

interface FakeEvent {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  preventDefault(): void;
}

type Listener = (event: FakeEvent) => void;

export class FakeElement {
  className = "";
  type = "";
  tabIndex = -1;
  /** Whether a <details> shows what is in it. */
  open = false;
  parent: FakeElement | undefined;
  nodes: (FakeElement | string)[] = [];
  /** How often the text was written. */
  writes = 0;
  /** How often words were written while it was outside the page. */
  writesOutside = 0;
  /** Where the element is on screen. */
  box = { top: 0, bottom: 10 };
  readonly scrolls: unknown[] = [];
  readonly focuses: unknown[] = [];
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();

  constructor(
    readonly tag: string,
    private readonly page: FakeDocument,
  ) {}

  get children(): FakeElement[] {
    return this.nodes.filter((node) => typeof node !== "string");
  }

  get textContent(): string {
    return this.nodes
      .map((node) => (typeof node === "string" ? node : node.textContent))
      .join("");
  }

  set textContent(text: string) {
    this.writes += 1;
    if (text !== "" && !this.page.main.contains(this)) {
      this.writesOutside += 1;
    }
    this.nodes = text === "" ? [] : [text];
  }

  /** This element and every element inside it, in page order. */
  all(): FakeElement[] {
    return [this, ...this.children.flatMap((child) => child.all())];
  }

  append(...nodes: (FakeElement | string)[]): void {
    for (const node of nodes) {
      if (typeof node !== "string") {
        // As in a browser, an element is in one place only.
        node.remove();
        node.parent = this;
      }
      this.nodes.push(node);
    }
  }

  contains(node: FakeElement): boolean {
    return this.all().includes(node);
  }

  before(node: FakeElement): void {
    const parent = this.parent;
    if (parent !== undefined) {
      node.parent = parent;
      parent.nodes.splice(parent.nodes.indexOf(this), 0, node);
    }
  }

  remove(): void {
    const parent = this.parent;
    if (parent === undefined) {
      return;
    }
    parent.nodes.splice(parent.nodes.indexOf(this), 1);
    this.parent = undefined;
    // As in a browser, a removed element loses the keyboard. The scroll place
    // is dropped too, so a test sees whether it is put back.
    if (this.all().some((element) => element === this.page.activeElement)) {
      this.page.activeElement = null;
    }
    this.page.scrollY = 0;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  /**
   * Runs the listeners, and then those of what the element is in, as a browser
   * does for all but focus. True when one stopped the browser's own action.
   */
  fire(type: string, press: KeyPress = { key: "" }): boolean {
    let prevented = false;
    for (const listener of this.listeners.get(type) ?? []) {
      listener({
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        repeat: false,
        ...press,
        preventDefault: () => {
          prevented = true;
        },
      });
    }
    if (type !== "focus" && this.parent?.fire(type, press) === true) {
      prevented = true;
    }
    return prevented;
  }

  focus(options?: unknown): void {
    this.focuses.push(options);
    this.page.activeElement = this;
    this.page.focused = true;
    this.fire("focus");
  }

  scrollIntoView(options: unknown): void {
    this.scrolls.push(options);
  }

  getBoundingClientRect(): { top: number; bottom: number } {
    return this.box;
  }
}

export class FakeDocument {
  activeElement: FakeElement | null = null;
  /** False while the keyboard is somewhere else, such as the editor. */
  focused = false;
  scrollY = 0;
  readonly main = new FakeElement("main", this);

  hasFocus(): boolean {
    return this.focused;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  getElementById(id: string): FakeElement | null {
    return id === "panel" ? this.main : null;
  }
}

export class FakeWindow {
  innerHeight = 100;
  private readonly listeners: ((event: { data: unknown }) => void)[] = [];

  constructor(private readonly page: FakeDocument) {}

  get isListening(): boolean {
    return this.listeners.length > 0;
  }

  get scrollY(): number {
    return this.page.scrollY;
  }

  scrollTo(_x: number, y: number): void {
    this.page.scrollY = y;
  }

  addEventListener(
    type: string,
    listener: (event: { data: unknown }) => void,
  ): void {
    if (type === "message") {
      this.listeners.push(listener);
    }
  }

  send(data: unknown): void {
    for (const listener of this.listeners) {
      listener({ data });
    }
  }
}
