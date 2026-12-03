import { css, defineLayout } from '@pexis/core';

// The page shell every page shares. Layouts use components and lib/, never pages or actions.
const links = [{ href: '/', label: 'Home' }, { href: '/posts/hello-world', label: 'First post' }];

const nav = css`
  display: flex;
  gap: 1rem;
  padding: 1rem 1.25rem;
  a[aria-current='page'] { font-weight: 600; }
`;

export const site = defineLayout(({ children, ctx }) => (
  <>
    <header>
      <nav class={nav} aria-label="Main">
        {links.map((link) => (
          <a href={link.href} aria-current={ctx.url.pathname === link.href ? 'page' : undefined}>
            {link.label}
          </a>
        ))}
      </nav>
    </header>
    <main>{children}</main>
  </>
));
