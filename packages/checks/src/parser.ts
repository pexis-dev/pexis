// The HTML parser the checks read pages with. In a module of its own because
// it needs Node.js: package.json's "imports" gives Cloudflare Workers
// parser.workerd.ts instead, so an app with the admin can be bundled for them.

import { Window } from 'happy-dom';

/** Parses pages as a crawler that does not run JavaScript sees them. */
export interface PageParser {
  parse(html: string): Document;
  close(): Promise<void>;
}

export function openParser(origin: string): PageParser {
  const window = new Window({
    url: origin,
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
    },
  });
  return {
    parse: (html) => new window.DOMParser().parseFromString(html, 'text/html') as unknown as Document,
    close: () => window.happyDOM.close(),
  };
}
