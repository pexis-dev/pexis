// Node, Bun and containers (Cloud Run and the like). A database only when
// DATABASE_URL is set, such as file:/tmp/trial.db or postgres://…
import { connect } from '@pexis/data/connect';
import { trialSite } from './site.js';

const url = process.env.DATABASE_URL;
export default trialSite(url ? await connect(url) : null, process.env.SITE_ORIGIN ?? 'http://localhost:3000');
