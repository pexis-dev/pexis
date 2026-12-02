// A controller: pages and actions as methods on a class. Files in controllers/
// are found by the pexis command, so app.tsx never lists them. The paths come
// from @Page, under the @Controller prefix.
import { Action, actionFor, Controller, Field, Page } from '@pexis/decorators';
import { ActionForm, type Context } from '@pexis/core';

class BookingInput {
  @Field.text({ label: 'Your name', min: 1, max: 80, autocomplete: 'name' }) name!: string;
  @Field.text({ label: 'Email', format: 'email', autocomplete: 'email' }) email!: string;
  @Field.integer({ label: 'Number of guests', min: 1, max: 12 }) party_size!: number;
  @Field.choice({
    label: 'Seating',
    options: [
      { value: 'inside', label: 'Inside' },
      { value: 'terrace', label: 'Terrace' },
    ],
  })
  seating!: 'inside' | 'terrace';
}

@Controller()
class Bookings {
  private count = 0;

  @Page('/', {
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

  @Action({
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

export default Bookings;
