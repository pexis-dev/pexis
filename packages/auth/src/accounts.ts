// Where password accounts live. The interface is small on purpose, so an app
// can point it at its own users table instead of the one @pexis/data keeps.

/**
 * A person who signs in with an email address and a password.
 */
export interface Account {
  /** A stable id, unique in the app. It becomes the signed-in user's id. */
  id: string;
  /** The email address they sign in with, trimmed and lowercased. Unique. */
  email: string;
  /** Their display name, if they gave one. */
  name?: string;
  /** Whether they proved they receive mail at the address, such as by a reset link. */
  emailVerified: boolean;
  /** The password's hash, from hashPassword(): `scrypt$N$r$p$salt$hash`. Never the password. */
  passwordHash: string;
  /** Two-factor sign-in, once they turn it on; null or missing when off. */
  twoFactor?: TwoFactorState | null;
  /** When the account was made, in ms since the epoch. */
  createdAt: number;
}

/** An account's two-factor settings. */
export interface TwoFactorState {
  /** The TOTP secret, encrypted with the app's key (AES-256-GCM). */
  secret: string;
  /** The last 30-second step a code was accepted for, so no code works twice. */
  lastUsedStep: number;
  /** SHA-256 hashes of the unused recovery codes. */
  recoveryCodes: string[];
  /** When it was turned on, in ms since the epoch. */
  enabledAt: number;
}

/**
 * Where password accounts and reset tokens are kept: memoryAccountStore() for
 * one server, accountStore(db) from @pexis/data, or your own over your users table.
 */
export interface AccountStore {
  /** The account with this email (already trimmed and lowercased), or undefined. */
  byEmail(email: string): Promise<Account | undefined>;
  /** The account with this id, or undefined. */
  get(id: string): Promise<Account | undefined>;
  /**
   * Adds an account and returns it as stored, or null, adding nothing, when
   * its email is taken. A store that gives accounts its own ids (a numeric
   * users.id, say) returns the account with that id in place of the one
   * suggested: the person is signed in with the id returned here.
   */
  create(account: Account): Promise<Account | null>;
  /** Changes some of an account's fields. */
  update(id: string, patch: Partial<Pick<Account, 'passwordHash' | 'twoFactor' | 'name' | 'emailVerified'>>): Promise<void>;
  /**
   * Changes some of an account's fields only if the stored account is still
   * the one read (`read`, as get() returned it), in one atomic step: true when
   * this call made the change, false when the account changed in between or
   * is gone. Used where a value may be used only once, such as a two-factor
   * code, so of two requests at once exactly one wins.
   */
  updateIfUnchanged(id: string, read: Account, patch: Partial<Pick<Account, 'passwordHash' | 'twoFactor' | 'name' | 'emailVerified'>>): Promise<boolean>;
  /** Keeps a reset token's hash for an account until expiresAt (ms since the epoch). */
  saveResetToken(tokenHash: string, accountId: string, expiresAt: number): Promise<void>;
  /** Uses a reset token once: returns its account id and deletes it, or undefined when it is unknown or expired. */
  useResetToken(tokenHash: string, now: number): Promise<string | undefined>;
  /** Deletes every reset and set-password token of an account, once its password is set or changed. */
  deleteResetTokens(accountId: string): Promise<void>;
}

/**
 * Whether two copies of an account hold the same values, whatever order their
 * keys are in and however they were built (fields set to undefined count as
 * absent). This is the comparison `updateIfUnchanged()` makes between the
 * stored account and the one read, so a custom `AccountStore` over its own
 * table matches Pexis's stores exactly. Compare the account as read from your
 * table, then make the update conditional on the row being unchanged (for
 * example `UPDATE … WHERE id = ? AND version = ?`), so the check and the write
 * are one step.
 *
 * @param a The account as stored now.
 * @param b The account as read earlier, such as the `read` given to `updateIfUnchanged()`.
 * @experimental
 */
export function sameAccount(a: Account, b: Account): boolean {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
              .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
          )
        : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * Keeps accounts in this process's memory: for development and tests. They
 * are lost on restart, so production uses accountStore(db) from @pexis/data
 * or the app's own store.
 */
export function memoryAccountStore(): AccountStore {
  const accounts = new Map<string, Account>();
  const tokens = new Map<string, { accountId: string; expiresAt: number }>();
  const copy = (a: Account | undefined) => (a ? structuredClone(a) : undefined);
  return {
    async byEmail(email) {
      return copy([...accounts.values()].find((a) => a.email === email));
    },
    async get(id) {
      return copy(accounts.get(id));
    },
    async create(account) {
      if ([...accounts.values()].some((a) => a.email === account.email) || accounts.has(account.id)) return null;
      accounts.set(account.id, structuredClone(account));
      return structuredClone(account);
    },
    async update(id, patch) {
      const current = accounts.get(id);
      if (current) accounts.set(id, { ...current, ...structuredClone(patch) });
    },
    async updateIfUnchanged(id, read, patch) {
      const current = accounts.get(id);
      if (!current || !sameAccount(current, read)) return false;
      accounts.set(id, { ...current, ...structuredClone(patch) });
      return true;
    },
    async saveResetToken(tokenHash, accountId, expiresAt) {
      tokens.set(tokenHash, { accountId, expiresAt });
    },
    async useResetToken(tokenHash, now) {
      const found = tokens.get(tokenHash);
      tokens.delete(tokenHash);
      return found && found.expiresAt > now ? found.accountId : undefined;
    },
    async deleteResetTokens(accountId) {
      for (const [hash, token] of tokens) if (token.accountId === accountId) tokens.delete(hash);
    },
  };
}

/** An email address as accounts store it: trimmed and lowercased. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// The HTML definition of a valid email address, as type="email" checks it.
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
/** Whether text is an email address, by the same rule browsers use. */
export function isEmail(text: string): boolean {
  return text.length <= 254 && EMAIL.test(text);
}
