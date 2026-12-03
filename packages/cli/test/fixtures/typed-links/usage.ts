// Type-checked by npm run typecheck: links to pages that exist compile, and
// mistakes do not (the @ts-expect-error lines fail the build if they compile).
import { to } from './generated.ts';

export const links: string[] = [to('/'), to('/menu/:dish', { dish: 'leek-soup' }), to('/docs/*', { '*': 'guide/install' })];

// @ts-expect-error: no such page
to('/menu');
// @ts-expect-error: the parameter is missing
to('/menu/:dish');
// @ts-expect-error: the parameter has the wrong name
to('/menu/:dish', { slug: 'leek-soup' });
// @ts-expect-error: the home page takes no parameters
to('/', { dish: 'x' });
