import { definePage } from '@pexis/core';

// Waits a second and a half, so a host that holds the response back until it
// is complete shows up as a late first byte.
async function Slow() {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return <p id="slow">The slow part arrived.</p>;
}

export default definePage({
  stream: true,
  head: { title: 'Streamed page', description: 'A page whose start is sent before its slow part is ready.', structuredData: { '@type': 'WebPage', name: 'Streamed page' } },
  render: () => (
    <>
      <h1>Streamed page</h1>
      <p>This paragraph is sent at once.</p>
      <Slow />
    </>
  ),
});
