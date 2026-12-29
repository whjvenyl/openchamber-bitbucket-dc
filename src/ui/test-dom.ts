import { Window } from 'happy-dom';

// Installs one happy-dom window on the test process so SDK UI components and
// the panel/status renderers can run under bun test.
export const testWindow = new Window({ url: 'http://localhost/' });
const globals = globalThis as unknown as Record<string, unknown>;

globals.window = testWindow;
globals.document = testWindow.document;
globals.navigator = testWindow.navigator;
globals.Node = testWindow.Node;
globals.NodeFilter = testWindow.NodeFilter;
globals.Element = testWindow.Element;
globals.HTMLElement = testWindow.HTMLElement;
globals.HTMLAnchorElement = testWindow.HTMLAnchorElement;
globals.HTMLButtonElement = testWindow.HTMLButtonElement;
globals.HTMLInputElement = testWindow.HTMLInputElement;
globals.HTMLTextAreaElement = testWindow.HTMLTextAreaElement;
globals.HTMLSelectElement = testWindow.HTMLSelectElement;
globals.HTMLStyleElement = testWindow.HTMLStyleElement;
globals.Event = testWindow.Event;
globals.MouseEvent = testWindow.MouseEvent;
globals.KeyboardEvent = testWindow.KeyboardEvent;
globals.getComputedStyle = testWindow.getComputedStyle.bind(testWindow);
globals.requestAnimationFrame = (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0);
globals.cancelAnimationFrame = (handle: number) => clearTimeout(handle);
globals.ResizeObserver = testWindow.ResizeObserver;
globals.CSS = {
  escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`),
};

export const resetTestDocument = () => {
  testWindow.document.body.innerHTML = '';
  testWindow.document.head.innerHTML = '';
};
