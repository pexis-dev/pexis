import { css, type Child } from '@pexis/core';

// A component: a plain function of props that returns markup. No hooks, no state.
const box = css`
  border-left: 4px solid #1b3a5c;
  padding: 0.25rem 1rem;
  margin: 1.5rem 0;
  h2 { margin-top: 0.5rem; }
`;

export function Callout({ title, children }: { title: string; children?: Child }) {
  return (
    <section class={box}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}
