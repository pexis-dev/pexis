// Files in people-only actions (PEX-120): multipart forms, size and type
// limits, contents checked against the claimed type, and never for agents.
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { renderForm } from '../src/form.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://example.com';
const received: File[] = [];
const upload = defineAction({
  name: 'add_photo',
  title: 'Add a photo',
  description: 'Adds a photo of a car.',
  risk: 'write',
  public: true,
  agents: false,
  input: { car: field.text({ label: 'Car', max: 10 }), photo: field.file({ label: 'Photo', accept: ['image/jpeg', 'image/png'], maxBytes: 1000 }) },
  run: (input) => {
    received.push(input.photo);
    return { message: `Added ${input.photo.name}.` };
  },
});
const app = createApp({ origin, actions: [upload], security: { maxBodyBytes: 2000 } });

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
function send(photo: Blob, name = 'car.jpg', extra: Record<string, string> = {}) {
  const form = new FormData();
  form.set('car', 'car1');
  form.set('photo', photo, name);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return app.fetch(new Request(`${origin}/actions/add_photo`, { method: 'POST', body: form, headers: { origin, 'sec-fetch-site': 'same-origin' } }));
}

describe('file fields', () => {
  it('renders a file input in a multipart form', () => {
    const html = renderForm(upload).value;
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toMatch(/<input type="file" id="add_photo-photo" name="photo"[^>]* required accept="image\/jpeg,image\/png">/);
  });

  it('takes a file of an allowed type and size', async () => {
    const res = await send(new Blob([JPEG], { type: 'image/jpeg' }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Added car.jpg.');
    expect(received.at(-1)!.size).toBe(JPEG.length);
  });

  it('refuses a wrong type, a file too large, contents that are not what they claim, and an empty input', async () => {
    expect(await (await send(new Blob(['hello'], { type: 'text/plain' }), 'a.txt')).text()).toContain('Photo must be one of: image/jpeg, image/png.');
    expect(await (await send(new Blob([JPEG, new Uint8Array(1200)], { type: 'image/jpeg' }))).text()).toContain('Photo must be at most 1 KB.');
    expect(await (await send(new Blob(['<svg onload=alert(1)>'], { type: 'image/png' }), 'x.png')).text()).toContain('Photo is not a PNG file.');
    expect(await (await send(new Blob([], { type: 'application/octet-stream' }), '')).text()).toContain('Photo is required.');
  });

  it('refuses a body larger than the limit plus the files allowed', async () => {
    const res = await send(new Blob([JPEG], { type: 'image/jpeg' }), 'car.jpg', { car: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
  });

  it('is only for people-only write actions', () => {
    expect(() => defineAction({ name: 'a', title: 'A', description: 'A.', risk: 'write', public: true, input: { f: field.file({ label: 'F', accept: ['image/png'], maxBytes: 10 }) }, run: () => ({ message: 'ok' }) })).toThrow(/only people-only write actions/);
    expect(() => field.file({ label: 'F', accept: ['png'], maxBytes: 10 })).toThrow(/media types/);
    expect(() => field.file({ label: 'F', accept: ['image/png'], maxBytes: 60_000_000 })).toThrow(/50 MB/);
  });

  it('refuses multipart bodies for actions without a file field', async () => {
    const other = defineAction({ name: 'note', title: 'Note', description: 'Note.', risk: 'write', public: true, agents: false, input: { text: field.text({ label: 'Text' }) }, run: () => ({ message: 'ok' }) });
    const form = new FormData();
    form.set('text', 'hi');
    const res = await createApp({ origin, actions: [other] }).fetch(new Request(`${origin}/actions/note`, { method: 'POST', body: form, headers: { origin, 'sec-fetch-site': 'same-origin' } }));
    expect(res.status).toBe(415);
  });
});

describe('several files in one field (PEX-123)', () => {
  const got: File[][] = [];
  const photos = defineAction({
    name: 'add_photos',
    title: 'Add photos',
    description: 'Adds photos of a car.',
    risk: 'write',
    public: true,
    agents: false,
    input: { photos: field.file({ label: 'Photos', accept: ['image/jpeg'], maxBytes: 1000, maxCount: 3 }) },
    run: (input) => {
      got.push(input.photos);
      return { message: `Added ${input.photos.length} photos.` };
    },
  });
  const many = createApp({ origin, actions: [photos], security: { maxBodyBytes: 1000 } });
  const sendAll = (files: [Blob, string][]) => {
    const form = new FormData();
    for (const [blob, name] of files) form.append('photos', blob, name);
    return many.fetch(new Request(`${origin}/actions/add_photos`, { method: 'POST', body: form, headers: { origin, 'sec-fetch-site': 'same-origin' } }));
  };
  const jpeg = () => new Blob([JPEG], { type: 'image/jpeg' });

  it('renders one input that takes several files', () => {
    expect(renderForm(photos).value).toMatch(/<input type="file" id="add_photos-photos" name="photos"[^>]* required multiple accept="image\/jpeg">/);
  });

  it('takes up to maxCount files as a list, the body limit growing with them', async () => {
    const res = await sendAll([[jpeg(), 'a.jpg'], [jpeg(), 'b.jpg'], [jpeg(), 'c.jpg']]);
    expect(await res.text()).toContain('Added 3 photos.');
    expect(got.at(-1)!.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
  });

  it('refuses too many files, none, and names the file that does not fit', async () => {
    expect(await (await sendAll([[jpeg(), 'a.jpg'], [jpeg(), 'b.jpg'], [jpeg(), 'c.jpg'], [jpeg(), 'd.jpg']])).text()).toContain('Photos takes at most 3 files.');
    expect(await (await sendAll([[new Blob([]), '']])).text()).toContain('Photos is required.');
    expect(await (await sendAll([[jpeg(), 'a.jpg'], [new Blob(['<svg>'], { type: 'image/jpeg' }), 'fake.jpg']])).text()).toContain('Photos: fake.jpg is not a JPEG file.');
  });

  it('checks maxCount when the field is defined', () => {
    expect(() => field.file({ label: 'P', accept: ['image/jpeg'], maxBytes: 10, maxCount: 1 })).toThrow(/from 2 to 20/);
    expect(() => field.file({ label: 'P', accept: ['image/jpeg'], maxBytes: 10, maxCount: 21 })).toThrow(/from 2 to 20/);
  });
});
