// The default plugins. Each is still added to an app by hand: nothing here
// turns itself on.

export { markdown } from '@pexis/markdown';
export { siteFiles, type ContentSignals, type SiteFilesOptions } from '@pexis/site-files';
export { openapi, type OpenApiOptions } from '@pexis/openapi';
export { sessions, signedIn, signedInWithin, memoryStore, type Session, type SessionOptions, type SessionStore, type User } from '@pexis/sessions';
export { devtools, type DevtoolsOptions } from '@pexis/devtools';
