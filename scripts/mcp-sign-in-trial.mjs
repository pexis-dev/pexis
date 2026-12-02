// A local site for trying a real MCP client's sign-in (PEX-41): MCP that
// needs sign-in, oauthServer() that accepts any client publishing its
// metadata at a public client_id URL, and a test sign-in that signs you in
// as a test user with one click. Prints each request's method and path (never
// query values, codes or tokens), and says so if the client tries a sign-in
// method Pexis does not offer.
//
//   npm run build && node scripts/mcp-sign-in-trial.mjs
//   claude mcp add --transport http pexis-trial http://localhost:3995/pexis/mcp
//   then, in an interactive Claude Code session: /mcp, pick pexis-trial, authenticate
//
// Test only: anyone who can reach the port can sign in as the test user.

import { oauthServer } from '@pexis/auth/server';
import { createApp, defineAction, definePlugin, field } from '@pexis/core';
import { mcp } from '@pexis/mcp';
import { serve } from '@pexis/node';
import { publicFetch } from '@pexis/node/public-fetch';
import { sessions } from '@pexis/sessions';

const port = Number(process.env.PORT ?? 3995);
const origin = `http://localhost:${port}`;

const log = definePlugin({
  name: 'trial-log',
  setup(api) {
    api.use(async (ctx, next) => {
      const res = await next();
      const keys = [...ctx.url.searchParams.keys()];
      console.log(`${ctx.request.method} ${ctx.url.pathname}${keys.length ? ` (${keys.join(', ')})` : ''} -> ${res.status}`);
      if (/register/.test(ctx.url.pathname)) console.log('  The client tried dynamic client registration. Pexis accepts clients by client_id metadata URL (CIMD) only.');
      return res;
    });
  },
});

const testSignIn = definePlugin({
  name: 'trial-sign-in',
  setup(api) {
    // Stands in for @pexis/auth's sign-in page, which the consent page sends you to.
    api.route('GET', '/auth/sign-in', (ctx) => {
      ctx.session.signIn({ id: 'trial-user', email: 'trial@example.com' });
      const back = ctx.url.searchParams.get('returnTo') ?? '/';
      return new Response(null, { status: 303, headers: { location: back.startsWith('/') && !back.startsWith('//') ? back : '/' } });
    });
  },
});

const whoAmI = defineAction({
  name: 'who_am_i',
  title: 'Who am I',
  description: 'Says which person this client is signed in as.',
  risk: 'read',
  permission: (ctx) => ctx.user !== null,
  input: {},
  run: (_input, ctx) => ({ message: `Signed in as ${ctx.user?.id}.` }),
});
const note = defineAction({
  name: 'leave_note',
  title: 'Leave a note',
  description: 'Leaves a short note. Needs the actions:write scope.',
  risk: 'write',
  permission: (ctx) => ctx.user !== null,
  input: { text: field.text({ label: 'Note', max: 100 }) },
  run: ({ text }, ctx) => ({ message: `Noted for ${ctx.user?.id}: ${text.length} characters.` }),
});

const app = createApp({
  origin,
  actions: [whoAmI, note],
  plugins: [
    log,
    sessions(),
    testSignIn,
    oauthServer({ loadUser: (id) => (id === 'trial-user' ? { id, email: 'trial@example.com' } : null), clients: 'any', fetchMetadata: publicFetch }),
    mcp({ name: 'Pexis sign-in trial', signIn: 'required' }),
  ],
});

serve(app, { port }).on('listening', () => console.log(`MCP sign-in trial at ${origin}/pexis/mcp`));
