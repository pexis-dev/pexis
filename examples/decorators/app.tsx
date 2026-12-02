// The annotation style: pages and actions declared on classes. It compiles to
// exactly the same definitions as the function style.
import { action, actionFor, choice, controller, controllers, integer, page, text } from '@pexis/decorators';
import { ActionForm, createApp, type Context } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { openapi } from '@pexis/openapi';
import { siteFiles } from '@pexis/site-files';

class BookingInput {
  @text({ label: 'Your name', min: 1, max: 80, autocomplete: 'name' }) name!: string;
  @text({ label: 'Email', format: 'email', autocomplete: 'email' }) email!: string;
  @integer({ label: 'Number of guests', min: 1, max: 12 }) party_size!: number;
  @choice({
    label: 'Seating',
    options: [
      { value: 'inside', label: 'Inside' },
      { value: 'terrace', label: 'Terrace' },
    ],
  })
  seating!: 'inside' | 'terrace';
}

@controller()
class Bookings {
  private count = 0;

  @page('/', {
    head: {
      title: 'Book a table at Lumen',
      description: 'Reserve a table at Lumen, a demo restaurant written with Pexis decorators.',
      structuredData: { '@type': 'Restaurant', name: 'Lumen', acceptsReservations: true },
    },
  })
  home() {
    return (
      <>
        <h1>Lumen</h1>
        <p>This site is written with decorators. Each page and action below is a method on a class, and becomes the same form, agent tool and OpenAPI operation as the function style.</p>
        <ActionForm action={actionFor(this.book)} />
      </>
    );
  }

  @action({
    name: 'book_table',
    title: 'Book a table',
    description: 'Reserves a table at Lumen. Returns a booking reference.',
    risk: 'write',
    confirm: true,
    public: true,
    input: BookingInput,
  })
  book(input: BookingInput, _ctx: Context) {
    this.count += 1;
    return { message: `Booked a table for ${input.party_size}, ${input.name}. Reference LUM-${this.count}.` };
  }
}

export default createApp({
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  plugins: [controllers(Bookings), markdown(), openapi(), siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } })],
});
