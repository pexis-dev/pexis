// Sign-in with an email address and a password, with optional or required
// two-factor codes. These are the plugin's own pages and routes, never
// actions: actions are offered to agents, and agents are never handed
// passwords.
//
// What is stored: a scrypt hash of each password, the TOTP secret encrypted
// with AES-256-GCM under the app's key, SHA-256 hashes of recovery codes and
// reset tokens. What is never stored or logged: passwords, codes, tokens.

import { BodyError, definePage, notFound, rateLimiter, readBodyText, redirect, type Context, type PluginApi } from '@pexis/core';
import { endSessions, randomToken, sha256, signedInWithin, type User } from '@pexis/sessions';
import { isEmail, normalizeEmail, type Account, type AccountStore, type TwoFactorState } from './accounts.js';
import { hashPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, passwordProblem, verifyDecoy, verifyPassword } from './password.js';
import { matchTotp, newRecoveryCodes, newTotpSecret, openSecret, otpauthUrl, recoveryCodeHash, sealSecret, secretKey } from './totp.js';

/** What `auth({ passwords })` takes: sign-in with an email address and a password. */
export interface PasswordOptions {
  /** Where accounts are kept: memoryAccountStore() for development, accountStore(db) from @pexis/data, or your own over your users table. */
  store: AccountStore;
  /**
   * Whether anyone can create an account at /auth/sign-up. False when accounts
   * are made another way, such as by staff.
   *
   * @default true
   */
  signUp?: boolean;
  /**
   * Sends a password-reset link your own way. Without it, the link goes by
   * email through @pexis/mail when that plugin is installed; with neither,
   * there is no "Forgot your password?". The link works once, for one hour.
   * Errors are logged without the address or the link.
   */
  sendResetLink?: (account: Pick<Account, 'id' | 'email' | 'name'>, link: string, ctx: Context) => void | Promise<void>;
  /** Two-factor codes from an authenticator app. Off when not given. */
  twoFactor?: TwoFactorOptions;
}

/** Two-factor sign-in with codes from an authenticator app (TOTP). */
export interface TwoFactorOptions {
  /**
   * The key that encrypts each person's TOTP secret: 32 random bytes in
   * base64, from the environment (`openssl rand -base64 32`). Never in source
   * code. Changing it turns off two-factor for everyone who set it up.
   */
  key: string;
  /**
   * Who must use two-factor: true for everyone, or a function of the user,
   * such as staff only. Anyone else may turn it on themselves.
   *
   * @default false
   */
  required?: boolean | ((user: User) => boolean);
}

/** Every 30 seconds an attacker could try 10^6 codes; these limits keep guessing hopeless. */
const LIMITS = {
  signInPerClient: { limit: 20, windowSeconds: 15 * 60 },
  signInPerAccount: { limit: 8, windowSeconds: 15 * 60 },
  codesPerAccount: { limit: 6, windowSeconds: 15 * 60 },
  resetPerClient: { limit: 5, windowSeconds: 60 * 60 },
  signUpPerClient: { limit: 10, windowSeconds: 60 * 60 },
};
const STEP_MS = 10 * 60 * 1000;
const RESET_MS = 60 * 60 * 1000;
/** Starts set-password tokens, which the app hands out, as opposed to reset tokens sent by email. */
const SET_PREFIX = 's.';
const MAX_FORM_BYTES = 8_192;
const SECOND = 'pexis.auth.second-factor';
const SETUP = 'pexis.auth.two-factor-setup';
const CODES = 'pexis.auth.recovery-codes';

interface Pending {
  accountId: string;
  returnTo: string;
  until: number;
  /**
   * For a step after the password: which password it was, as a short hash of
   * its hash. A reset in between ends the step, as it ends sessions.
   */
  password?: string;
}
interface PendingSetup extends Pending {
  secret: string;
  /** Required two-factor during sign-in: the person is signed in once it is set up. */
  signInAfter: boolean;
}

export const ERRORS: Record<string, string> = {
  invalid: "That email and password don't match an account.",
  limited: 'Too many tries. Wait a few minutes and try again.',
  taken: 'An account already uses that email. Sign in instead, or reset your password.',
  email: 'Enter your email address, such as name@example.com.',
  short: `Use at least ${MIN_PASSWORD_LENGTH} characters. A few unrelated words make a strong password.`,
  long: `Use at most ${MAX_PASSWORD_LENGTH} characters.`,
  same: 'Your password cannot be your email address.',
  code: "That code didn't work. Check the code in your authenticator app, or use a recovery code.",
  'reset-expired': 'That link has expired or was already used. Ask for a new one.',
  'step-expired': 'That took too long. Sign in again.',
  current: "That isn't your current password.",
  required: 'Two-factor sign-in is required for your account, so it cannot be turned off.',
};
export const NOTICES: Record<string, string> = {
  'reset-sent': 'If an account uses that email, we sent it a link to reset the password. The link works for one hour.',
  'reset-done': 'Your password is changed. Sign in with it.',
  'password-set': 'Your password is saved. Sign in with it.',
  changed: 'Your password is changed.',
  'two-factor-on': 'Two-factor sign-in is on.',
  'two-factor-off': 'Two-factor sign-in is off.',
};

