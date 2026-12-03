import { ActionForm, definePage } from '@pexis/core';
import sayHello from '../actions/say_hello.js';
import { clock } from '../components/clock.js';

export default definePage({
  head: { title: 'Deploy trial', description: 'A small Pexis site for checking that Pexis works on a host.', structuredData: { '@type': 'WebPage', name: 'Deploy trial' } },
  render: async () => (
    <>
      <h1>Deploy trial</h1>
      <p>This site checks that Pexis works on the host it is deployed to. See also <a href="/stream">a streamed page</a> and <a href="/notes">notes</a>.</p>
      <ActionForm action={sayHello} />
      <h2>Live</h2>
      {await clock.Region({ label: 'Server time' })}
    </>
  ),
});
