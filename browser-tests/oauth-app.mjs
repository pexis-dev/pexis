// A small site with oauthServer() for the browser tests: consent is a real
// page in a real browser, and its redirect to the app must get past the
// page's own Content Security Policy (form-action applies to the redirect
// after a form post). Test-only: signing in is a link that signs in user u1.
// Run by playwright.config.ts after npm run build.

import { createServer } from 'node:http';
import { oauthServer } from '@pexis/auth/server';
import { defineLive, live } from '@pexis/client/live';
import { ActionForm, createApp, css, defineAction, definePage, definePlugin, field, globalCss, html, Later, Region } from '@pexis/core';
import { FragmentToken, fragmentTokens, inPlace } from '@pexis/client/plugin';
import { models, text } from '@pexis/models';
import { serve } from '@pexis/node';
import { sessions } from '@pexis/sessions';

const port = Number(process.env.PORT ?? 3932);
const origin = `http://localhost:${port}`;
export const CLIENT = 'https://client.example.com/oauth/meta.json';
const redirectUris = ['http://127.0.0.1:4556/callback'];

// The client's metadata document, without the network.
const fetchMetadata = async (url) => ({
  status: 200,
  headers: new Headers({ 'content-type': 'application/json' }),
  body: new TextEncoder().encode(JSON.stringify({ client_id: url.href, client_name: 'Browser test client', redirect_uris: redirectUris })),
});

const signIn = definePlugin({
  name: 'test-sign-in',
  setup(api) {
    // Stands in for @pexis/auth's sign-in page, which requireUser() sends people to.
    api.route('GET', '/auth/sign-in', (ctx) => {
      ctx.session.signIn({ id: 'u1', email: 'ada@example.com' });
      const back = ctx.url.searchParams.get('returnTo') ?? '/';
      return new Response(null, { status: 303, headers: { location: back.startsWith('/') && !back.startsWith('//') ? back : '/' } });
    });
    // A person whose sessions end after 8 seconds idle, for the idle warning.
    api.route('GET', '/test/sign-in-briefly', (ctx) => {
      ctx.session.signIn({ id: 'brief', email: 'brief@example.com' });
      return new Response(null, { status: 303, headers: { location: '/post' } });
    });
  },
});

// An emailed link with its token in the fragment (PEX-150): the action sees
// the token, and the person lands on a page with no token in its address.
const verifyEmail = defineAction({
  name: 'verify_email',
  title: 'Verify email',
  description: 'Checks the token from an emailed link.',
  risk: 'write',
  public: true,
  agents: false,
  input: { token: field.text({ label: 'Token', hidden: true, max: 100 }) },
  run: ({ token }) => (token === 'good-token' ? { message: 'Your email is verified.', link: { href: '/post', text: 'Continue' }, redirect: true } : { message: 'That link has expired.', link: { href: '/post', text: 'Continue' }, redirect: true }),
});
const verifyPage = definePage({
  path: '/verify',
  head: { title: 'Verify your email', description: 'Finishes an emailed link.' },
  render: async () => html`<h1>Verify your email</h1>${await FragmentToken({ action: verifyEmail, field: 'token', children: html`<p>Turn on JavaScript and open the link again.</p>` })}`,
});

// A streamed page with a section that comes late (PEX-157).
async function slowStatus() {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return html`<p>All services are up.</p>`;
}
const laterPage = definePage({
  path: '/later',
  stream: true,
  head: { title: 'Later', description: 'A section that comes late.' },
  render: async () => html`<h1>Home</h1>${await Later({ as: 'section', 'aria-label': 'Status', fallback: html`<p>Checking the status…</p>`, children: slowStatus() })}<p>Your products</p>`,
});

// A live region for the browser tests: a counter that goes up on each update.
let ticks = 0;
const counter = defineLive({ name: 'counter', every: 5, render: () => html`<p>Updates: ${ticks++}</p>` });
const livePage = definePage({ path: '/live', head: { title: 'Live', description: 'A live region.' }, render: async () => html`<h1>Live</h1>${await counter.Region({ label: 'Counter' })}` });
// A live region inside a part of the page that updates in place (PEX-81): it
// must keep updating after an in-place submission replaces it.
const touch = defineAction({ name: 'touch', title: 'Touch', description: 'Does nothing.', risk: 'write', public: true, input: {}, run: () => ({ message: 'Touched.' }) });
const liveInPlace = definePage({
  path: '/live-in-place',
  head: { title: 'Live in place', description: 'A live region in a region.' },
  render: async () => html`<h1>Live in place</h1>${Region({ id: 'box', children: [await counter.Region({ label: 'Counter' }), ActionForm({ action: touch, target: 'box' })] })}`,
});

