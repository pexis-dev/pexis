import { ActionForm, definePage } from '@pexis/core';
import addNote from '../actions/add_note.js';
import { latestNotes, type Note } from '../lib/notes.js';

export default definePage({
  head: { title: 'Notes', description: 'Notes saved in this deployment’s database, if it has one.', structuredData: { '@type': 'WebPage', name: 'Notes' } },
  load: async (ctx) => ({ hasDatabase: Boolean(ctx.db), notes: ctx.db ? await latestNotes(ctx.db) : ([] as Note[]) }),
  render: ({ data }) => (
    <>
      <h1>Notes</h1>
      <p id="database">Database: {data.hasDatabase ? 'yes' : 'no'}</p>
      {data.notes.length ? (
        <ul>
          {data.notes.map((n) => (
            <li>{n.body}</li>
          ))}
        </ul>
      ) : (
        <p>No notes yet.</p>
      )}
      <ActionForm action={addNote} />
    </>
  ),
});