const problemCode = (password: string, email = ''): string | null => {
  const problem = passwordProblem(password, email);
  if (!problem) return null;
  return [...password].length < MIN_PASSWORD_LENGTH ? 'short' : [...password].length > MAX_PASSWORD_LENGTH ? 'long' : 'same';
};

const see = (location: string, extra: Record<string, string> = {}) =>
  new Response(null, { status: 303, headers: { location, 'cache-control': 'no-store', ...extra } });

const toUser = (a: Account): User => ({ id: a.id, email: a.email, emailVerified: a.emailVerified, provider: 'password', ...(a.name ? { name: a.name } : {}) });

/** Reads a small form body; null when it is too large or not a form. */
async function readForm(ctx: Context): Promise<Record<string, string> | null> {
  const type = (ctx.request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return null;
  try {
    const params = new URLSearchParams(await readBodyText(ctx.request, MAX_FORM_BYTES));
    const out: Record<string, string> = {};
    for (const [k, v] of params) if (!Object.hasOwn(out, k)) out[k] = v;
    return out;
  } catch (error) {
    if (error instanceof BodyError) return null;
    throw error;
  }
}

/** Names the account's current password without revealing anything about it. */
const passwordMark = async (account: Account): Promise<string> => (await sha256(`pexis-step:${account.passwordHash}`)).slice(0, 32);

/** Whether two-factor applies to this user: they turned it on, or the app requires it of them. */
function requiredFor(options: PasswordOptions, user: User): boolean {
  const required = options.twoFactor?.required;
  return Boolean(options.twoFactor) && (required === true || (typeof required === 'function' && required(user)));
}

/** A field with its label and, when there is one, its hint: the same markup as an action's form, so app styles apply alike. */
function Field({ id, label, hint, ...input }: { id: string; label: string; hint?: string; name: string; type: 'email' | 'password' | 'text'; autocomplete: string; required?: boolean; minlength?: number; maxlength?: number; inputmode?: string; value?: string }) {
  return (
    <div class="px-field">
      <label for={id}>{label}</label>
      {hint ? (
        <p id={`${id}-hint`} class="px-hint">
          {hint}
        </p>
      ) : null}
      <input id={id} {...input} {...(hint ? { 'aria-describedby': `${id}-hint` } : {})} />
    </div>
  );
}

/** The email-and-password form on the sign-in page. */
export function PasswordSignIn({ basePath, returnTo, signUp, forgot }: { basePath: string; returnTo: string; signUp: boolean; forgot: boolean }) {
  return (
    <section aria-labelledby="px-password-heading">
      <h2 id="px-password-heading">With your email and password</h2>
      <form method="post" action={`${basePath}/password/sign-in`}>
        <input type="hidden" name="returnTo" value={returnTo} />
        <Field id="px-email" label="Email" name="email" type="email" autocomplete="username" required maxlength={254} />
        <Field id="px-password" label="Password" name="password" type="password" autocomplete="current-password" required maxlength={MAX_PASSWORD_LENGTH} />
        <button type="submit">Sign in</button>
      </form>
      {forgot ? (
        <p>
          <a href={`${basePath}/password/forgot`}>Forgot your password?</a>
        </p>
      ) : null}
      {signUp ? (
        <p>
          New here? <a href={`${basePath}/sign-up?returnTo=${encodeURIComponent(returnTo)}`}>Create an account</a>
        </p>
      ) : null}
    </section>
  );
}

/** Adds the password pages and routes to the auth plugin. */
export function passwordRoutes(api: PluginApi, options: PasswordOptions, basePath: string, safeReturnTo: (value: string | null | undefined) => string): PasswordLinks {
  const store = options.store;
  const origin = api.config.origin;
  const issuer = new URL(origin).hostname;
  const key = options.twoFactor ? secretKey(options.twoFactor.key) : null;
  // A bad key should fail at startup, not on someone's first sign-in.
  key?.catch((error) => console.error('[pexis]', (error as Error).message));
  const limits = Object.fromEntries(Object.entries(LIMITS).map(([name, rule]) => [name, rateLimiter(rule)])) as Record<keyof typeof LIMITS, ReturnType<typeof rateLimiter>>;
  // Per-account limits are keyed by a hash of the email, never the email itself.
  const accountKey = async (email: string) => `account-${(await sha256(email)).slice(0, 32)}`;
  const tooMany = (location: string) => see(`${location}${location.includes('?') ? '&' : '?'}error=limited`);
  const signUpAllowed = options.signUp !== false;

  /** After the password: the second factor, its setup, or straight in. */
  async function afterPassword(ctx: Context, account: Account, returnTo: string): Promise<Response> {
    const user = toUser(account);
    if (options.twoFactor && account.twoFactor) {
      ctx.session.set(SECOND, { accountId: account.id, returnTo, until: Date.now() + STEP_MS, password: await passwordMark(account) } satisfies Pending);
      return see(`${basePath}/two-factor`);
    }
    if (requiredFor(options, user)) {
      ctx.session.set(SETUP, { accountId: account.id, returnTo, until: Date.now() + STEP_MS, secret: newTotpSecret(), signInAfter: true, password: await passwordMark(account) } satisfies PendingSetup);
      return see(`${basePath}/two-factor/setup`);
    }
    ctx.session.signIn(user);
    return see(returnTo);
  }

  api.route('POST', `${basePath}/password/sign-in`, async (ctx) => {
    const form = await readForm(ctx);
    if (!form) return new Response('Send the sign-in form.', { status: 400 });
    const returnTo = safeReturnTo(form.returnTo);
    const back = `${basePath}/sign-in?returnTo=${encodeURIComponent(returnTo)}`;
    const email = normalizeEmail(form.email ?? '');
    const password = form.password ?? '';
    if (!(await limits.signInPerClient.hit(ctx.clientAddress, 'password')).allowed) return tooMany(back);
    // Per account, only wrong passwords count: someone else's tries must not
    // lock out a person who knows their password. Checked before the password,
    // so a locked account learns nothing from more guesses.
    const perAccount = await accountKey(email);
    if (!(await limits.signInPerAccount.check(perAccount, 'password')).allowed) return tooMany(back);
    const wrong = async () => {
      await limits.signInPerAccount.hit(perAccount, 'password');
      return see(`${back}&error=invalid`);
    };
    if (!isEmail(email) || !password || [...password].length > MAX_PASSWORD_LENGTH) return wrong();
    const account = await store.byEmail(email);
    if (!account) {
      await verifyDecoy(password);
      return wrong();
    }
    const { ok, rehash } = await verifyPassword(password, account.passwordHash);
    if (!ok) return wrong();
    // Stored with an older, cheaper cost: the password is at hand, so store a stronger hash now.
    if (rehash) await store.update(account.id, { passwordHash: await hashPassword(password) });
    return afterPassword(ctx, account, returnTo);
  });

  if (signUpAllowed) {
    api.route('POST', `${basePath}/password/sign-up`, async (ctx) => {
      const form = await readForm(ctx);
      if (!form) return new Response('Send the sign-up form.', { status: 400 });
      const returnTo = safeReturnTo(form.returnTo);
      const back = `${basePath}/sign-up?returnTo=${encodeURIComponent(returnTo)}`;
      if (!(await limits.signUpPerClient.hit(ctx.clientAddress, 'sign-up')).allowed) return tooMany(back);
      const email = normalizeEmail(form.email ?? '');
      if (!isEmail(email)) return see(`${back}&error=email`);
      const password = form.password ?? '';
      const problem = problemCode(password, email);
      if (problem) return see(`${back}&error=${problem}`);
      const name = (form.name ?? '').trim().slice(0, 100);
      const created = await store.create({ id: crypto.randomUUID(), email, emailVerified: false, passwordHash: await hashPassword(password), createdAt: Date.now(), ...(name ? { name } : {}) });
      if (!created) return see(`${back}&error=taken`);
      return afterPassword(ctx, created, returnTo);
    });
    api.page(
      definePage({
        path: `${basePath}/sign-up`,
        index: false,
        load: (ctx) => ({ returnTo: safeReturnTo(ctx.url.searchParams.get('returnTo')), error: ERRORS[ctx.url.searchParams.get('error') ?? ''] ?? null }),
        head: { title: 'Create an account', description: 'Create an account with your email and a password.' },
        render: ({ data }) => (
          <>
            <h1>Create an account</h1>
            {data.error ? <p role="alert">{data.error}</p> : null}
            <form method="post" action={`${basePath}/password/sign-up`}>
              <input type="hidden" name="returnTo" value={data.returnTo} />
              <Field id="px-name" label="Your name (optional)" name="name" type="text" autocomplete="name" maxlength={100} />
              <Field id="px-email" label="Email" name="email" type="email" autocomplete="email" required maxlength={254} />
              <Field id="px-password" label="Password" hint={`At least ${MIN_PASSWORD_LENGTH} characters. A few unrelated words make a strong password.`} name="password" type="password" autocomplete="new-password" required minlength={MIN_PASSWORD_LENGTH} maxlength={MAX_PASSWORD_LENGTH} />
              <button type="submit">Create account</button>
            </form>
            <p>
              Already have an account? <a href={`${basePath}/sign-in?returnTo=${encodeURIComponent(data.returnTo)}`}>Sign in</a>
            </p>
          </>
        ),
      }),
    );
  }

  /**
   * After a password is set or changed: no older link may set it again, and
   * whoever was signed in with the old one (someone who made the account
   * first with this address, say) is signed out everywhere.
   */
  async function passwordChanged(ctx: Context, accountId: string, keepCurrent: boolean): Promise<void> {
    await store.deleteResetTokens(accountId);
    await endSessions(ctx, accountId, { keepCurrent });
  }

  // --- Reset and set-password links -----------------------------------------------------
  //
  // One page and one route serve both: a reset link someone asked for by
  // email, and a link the app made for someone to choose a password (an
  // invitation). Set-password tokens start with "s." and leave the account's
  // emailVerified alone: handing over a link proves nothing about the address.
  // The prefix is part of what is hashed, so it cannot be added or removed.

  const outgoing = (ctx: Context) => (ctx as { mail?: Mailer }).mail;
  const canSendReset = (ctx: Context) => Boolean(options.sendResetLink || outgoing(ctx));

  api.page(
    definePage({
      path: `${basePath}/password/forgot`,
      index: false,
      load: (ctx) => {
        if (!canSendReset(ctx)) return notFound();
        return { error: ERRORS[ctx.url.searchParams.get('error') ?? ''] ?? null, notice: NOTICES[ctx.url.searchParams.get('notice') ?? ''] ?? null };
      },
      head: { title: 'Reset your password', description: 'Get a link to choose a new password.' },
      render: ({ data }) => (
        <>
          <h1>Reset your password</h1>
          {data.error ? <p role="alert">{data.error}</p> : null}
          {data.notice ? <p role="status">{data.notice}</p> : null}
          <form method="post" action={`${basePath}/password/send-reset`} px-agent="exclude">
            <Field id="px-email" label="Email" name="email" type="email" autocomplete="email" required maxlength={254} />
            <button type="submit">Send me a link</button>
          </form>
        </>
      ),
    }),
  );
  api.route('POST', `${basePath}/password/send-reset`, async (ctx) => {
    if (!canSendReset(ctx)) return new Response('Not found', { status: 404 });
    const form = await readForm(ctx);
    if (!form) return new Response('Send the reset form.', { status: 400 });
    const back = `${basePath}/password/forgot`;
    if (!(await limits.resetPerClient.hit(ctx.clientAddress, 'reset')).allowed) return tooMany(back);
    const email = normalizeEmail(form.email ?? '');
    // On Workers, the lookup and the send happen after the answer, so it takes
    // as long whether or not the account exists. Elsewhere the answer waits for
    // them: Node keeps no promise to finish work after a response, and Lambda
    // freezes the process, so the link could be lost. Sign-up already says
    // whether an address has an account, so the timing hides little there.
    const work = (async () => {
      const account = isEmail(email) ? await store.byEmail(email) : undefined;
      if (!account) return;
      const token = randomToken();
      await store.saveResetToken(await sha256(token), account.id, Date.now() + RESET_MS);
      const link = `${origin}${basePath}/password/reset?token=${token}`;
      if (options.sendResetLink) await options.sendResetLink({ id: account.id, email: account.email, ...(account.name ? { name: account.name } : {}) }, link, ctx);
      else await outgoing(ctx)!.send(resetEmail(issuer, account.email, link));
    })().catch((error: unknown) => {
      // A MailError's message has no address or link in it; anything else is named only.
      console.error('[pexis] Sending a password-reset link failed:', error instanceof Error && error.name === 'MailError' ? error.message : error instanceof Error ? error.name : 'error');
    });
    const waitUntil = (ctx as { cloudflare?: { waitUntil?: (promise: Promise<unknown>) => void } }).cloudflare?.waitUntil;
    if (waitUntil) waitUntil(work);
    else await work;
    // The same answer either way, so the page does not say who has an account.
    return see(`${back}?notice=reset-sent`);
  });
  api.page(
    definePage({
      path: `${basePath}/password/reset`,
      index: false,
      load: (ctx) => {
        // The token is in the address: never pass it on to another site.
        ctx.response.headers.set('referrer-policy', 'no-referrer');
        ctx.response.headers.set('cache-control', 'no-store');
        const token = ctx.url.searchParams.get('token') ?? '';
        return { token, choosing: token.startsWith(SET_PREFIX), error: ERRORS[ctx.url.searchParams.get('error') ?? ''] ?? null };
      },
      head: { title: 'Choose a password', description: 'Choose a password for your account.' },
      render: ({ data }) => (
        <>
          <h1>{data.choosing ? 'Choose your password' : 'Choose a new password'}</h1>
          {data.error ? <p role="alert">{data.error}</p> : null}
          <form method="post" action={`${basePath}/password/save`}>
            <input type="hidden" name="token" value={data.token} />
            <Field id="px-password" label={data.choosing ? 'Password' : 'New password'} hint={`At least ${MIN_PASSWORD_LENGTH} characters. A few unrelated words make a strong password.`} name="password" type="password" autocomplete="new-password" required minlength={MIN_PASSWORD_LENGTH} maxlength={MAX_PASSWORD_LENGTH} />
            <button type="submit">Save my password</button>
          </form>
        </>
      ),
    }),
  );
  api.route('POST', `${basePath}/password/save`, async (ctx) => {
    const form = await readForm(ctx);
    if (!form) return new Response('Send the password form.', { status: 400 });
    const token = form.token ?? '';
    const password = form.password ?? '';
    // Checked before the token is used, so a mistake does not use up the link.
    const problem = problemCode(password);
    // The token stays in the form's next copy only through the address, so send it back there.
    if (problem) return see(`${basePath}/password/reset?token=${encodeURIComponent(token)}&error=${problem}`, { 'referrer-policy': 'no-referrer' });
    const accountId = token ? await store.useResetToken(await sha256(token), Date.now()) : undefined;
    const account = accountId ? await store.get(accountId) : undefined;
    if (!account) return see(`${basePath}/${canSendReset(ctx) ? 'password/forgot' : 'sign-in'}?error=reset-expired`);
    // An emailed reset link proves the address; a link the app handed over does not.
    const proved = !token.startsWith(SET_PREFIX);
    await store.update(account.id, { passwordHash: await hashPassword(password), ...(proved ? { emailVerified: true } : {}) });
    await passwordChanged(ctx, account.id, false);
    return see(`${basePath}/sign-in?notice=${proved ? 'reset-done' : 'password-set'}`);
  });

  // --- Two-factor ----------------------------------------------------------------------

  if (options.twoFactor && key) {
    const pendingOf = <T extends Pending>(ctx: Context, name: string): T | null => {
      const value = ctx.session.get<T>(name);
      return value && value.until > Date.now() ? value : null;
    };

    /**
     * Uses a code from the authenticator app or a recovery code, once: the
     * account changes only if nobody changed it since it was read, so of two
     * requests with one code, one wins and the other is refused. The account
     * as it now is, or null when the code is refused.
     */
    async function useCode(account: Account, input: string): Promise<Account | null> {
      const state = account.twoFactor;
      const code = input.trim();
      if (!state || !code) return null;
      let next: TwoFactorState | null = null;
      if (/^\d[\d\s]{5,6}$/.test(code)) {
        const step = await matchTotp(await openSecret(await key!, state.secret, account.id), code, state.lastUsedStep);
        if (step !== null) next = { ...state, lastUsedStep: step };
      } else {
        const hash = await recoveryCodeHash(code);
        if (state.recoveryCodes.includes(hash)) next = { ...state, recoveryCodes: state.recoveryCodes.filter((h) => h !== hash) };
      }
      if (!next || !(await store.updateIfUnchanged(account.id, account, { twoFactor: next }))) return null;
      return { ...account, twoFactor: next };
    }

    api.page(
      definePage({
        path: `${basePath}/two-factor`,
        index: false,
        load: (ctx) => ({ pending: Boolean(pendingOf(ctx, SECOND)), error: ERRORS[ctx.url.searchParams.get('error') ?? ''] ?? null }),
        head: { title: 'Enter your code', description: 'Enter the code from your authenticator app.' },
        render: ({ data }) => (
          <>
            <h1>Enter your code</h1>
            {data.error ? <p role="alert">{data.error}</p> : null}
            {data.pending ? (
              <form method="post" action={`${basePath}/two-factor/verify`} px-agent="exclude">
                <Field id="px-code" label="Code" hint="The 6-digit code from your authenticator app, or one of your recovery codes." name="code" type="text" autocomplete="one-time-code" inputmode="numeric" required maxlength={20} />
                <button type="submit">Continue</button>
              </form>
            ) : (
              <p>
                <a href={`${basePath}/sign-in`}>Sign in</a> first.
              </p>
            )}
          </>
        ),
      }),
    );

    api.route('POST', `${basePath}/two-factor/verify`, async (ctx) => {
      const form = await readForm(ctx);
      if (!form) return new Response('Send the code form.', { status: 400 });
      const pending = pendingOf<Pending>(ctx, SECOND);
      if (!pending) return see(`${basePath}/sign-in?error=step-expired`);
      if (!(await limits.codesPerAccount.hit(`account-${pending.accountId.replace(/[^A-Za-z0-9-]/g, '')}`, 'code')).allowed) return tooMany(`${basePath}/two-factor`);
      const account = await store.get(pending.accountId);
      if (!account?.twoFactor || pending.password !== (await passwordMark(account))) return see(`${basePath}/sign-in?error=step-expired`);
      if (!(await useCode(account, form.code ?? ''))) return see(`${basePath}/two-factor?error=code`);
      ctx.session.delete(SECOND);
      ctx.session.signIn(toUser(account));
      return see(pending.returnTo);
    });

    api.page(
      definePage({
        path: `${basePath}/two-factor/setup`,
        index: false,
        load: async (ctx) => {
          ctx.response.headers.set('cache-control', 'no-store');
          let setup = pendingOf<PendingSetup>(ctx, SETUP);
          const fresh = !setup;
          // A signed-in person turning it on themselves.
          if (!setup && ctx.user?.provider === 'password') {
            setup = { accountId: ctx.user.id, returnTo: `${basePath}/account`, until: Date.now() + STEP_MS, secret: newTotpSecret(), signInAfter: false };
          }
          const account = setup ? await store.get(setup.accountId) : undefined;
          // Replacing two-factor that is already on needs a recent sign-in,
          // before a new secret is even shown, and a current code to confirm.
          const replacing = Boolean(account?.twoFactor);
          if (setup && replacing && !setup.signInAfter && !signedInWithin(ctx, 300)) {
            return redirect(`${basePath}/sign-in?fresh=1&returnTo=${encodeURIComponent(`${basePath}/two-factor/setup`)}`);
          }
          if (setup && fresh) ctx.session.set(SETUP, setup);
          return {
            secret: setup?.secret ?? null,
            link: setup && account ? otpauthUrl(setup.secret, issuer, account.email) : null,
            required: Boolean(setup?.signInAfter),
            replacing,
            error: ERRORS[ctx.url.searchParams.get('error') ?? ''] ?? null,
          };
        },
        head: { title: 'Set up two-factor sign-in', description: 'Add this site to your authenticator app.' },
        render: ({ data }) => (
          <>
            <h1>Set up two-factor sign-in</h1>
            {data.error ? <p role="alert">{data.error}</p> : null}
            {data.secret && data.link ? (
              <>
                {data.required ? <p>Your account needs a code from an authenticator app each time you sign in. Set it up now to finish signing in.</p> : null}
                <ol>
                  <li>
                    Open your authenticator app (such as 1Password, Google Authenticator or Microsoft Authenticator) and add an account. On this device, you can{' '}
                    <a href={data.link}>open the setup link</a>.
                  </li>
                  <li>
                    Or type this setup key: <code>{data.secret.match(/.{1,4}/g)!.join(' ')}</code>
                  </li>
                  <li>Enter the 6-digit code the app shows.</li>
                </ol>
                <form method="post" action={`${basePath}/two-factor/confirm`} px-agent="exclude">
                  {data.replacing ? (
                    <Field id="px-current-code" label="Code from your current authenticator app" hint="Two-factor sign-in is already on. To replace it, enter a code from the app you use now, or one of your recovery codes." name="current" type="text" autocomplete="one-time-code" required maxlength={20} />
                  ) : null}
                  <Field id="px-code" label={data.replacing ? 'Code from the new setup' : 'Code'} name="code" type="text" autocomplete="one-time-code" inputmode="numeric" required maxlength={7} />
                  <button type="submit">Turn on two-factor sign-in</button>
                </form>
              </>
            ) : (
              <p>
                <a href={`${basePath}/sign-in`}>Sign in</a> first.
              </p>
            )}
          </>
        ),
      }),
    );

    api.route('POST', `${basePath}/two-factor/confirm`, async (ctx) => {
      const form = await readForm(ctx);
      if (!form) return new Response('Send the code form.', { status: 400 });
      const setup = pendingOf<PendingSetup>(ctx, SETUP);
      if (!setup) return see(`${basePath}/sign-in?error=step-expired`);
      // Turning it on for someone else's account is never possible: a signed-in
      // person's setup is always for their own account.
      if (!setup.signInAfter && ctx.user?.id !== setup.accountId) return see(`${basePath}/sign-in?error=step-expired`);
      if (!(await limits.codesPerAccount.hit(`account-${setup.accountId.replace(/[^A-Za-z0-9-]/g, '')}`, 'code')).allowed) return tooMany(`${basePath}/two-factor/setup`);
      const step = await matchTotp(setup.secret, form.code ?? '', -1);
      if (step === null) return see(`${basePath}/two-factor/setup?error=code`);
      let account = await store.get(setup.accountId);
      if (!account || (setup.signInAfter && setup.password !== (await passwordMark(account)))) return see(`${basePath}/sign-in?error=step-expired`);
      if (account.twoFactor) {
        // Already on: only its owner, signed in just now and holding a current
        // code, may replace it. An old session alone never can.
        if (setup.signInAfter) return see(`${basePath}/sign-in?error=step-expired`);
        if (!signedInWithin(ctx, 300)) return see(`${basePath}/sign-in?fresh=1&returnTo=${encodeURIComponent(`${basePath}/two-factor/setup`)}`);
        const used = await useCode(account, form.current ?? '');
        if (!used) return see(`${basePath}/two-factor/setup?error=code`);
        account = used;
      }
      const codes = newRecoveryCodes();
      const twoFactor: TwoFactorState = { secret: await sealSecret(await key, setup.secret, account.id), lastUsedStep: step, recoveryCodes: await Promise.all(codes.map(recoveryCodeHash)), enabledAt: Date.now() };
      // Only over the state just read, so two setups at once cannot both win.
      if (!(await store.updateIfUnchanged(account.id, account, { twoFactor }))) return see(`${basePath}/two-factor/setup?error=code`);
      ctx.session.delete(SETUP);
      // Sessions signed in before this change end; this one stays.
      await endSessions(ctx, account.id, { keepCurrent: true });
      if (setup.signInAfter) ctx.session.signIn(toUser(account));
      ctx.session.set(CODES, { codes, returnTo: setup.returnTo });
      return see(`${basePath}/two-factor/recovery-codes`);
    });

    api.page(
      definePage({
        path: `${basePath}/two-factor/recovery-codes`,
        index: false,
        load: (ctx) => {
          ctx.response.headers.set('cache-control', 'no-store');
          // Shown once: they are gone from the session after this page.
          const shown = ctx.session.get<{ codes: string[]; returnTo: string }>(CODES) ?? null;
          ctx.session.delete(CODES);
          return shown;
        },
        head: { title: 'Your recovery codes', description: 'Keep these codes somewhere safe.' },
        render: ({ data }) =>
          data ? (
            <>
              <h1>Your recovery codes</h1>
              <p role="status">{NOTICES['two-factor-on']}</p>
              <p>If you lose your phone, each of these codes signs you in once instead of a code from the app. Save them now, in a password manager or on paper: this page shows them only once.</p>
              <ul>
                {data.codes.map((c) => (
                  <li>
                    <code>{c}</code>
                  </li>
                ))}
              </ul>
              <p>
                <a href={data.returnTo}>I saved my codes</a>
              </p>
            </>
          ) : (
            <>
              <h1>Your recovery codes</h1>
              <p>These codes were already shown. To get new ones, turn two-factor sign-in off and on again.</p>
            </>
          ),
      }),
    );

    api.route('POST', `${basePath}/two-factor/turn-off`, async (ctx) => {
      if (!ctx.user || ctx.user.provider !== 'password') return see(`${basePath}/sign-in`);
      // Turning a protection off needs a recent sign-in, not only an old session.
      if (!signedInWithin(ctx, 300)) return see(`${basePath}/sign-in?fresh=1&returnTo=${encodeURIComponent(`${basePath}/account`)}`);
      if (requiredFor(options, ctx.user)) return see(`${basePath}/account?error=required`);
      await store.update(ctx.user.id, { twoFactor: null });
      await endSessions(ctx, ctx.user.id, { keepCurrent: true });
      return see(`${basePath}/account?notice=two-factor-off`);
    });
  }

  // --- The person's own account page -------------------------------------------------------

  api.route('POST', `${basePath}/password/change`, async (ctx) => {
    const form = await readForm(ctx);
    if (!form) return new Response('Send the password form.', { status: 400 });
    if (!ctx.user || ctx.user.provider !== 'password') return see(`${basePath}/sign-in`);
    const back = `${basePath}/account`;
    if (!(await limits.signInPerAccount.hit(`account-${ctx.user.id.replace(/[^A-Za-z0-9-]/g, '')}`, 'change')).allowed) return tooMany(back);
    const account = await store.get(ctx.user.id);
    if (!account) return see(`${basePath}/sign-in`);
    if (!(await verifyPassword(form.current ?? '', account.passwordHash)).ok) return see(`${back}?error=current`);
    const problem = problemCode(form.password ?? '', account.email);
    if (problem) return see(`${back}?error=${problem}`);
    await store.update(account.id, { passwordHash: await hashPassword(form.password ?? '') });
    await passwordChanged(ctx, account.id, true);
    return see(`${back}?notice=changed`);
  });

  api.page(
    definePage({
      path: `${basePath}/account`,
      index: false,
      load: async (ctx) => {
        ctx.response.headers.set('cache-control', 'no-store');
        const account = ctx.user?.provider === 'password' ? await store.get(ctx.user.id) : undefined;
        return {
          signedIn: Boolean(ctx.user),
          provider: ctx.user?.provider ?? null,
          email: account?.email ?? null,
          twoFactor: account ? Boolean(account.twoFactor) : null,
          twoFactorOffered: Boolean(options.twoFactor),
          mustUseTwoFactor: ctx.user ? requiredFor(options, ctx.user) : false,
          error: ERRORS[ctx.url.searchParams.get('error') ?? ''] ?? null,
          notice: NOTICES[ctx.url.searchParams.get('notice') ?? ''] ?? null,
        };
      },
      head: { title: 'Sign-in and security', description: 'Your password and two-factor sign-in.' },
      render: ({ data }) => (
        <>
          <h1>Sign-in and security</h1>
          {data.error ? <p role="alert">{data.error}</p> : null}
          {data.notice ? <p role="status">{data.notice}</p> : null}
          {!data.signedIn ? (
            <p>
              <a href={`${basePath}/sign-in?returnTo=${encodeURIComponent(`${basePath}/account`)}`}>Sign in</a> to manage your account.
            </p>
          ) : !data.email ? (
            <p>You sign in with {data.provider ?? 'another provider'}, so your password and two-factor settings are kept there.</p>
          ) : (
            <>
              <section aria-labelledby="px-change-heading">
                <h2 id="px-change-heading">Change your password</h2>
                <form method="post" action={`${basePath}/password/change`}>
                  <input type="text" name="username" autocomplete="username" value={data.email} hidden readonly />
                  <Field id="px-current" label="Current password" name="current" type="password" autocomplete="current-password" required maxlength={MAX_PASSWORD_LENGTH} />
                  <Field id="px-new" label="New password" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`} name="password" type="password" autocomplete="new-password" required minlength={MIN_PASSWORD_LENGTH} maxlength={MAX_PASSWORD_LENGTH} />
                  <button type="submit">Change password</button>
                </form>
              </section>
              {data.twoFactorOffered ? (
                <section aria-labelledby="px-two-factor-heading">
                  <h2 id="px-two-factor-heading">Two-factor sign-in</h2>
                  {data.twoFactor ? (
                    <>
                      <p>On: signing in also needs a code from your authenticator app.</p>
                      {data.mustUseTwoFactor ? (
                        <p>Your account requires it, so it stays on.</p>
                      ) : (
                        <form method="post" action={`${basePath}/two-factor/turn-off`} px-agent="exclude">
                          <button type="submit">Turn off two-factor sign-in</button>
                        </form>
                      )}
                    </>
                  ) : (
                    <>
                      <p>Off. With it on, signing in also needs a code from an authenticator app on your phone, so a stolen password is not enough.</p>
                      <p>
                        <a href={`${basePath}/two-factor/setup`}>Turn on two-factor sign-in</a>
                      </p>
                    </>
                  )}
                </section>
              ) : null}
            </>
          )}
          {data.signedIn ? (
            <form method="post" action={`${basePath}/sign-out`}>
              <button type="submit">Sign out</button>
            </form>
          ) : null}
        </>
      ),
    }),
  );

  return {
    async passwordLink(accountId, options = {}) {
      const hours = options.hours ?? 72;
      if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new Error('passwordLink(): hours must be a whole number from 1 to 168.');
      if (!(await store.get(accountId))) throw new Error('passwordLink(): no account has that id.');
      const token = SET_PREFIX + randomToken();
      await store.saveResetToken(await sha256(token), accountId, Date.now() + hours * 3_600_000);
      return `${origin}${basePath}/password/reset?token=${token}`;
    },
  };
}

/** What passwordRoutes() gives back to auth(): links the app can hand to people. */
export interface PasswordLinks {
  passwordLink(accountId: string, options?: { hours?: number }): Promise<string>;
}

/** The part of @pexis/mail's ctx.mail this plugin uses, so it needs no dependency on it. */
interface Mailer {
  send(email: { to: string; subject: string; text: string }): Promise<void>;
}

function resetEmail(site: string, to: string, link: string) {
  return {
    to,
    subject: `Reset your password for ${site}`,
    text: `Someone asked to reset the password for your account at ${site}.\n\nTo choose a new password, open this link within an hour. It works once:\n\n${link}\n\nIf you did not ask for this, ignore this email. Your password stays the same.\n`,
  };
}
