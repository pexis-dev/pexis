import { definePage, notFound } from '@pexis/core';
import { findPost, postSlugs } from '../../lib/posts.js';

export default definePage({
  load: ({ params }) => findPost(params.slug ?? '') ?? notFound(),
  head: (post) => ({ title: post.title, description: post.body, structuredData: { '@type': 'BlogPosting', headline: post.title } }),
  render: ({ data: post }) => (
    <article>
      <h1>{post.title}</h1>
      <p>{post.body}</p>
    </article>
  ),
  entries: () => postSlugs().map((slug) => ({ slug })),
});
