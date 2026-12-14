// The HTML parser the checks read pages with. In a module of its own because
// it needs Node.js: package.json's "imports" gives Cloudflare Workers
// parser.workerd.ts instead, so an app with the admin can be bundled for them.
// Loaded when the checks run, not with the module: it is most of what an app
// with the admin would load, and only the admin's Checks page uses it.

/** Parses pages as a crawler that does not run JavaScript sees them. */
export interface PageParser {
  parse(html: string): Document;
  close(): Promise<void>;
}

export async function openParser(origin: string): Promise<PageParser> {
  const { Window } = await import('happy-dom');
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