// A result that sends the person to its link (PEX-126): a plain form goes
// there and the page shows the message; a form sent in place stays, with the
// link in the message.
const postIt = defineAction({
  name: 'post_it',
  title: 'Post it for me',
  description: 'Opens the browser page.',
  risk: 'write',
  public: true,
  input: {},
  run: () => ({ message: 'Your browser is ready.', link: { href: '/browser?id=7', text: 'Open your browser' }, redirect: true }),
});
const postPage = definePage({ path: '/post', head: { title: 'Post', description: 'Post a listing.' }, render: () => html`<h1>Post</h1>${Region({ id: 'post', children: ActionForm({ action: postIt, target: 'post' }) })}${ActionForm({ action: postIt, submitLabel: 'Post and open it' })}` });
// Goes on to another origin, the demo at 3931 (PEX-148).
const connectElsewhere = defineAction({
  name: 'connect_elsewhere',
  title: 'Connect elsewhere',
  description: 'Finishes on another site.',
  risk: 'write',
  public: true,
  input: {},
  run: () => ({ message: 'Finish there.', link: { href: 'http://localhost:3931/?from=connect', text: 'Finish on the other site', external: true }, redirect: true }),
});
const connectPage = definePage({ path: '/connect', head: { title: 'Connect', description: 'Connect another site.' }, render: () => html`<h1>Connect</h1>${ActionForm({ action: connectElsewhere })}` });
const browserPage = definePage({ path: '/browser', head: { title: 'Browser', description: 'Your browser.' }, render: () => html`<h1>Your browser</h1>` });

// A long grid of cards that update in place, one form each, as a listings
// page has: the message goes into the card that was used, so pressing a
// button far down the page does not move the person back to the top.
const saveListing = defineAction({
  name: 'save_listing',
  title: 'Save listing',
  description: 'Saves a listing to your shortlist.',
  risk: 'write',
  public: true,
  input: { listing: field.integer({ label: 'Listing', min: 1, max: 12, hidden: true }) },
  run: ({ listing }) => ({ message: `Saved listing ${listing} to your shortlist.` }),
});
const listings = Array.from({ length: 12 }, (_, i) => i + 1);
const cardsPage = definePage({
  path: '/cards',
  head: { title: 'Listings', description: 'A long grid of listings.' },
  render: () =>
    html`<h1>Listings</h1>${Region({
      id: 'cards',
      children: listings.map((n) => html`<article aria-labelledby="listing-${n}"><h2 id="listing-${n}">Listing ${n}</h2><p>Three bedrooms, near the station.</p>${ActionForm({ action: saveListing, target: 'cards', idPrefix: `card-${n}`, values: { listing: n }, submitLabel: `Save listing ${n}` })}</article>`),
    })}`,
});

// Cards whose Shortlist button becomes "Move back to new" once used: the form
// that was sent is gone from the new markup while the next card still has
// one. Each test run names its own board (?board=), so runs never share state.
const shortlisted = new Set();
const board = field.text({ label: 'Board', max: 40, hidden: true });
const shortlistDeal = defineAction({
  name: 'shortlist_deal',
  title: 'Shortlist',
  description: 'Adds a deal to the shortlist.',
  risk: 'write',
  public: true,
  input: { board, listing: field.integer({ label: 'Listing', min: 1, max: 3, hidden: true }) },
  run: ({ board, listing }) => {
    shortlisted.add(`${board}:${listing}`);
    return { message: `Shortlisted deal ${listing}.` };
  },
});
const moveBack = defineAction({
  name: 'move_back',
  title: 'Move back to new',
  description: 'Takes a deal off the shortlist.',
  risk: 'write',
  public: true,
  input: { board, listing: field.integer({ label: 'Listing', min: 1, max: 3, hidden: true }) },
  run: ({ board, listing }) => {
    shortlisted.delete(`${board}:${listing}`);
    return { message: `Moved deal ${listing} back.` };
  },
});
const dealsPage = definePage({
  path: '/deals',
  head: { title: 'Deals', description: 'Deals to shortlist.' },
  render: ({ ctx }) => {
    const id = ctx.url.searchParams.get('board') ?? 'none';
    return html`<h1>Deals</h1>${Region({
      id: 'deals',
      children: [1, 2, 3].map((n) => {
        const values = { board: id, listing: n };
        const form = shortlisted.has(`${id}:${n}`)
          ? ActionForm({ action: moveBack, target: 'deals', idPrefix: `back-${n}`, values, submitLabel: `Move deal ${n} back` })
          : ActionForm({ action: shortlistDeal, target: 'deals', idPrefix: `deal-${n}`, values, submitLabel: `Shortlist deal ${n}` });
        return html`<article aria-labelledby="deal-${n}-name"><h2 id="deal-${n}-name">Deal ${n}</h2>${form}</article>`;
      }),
    })}`;
  },
});

