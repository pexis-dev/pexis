// Database clients parse the connection URL themselves, and some of their
// errors carry the whole URL, password included: Node's URL parser puts it on
// the error's `input`, which console.error and an uncaught startup error
// print. So a client's setup runs through withoutUrl(), and whatever it throws
// is replaced by an error that has only a fixed message. The original is not
// kept as `cause`, since printing an error prints its cause too.

/**
 * Runs a database client's setup. Any error it throws is replaced by one that
 * names the driver and the form its URL takes, never the URL itself.
 *
 * @param driver The driver's name, such as "mysql".
 * @param form The URL's form, such as "mysql://user:password@host:3306/name".
 * @param setup Creates the client.
 */
export function withoutUrl<T>(driver: string, form: string, setup: () => T): T {
  try {
    return setup();
  } catch (error) {
    // Codes such as ERR_INVALID_URL or URL_INVALID are fixed words, safe to show.
    const code = (error as { code?: unknown } | null)?.code;
    const named = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? ` (${code})` : '';
    throw new Error(
      `${driver}(): the client could not use the database URL${named}. Check it has the form ${form}, with special characters in the user name and password percent-encoded (# as %23, @ as %40, / as %2F).`,
    );
  }
}
