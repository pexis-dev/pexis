// @pexis/auth/server: the site as an OAuth authorization server, so MCP
// clients can sign in as a person. Experimental; built in steps (see
// ARCHITECTURE.md, MCP sign-in).

export { hashSecret, memoryOAuthStore, newSecret, type CodeDetails, type OAuthGrant, type OAuthStore, type SecretKind, type StoredSecret, type Use } from './store.js';
export {
  checkRedirectUri,
  ClientError,
  clientIdUrl,
  clientLoader,
  isLoopback,
  redirectAllowed,
  webMetadataFetch,
  type ClientLoader,
  type ClientLoaderOptions,
  type ClientMetadata,
  type MetadataFetch,
  type MetadataResponse,
} from './client.js';
export { bearerToken, CLAUDE_CLIENTS, oauthServer, SCOPES, type OAuthEvent, type OAuthPageClasses, type OAuthServerOptions, type Scope } from './plugin.js';
