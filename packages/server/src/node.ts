// Node adapter: turns a web-standard handler into a node:http server. Kept out
// of the core so the core runs unchanged on Bun, Deno and Workers.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Readable } from 'node:stream';

export type FetchHandler = (request: Request) => Response | Promise<Response>;

export interface ServeOptions {
  port?: number;
  hostname?: string;
}

function toRequest(req: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else if (value !== undefined) headers.set(key, value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const init: RequestInit & { duplex?: 'half' } = { method: req.method ?? 'GET', headers };
  if (hasBody) {
    init.body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
    init.duplex = 'half';
  }
  return new Request(new URL(req.url ?? '/', origin), init);
}

export function serve(handler: FetchHandler, options: ServeOptions = {}): Server {
  const port = options.port ?? 3000;
  const hostname = options.hostname ?? 'localhost';
  // A fixed origin, not the Host header, so a forged Host cannot change URLs.
  const origin = `http://${hostname}:${port}`;

  const server = createServer(async (req, res) => {
    try {
      const response = await handler(toRequest(req, origin));
      const cookies = response.headers.getSetCookie();
      response.headers.forEach((value, key) => {
        if (key !== 'set-cookie') res.setHeader(key, value);
      });
      if (cookies.length > 0) res.setHeader('set-cookie', cookies);
      res.statusCode = response.status;
      if (response.body) {
        for await (const chunk of response.body) res.write(chunk);
      }
      res.end();
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.statusCode = 500;
      res.end('Internal server error');
    }
  });

  server.listen(port, hostname);
  return server;
}
