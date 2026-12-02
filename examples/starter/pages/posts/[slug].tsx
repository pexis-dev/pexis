import { definePage, notFound } from '@pexis/core';

const posts: Record<string, { title: string; body: string }> = {
  'hello-world': { title: 'Hello, world', body: 'The first post on this site, written to show file-based routing with a parameter.' },
};

export default definePage({
  load: ({ params }) => posts[params.slug ?? ''] ?? notFound(),
  head: (post) => ({ title: post.title, description: post.body, structuredData: { '@type': 'BlogPosting', headline: post.title } }),
  render: ({ data: post }) => (
    <article>
      <h1>{post.title}</h1>
      <p>{post.body}</p>
    </article>
  ),
  entries: () => Object.keys(posts).map((slug) => ({ slug })),
});
