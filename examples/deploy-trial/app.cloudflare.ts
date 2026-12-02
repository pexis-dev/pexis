// Cloudflare Workers. A database only when wrangler.toml binds D1 as DB.
import { env } from 'cloudflare:workers';
import { d1, type D1DatabaseLike } from '@pexis/data/d1';
import { trialSite } from './site.js';

const bindings = env as { DB?: D1DatabaseLike; SITE_ORIGIN?: string };
export default trialSite(bindings.DB ? d1(bindings.DB) : null, bindings.SITE_ORIGIN ?? 'http://localhost:8787');
