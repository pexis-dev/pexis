// The Workers runtime's own module, for type-checking outside Cloudflare.
declare module 'cloudflare:workers' {
  export const env: Record<string, unknown>;
}
