import { defineLive } from '@pexis/client/live';

// Updates from the server every five seconds, to show live regions work on this host.
export const clock = defineLive({
  name: 'clock',
  every: 5,
  render: () => <p>Server time: {new Date().toISOString()}</p>,
});