// A list that is empty when the page loads, so the page has no rules for its
// rows' class until the first row arrives in place (or in a live region).
// Each test run names its own board (?board=).
const rowStyle = css`color: rgb(102, 51, 153); border-left: 4px solid rgb(102, 51, 153);`;
const firstRows = new Map();
const addRow = defineAction({
  name: 'add_first_row',
  title: 'Add a row',
  description: 'Adds a row to a list.',
  risk: 'write',
  public: true,
  input: { board: field.text({ label: 'Board', max: 40, hidden: true }), title: field.text({ label: 'Row title', max: 40 }) },
  run: ({ board, title }) => {
    firstRows.set(board, [...(firstRows.get(board) ?? []), title]);
    return { message: `Added ${title}.` };
  },
});
const firstRowPage = definePage({
  path: '/first-row',
  head: { title: 'First row', description: 'A list that starts empty.' },
  render: ({ ctx }) => {
    const board = ctx.url.searchParams.get('board') ?? 'none';
    const rows = firstRows.get(board) ?? [];
    return html`<h1>First row</h1>${Region({ id: 'rows', children: [html`<ul>${rows.map((t) => html`<li class="${rowStyle}">${t}</li>`)}</ul>`, ActionForm({ action: addRow, target: 'rows', values: { board } })] })}`;
  },
});
// A live region that is empty in the page and shows a styled row from its
// first update on.
const liveRenders = new Map();
const news = defineLive({
  name: 'first-news',
  every: 5,
  render: (_ctx, params) => {
    const n = liveRenders.get(params.board) ?? 0;
    liveRenders.set(params.board, n + 1);
    return n === 0 ? null : html`<p class="${rowStyle}">News ${n}</p>`;
  },
});
const firstLivePage = definePage({
  path: '/first-live',
  head: { title: 'First live', description: 'A live region that starts empty.' },
  render: async ({ ctx }) => html`<h1>First live</h1>${await news.Region({ label: 'News', params: { board: ctx.url.searchParams.get('board') ?? 'none' } })}`,
});

// A live region holding menus the person opens: the same for the first
// update, then changed, so a refresh that changed nothing must leave them be,
// and one that did must keep them open.
const menuRenders = new Map();
const menus = defineLive({
  name: 'menus',
  every: 5,
  render: (_ctx, params) => {
    const n = menuRenders.get(params.board) ?? 0;
    menuRenders.set(params.board, n + 1);
    return html`<details id="filters"><summary>Filters</summary><button type="button">Apply</button></details><details><summary>Sort</summary><p>By price</p></details><p>Version ${n < 2 ? 1 : 2}</p>`;
  },
});
const menusPage = definePage({
  path: '/live-menus',
  head: { title: 'Live menus', description: 'A live region with menus.' },
  render: async ({ ctx }) => html`<h1>Live menus</h1>${await menus.Region({ label: 'Menus', params: { board: ctx.url.searchParams.get('board') ?? 'none' } })}`,
});

