export interface Post {
  title: string;
  body: string;
}

const posts: Record<string, Post> = {
  'hello-world': { title: 'Hello, world', body: 'The first post on this site, written to show file-based routing with a parameter.' },
};

export const findPost = (slug: string): Post | undefined => posts[slug];
export const postSlugs = (): string[] => Object.keys(posts);
