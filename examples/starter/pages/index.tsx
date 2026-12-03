import { ActionForm, css, definePage } from '@pexis/core';
import sayHello from '../actions/say_hello.js';
import { Callout } from '../components/callout.js';

const intro = css`
  font-size: 1.125rem;
  color: #444;
`;

export default definePage({
  head: {
    title: 'Welcome',
    description: 'A new site built with Pexis: one definition for people, search engines and AI agents.',
    // Tells search engines and AI assistants what this is. Change it to describe your site.
    structuredData: { '@type': 'WebSite', name: 'My Pexis site' },
  },
  render: () => (
    <>
      <h1>Welcome</h1>
      <p class={intro}>
        This page was made with Pexis. Edit pages/index.tsx and save; pexis dev rebuilds, restarts the server and reloads this page.
      </p>
      <p>
        Every page here gets its title, description, canonical link and a Markdown version for AI readers without extra work.
      </p>
      <Callout title="An action">
        <p>This form is actions/say_hello.ts. AI agents see the same action as a tool.</p>
        <ActionForm action={sayHello} />
      </Callout>
    </>
  ),
});