// An assistant whose answer shows as it is written: a model that writes in
// three pieces, through ctx.ai.answer({ onText: ctx.partial }).
const writer = {
  provider: 'test',
  model: 'writer',
  async generate(request) {
    let written = '';
    for (const piece of ['Maple Street ', '<b>has</b> the best ', 'yield.']) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      request.onText?.((written += piece));
    }
    return { text: written, usage: { inputTokens: 10, outputTokens: 10 }, incomplete: false };
  },
};
const answerStyle = css`color: rgb(0, 100, 0);`;
const conversations = new Map();
const askAssistant = defineAction({
  name: 'ask_assistant',
  title: 'Ask the assistant',
  description: 'Answers a question about the listings.',
  risk: 'write',
  public: true,
  input: { board: field.text({ label: 'Board', max: 40, hidden: true }), question: field.text({ label: 'Your question', max: 200 }) },
  run: async ({ board, question }, ctx) => {
    const reply = await ctx.ai.answer({
      task: 'assistant',
      ask: { system: 'You compare listings.', prompt: 'Answer the request.', request: question, parse: text({ max: 500 }) },
      fallback: () => 'The assistant is not available.',
      cache: false,
      onText: ctx.partial,
    });
    conversations.set(board, [...(conversations.get(board) ?? []), reply.value]);
    return { message: 'Answered.' };
  },
});
const assistantPage = definePage({
  path: '/assistant',
  head: { title: 'Assistant', description: 'Ask about the listings.' },
  render: ({ ctx }) => {
    const board = ctx.url.searchParams.get('board') ?? 'none';
    return html`<h1>Assistant</h1>${Region({ id: 'chat', children: [html`${(conversations.get(board) ?? []).map((a) => html`<p class="${answerStyle}">${a}</p>`)}`, ActionForm({ action: askAssistant, target: 'chat', values: { board } })] })}`;
  },
});

// Pushed live regions (PEX-94): a post to a board tells open pages over the
// stream. The first polls once an hour, so a post that shows within seconds
// came over the stream; the second polls every 5 seconds while it has no
// stream, for the fallback. Each test uses its own board.
const posts = new Map();
const showPosts = (_ctx, params) => html`<p>Posts: ${posts.get(params.board) ?? 0}</p>`;
const postsLive = defineLive({ name: 'posts', every: 3600, push: true, render: showPosts });
const postsFallback = defineLive({ name: 'posts-fallback', every: 5, push: true, render: showPosts });
const postToBoard = defineAction({
  name: 'post_to_board',
  title: 'Post',
  description: 'Adds a post to a board.',
  risk: 'write',
  public: true,
  input: { board },
  run: async ({ board }) => {
    posts.set(board, (posts.get(board) ?? 0) + 1);
    await Promise.all([postsLive.changed({ board }), postsFallback.changed({ board })]);
    return { message: 'Posted.' };
  },
});
const boardPage = definePage({
  path: '/board',
  head: { title: 'Board', description: 'Posts on a board.' },
  render: async ({ ctx }) => {
    const name = ctx.url.searchParams.get('board') ?? 'none';
    const region = ctx.url.searchParams.has('fallback') ? postsFallback : postsLive;
    return html`<h1>Board</h1>${await region.Region({ label: 'Posts', params: { board: name } })}${ActionForm({ action: postToBoard, values: { board: name } })}`;
  },
});

const app = createApp({
  origin,
  // Tall cards, so the grid is longer than the window.
  styles: [globalCss`article p { min-height: 12rem; }`],
  pages: [verifyPage, livePage, liveInPlace, postPage, connectPage, browserPage, cardsPage, dealsPage, firstRowPage, firstLivePage, menusPage, assistantPage, boardPage, laterPage],
  actions: [verifyEmail, touch, postIt, connectElsewhere, saveListing, shortlistDeal, moveBack, addRow, askAssistant, postToBoard],
  plugins: [fragmentTokens(), live([counter, news, menus, postsLive, postsFallback]), inPlace(), models({ large: writer }), sessions({ idleSeconds: (user) => (user?.id === 'brief' ? 8 : 7 * 86_400), idleWarning: { secondsBefore: 6 } }), oauthServer({ loadUser: (id) => (id === 'u1' ? { id, email: 'ada@example.com' } : null), clients: [CLIENT], fetchMetadata }), signIn],
});

// Trust the one hop each test's address comes through (fixtures.ts), as the
// demo server does, so rate limits count per test rather than for all of them.
const server = serve(app, { port, trustedProxies: Number(process.env.PEXIS_TRUSTED_PROXIES ?? 0) });
server.on('listening', () => console.log(`OAuth test site at ${origin}`));

// The app on the person's computer, which the consent page sends people back to.
// Also another site, trying to frame the consent page.
createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const url = new URL(req.url ?? '/', 'http://127.0.0.1:4556');
  if (url.pathname === '/frame') {
    const src = (url.searchParams.get('src') ?? '').replaceAll('"', '&quot;');
    res.end(`<!doctype html><html lang="en"><title>Other site</title><h1>Other site</h1><iframe title="consent" src="${src}"></iframe></html>`);
    return;
  }
  res.end('<!doctype html><html lang="en"><title>App</title><h1>Back in the app</h1></html>');
}).listen(4556, '127.0.0.1');
