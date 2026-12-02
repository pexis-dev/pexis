// What apps install: the core API. The default plugins are in pexis/plugins,
// the Node server in pexis/node. Everything is pinned to one version, so the
// parts always match. The admin and the data layer stay opt-in, as their own
// @pexis/* packages.

export * from '@pexis/core';
