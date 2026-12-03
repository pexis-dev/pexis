// A moderation queue: content waiting for the site's staff to approve or
// reject it, such as reviews or comments. Built from parts that already
// exist, so it adds no new way to change anything:
// - the decisions are two staffAction()s, so they are people only, need a
//   signed-in member of the staff list, and are recorded in the audit log
//   (the item's id, never its content);
// - the queue is a page on the site, shown only to staff, with a plain form
//   per decision, so it works without JavaScript;
// - the admin, which stays read-only, shows how many items wait and links to
//   the page.
// Waiting content was written by visitors, so it is shown inside
// <Untrusted>, and never in the admin.

import { definePage, definePlugin, field, html, invalid, notFound, Untrusted, type Context, type Markup, type Plugin } from '@pexis/core';
import { isStaff, staffAction } from './staff.js';

/** One item waiting in a moderation queue, from the app's pending(). */
export interface ModerationItem {
  /** The item's id in the app's own store. Short: with the queue's name, at most 200 characters. */
  id: string;
  /** What staff judge: usually the text as written, which is escaped. Shown inside <Untrusted>. */
  content: string | Markup;
  /**
   * A line about the item, written by the app, such as "Review 12, of Leek
   * soup, 2 December". Never visitor-written text (a name, a subject): that
   * belongs in content. Escaped.
   */
  about?: string;
}

/**
 * What moderationQueue() takes: the queue's name and page, and how to read and
 * decide its items in the app's own store.
 *
 * @experimental
 */
export interface ModerationQueueDefinition {
  /** Names the queue's actions (`<name>_approve`, `<name>_reject`): lowercase letters, digits and underscores. */
  name: string;
  /** The page's heading, such as "Reviews waiting". */
  title: string;
  /** The site page where staff moderate, such as "/staff/reviews". */
  path: string;
  /** Items waiting, oldest first, at most limit of them. */
  pending(ctx: Context, limit: number): Promise<ModerationItem[]>;
  /**
   * Publishes the item. Return false if it is not waiting any more (another
   * staff member decided it first): make the change conditional on the item
   * still waiting, so two decisions cannot both apply.
   */
  approve(id: string, ctx: Context): Promise<boolean>;
  /** Rejects the item; prefer hiding it to deleting it. Return false as for approve. */
  reject(id: string, ctx: Context): Promise<boolean>;
}

const PAGE_SIZE = 50;

/**
 * A moderation queue as a plugin: the approve and reject staff actions, the
 * staff page at `path`, and a count in the admin. Needs admin({ staff, audit })
 * and sign-in with @pexis/auth.
 *
 * The staff page shows up to 50 items, oldest first; anyone not on the staff
 * list gets a "not found" page. The admin shows only how many items wait,
 * never what visitors wrote.
 *
 * @param def The queue's name, title and page, and how to read and decide items.
 * @experimental
 * @example
 * ```ts
 * moderationQueue({
 *   name: 'reviews',
 *   title: 'Reviews waiting',
 *   path: '/staff/reviews',
 *   pending: (ctx, limit) => reviews.waiting(limit),
 *   approve: (id) => reviews.publish(id),
 *   reject: (id) => reviews.hide(id),
 * });
 * ```
 */
export function moderationQueue(def: ModerationQueueDefinition): Plugin {
  if (!/^[a-z][a-z0-9_]{0,40}$/.test(def.name)) throw new Error(`moderationQueue: "${def.name}" must be lowercase letters, digits and underscores, at most 41.`);
  if (!def.path.startsWith('/') || def.path.includes(':') || def.path.includes('*')) throw new Error(`moderationQueue("${def.name}"): path must be a fixed path such as "/staff/reviews".`);
  // The audit record is "<name>:<id>", at most 200 characters.
  const maxId = 200 - def.name.length - 1;
  const fits = (id: string) => typeof id === 'string' && id.length > 0 && id.length <= maxId && [...id].length === id.length;
  const input = { item: field.text({ label: 'Item', max: maxId }) };
  const gone = { item: 'Someone has already decided this item, or it no longer exists.' };
  const approve = staffAction({
    name: `${def.name}_approve`,
    title: 'Approve',
    description: `Publishes an item waiting in the "${def.title}" queue.`,
    risk: 'write',
    input,
    record: ({ item }) => `${def.name}:${item}`,
    run: async ({ item }, ctx) => ((await def.approve(item, ctx)) ? { message: 'Approved.' } : invalid(gone)),
  });
  const reject = staffAction({
    name: `${def.name}_reject`,
    title: 'Reject',
    description: `Rejects an item waiting in the "${def.title}" queue.`,
    risk: 'write',
    input,
    record: ({ item }) => `${def.name}:${item}`,
    run: async ({ item }, ctx) => ((await def.reject(item, ctx)) ? { message: 'Rejected.' } : invalid(gone)),
  });

  // The buttons are described by the item's line, so each is told apart without repeating it in its name.
  const decision = (actionName: string, id: string, label: string, describedBy: string) =>
    html`<form method="post" action="/actions/${actionName}"><input type="hidden" name="item" value="${id}"><button type="submit" aria-describedby="${describedBy}">${label}</button></form>`;

  return definePlugin({
    name: `moderation-${def.name}`,
    setup(api) {
      api.action(approve);
      api.action(reject);
      api.page(definePage({
        path: def.path,
        // Not for search engines, the sitemap or the checks: only staff see it.
        index: false,
        async load(ctx) {
          // Anyone else is told there is no such page.
          if (!isStaff(ctx)) return notFound();
          const items = await def.pending(ctx, PAGE_SIZE + 1);
          const usable = items.filter((item) => fits(item.id));
          if (usable.length < items.length) console.error(`[pexis] moderationQueue("${def.name}"): ${items.length - usable.length} item ids are longer than ${maxId} characters or not plain text, and are left out. Use shorter ids.`);
          return usable;
        },
        head: { title: def.title, description: `Items waiting for staff to approve or reject.` },
        render({ data }) {
          const items = (data as ModerationItem[]).slice(0, PAGE_SIZE);
          const more = (data as ModerationItem[]).length > PAGE_SIZE;
          if (items.length === 0) return html`<h1>${def.title}</h1><p>Nothing is waiting.</p>`;
          return html`<h1>${def.title}</h1>
            <p>${more ? `The oldest ${PAGE_SIZE} waiting. Decide these to see more.` : `${items.length} waiting, oldest first.`}</p>
            <ol>
              ${items.map((item, i) => {
                const line = `${def.name}-item-${i + 1}`;
                return html`<li>
                  <p id="${line}">${item.about ?? `Item ${i + 1}`}</p>
                  ${Untrusted({ as: 'blockquote', children: item.content })}
                  ${decision(approve.name, item.id, 'Approve', line)}
                  ${decision(reject.name, item.id, 'Reject', line)}
                </li>`;
              })}
            </ol>`;
        },
      }));
      api.adminPanel({
        path: `moderation-${def.name.replaceAll('_', '-')}`,
        title: def.title,
        async render(ctx) {
          // Only a count: the admin never shows what visitors wrote.
          const waiting = (await def.pending(ctx, 100)).length;
          return html`<p>${waiting === 100 ? 'At least 100' : String(waiting)} ${waiting === 1 ? 'item is' : 'items are'} waiting.</p>
            <p>Staff decide them on the site, signed in: <a href="${def.path}">${def.path}</a>.</p>`;
        },
      });
    },
  });
}
