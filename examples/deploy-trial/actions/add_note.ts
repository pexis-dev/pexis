import { defineAction, field, invalid } from '@pexis/core';
import { addNote } from '../lib/notes.js';

// A write that persists, to show the database works on this host. Public
// because this is a test site; a real site would check who is writing.
export default defineAction({
  name: 'add_note',
  title: 'Add a note',
  description: 'Saves a short note. Fails when this deployment has no database.',
  risk: 'write',
  public: true,
  input: { text: field.text({ label: 'Note', min: 1, max: 200 }) },
  async run({ text }, ctx) {
    if (!ctx.db) return invalid({ text: 'This deployment has no database, so notes are not saved.' });
    await addNote(ctx.db, text);
    return { message: 'Saved.' };
  },
});
