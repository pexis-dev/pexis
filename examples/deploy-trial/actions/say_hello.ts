import { defineAction, field } from '@pexis/core';

export default defineAction({
  name: 'say_hello',
  title: 'Say hello',
  description: 'Greets someone by name. Returns the greeting.',
  risk: 'read',
  input: { name: field.text({ label: 'Your name', min: 1, max: 80 }) },
  run: ({ name }) => ({ message: `Hello, ${name}.`, data: { greeting: `Hello, ${name}.` } }),
});
