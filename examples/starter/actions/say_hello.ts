import { defineAction, field } from '@pexis/core';
import { greeting } from '../lib/greeting.js';

// Each file in actions/ is one action, named like the file. It becomes the
// form on the page, a tool AI agents can call, and the endpoint
// /actions/say_hello. A read like this is safe to repeat, so it is a GET form.
export default defineAction({
  name: 'say_hello',
  title: 'Say hello',
  description: 'Greets someone by name. Returns the greeting.',
  risk: 'read',
  input: { name: field.text({ label: 'Your name', min: 1, max: 80, autocomplete: 'given-name' }) },
  run: (input) => ({ message: greeting(input.name) }),
});
