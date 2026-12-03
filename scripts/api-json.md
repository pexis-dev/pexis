# api.json: the reference data each package ships

`scripts/api-json.mjs` writes `api.json` at the root of every documented package (see `DOCUMENTED` in the script), from the package's declaration files and their doc comments. The public site renders one page per export from it. `npm run build` writes it; a test fails when it is out of date, or when a public export or member of a documented package has no comment.

## Doc comments

Every public export (everything reachable from a `package.json` `exports` entry) and every member of its public interfaces, option objects and component props has a `/** ... */` comment. The first sentence is the summary; the rest is Markdown. Tags:

- `@param name text` for a function's parameters. End it with `Default: value.` to give the default.
- `@returns text` for what a function returns.
- `@default value` on an optional property.
- `@example`, one or more: an optional title line, then a fenced code block.
- `@see` a name or a URL.
- `@experimental` for an API still being designed, and `@category plugins` for one meant for plugins and adapters (the groups in `packages/core/API.md`). Everything else is stable.
- `@deprecated text`.

## Format, version 1

```jsonc
{
  "format": 1,
  "package": "@pexis/core",
  "version": "0.1.3",
  "entries": [
    { "import": "@pexis/core", "exports": [ /* Export */ ] }
  ]
}
```

Export:

```jsonc
{
  "name": "defineAction",
  "kind": "function",           // function | component | constant | class | interface | type
  "stability": "stable",        // stable | plugins | experimental
  "deprecated": null,           // or the message
  "summary": "Declares an action once: ...",   // first sentence, plain text
  "description": "Markdown, the rest of the comment",
  "signatures": [               // functions and components; one per overload
    {
      "text": "defineAction<F extends Fields>(def: ActionDefinition<F>): Action<F>",
      "parameters": [ /* Member */ ],
      "returns": { "type": "Action<F>", "description": "Markdown or null" }
    }
  ],
  "type": "string",             // constants and type aliases: the declared type text
  "members": [ /* Member */ ],  // interfaces, classes, object types, namespaces
  "examples": [ { "title": "Optional title", "code": "..." } ],
  "see": ["ActionDefinition"],
  "references": ["Action", "ActionDefinition", "Fields"]  // exported names of any Pexis package used in its types
}
```

Member (a parameter, property or method):

```jsonc
{
  "name": "def",
  "type": "ActionDefinition<F>",  // as written in the declaration
  "required": true,
  "default": null,                // from @default, or "Default: ..." at the end of a @param
  "description": "Markdown",
  "stability": "stable",
  "deprecated": null,
  "members": [ /* Member */ ]     // only for an inline object type
}
```

Fields may be added to format 1 later (for plugins: what they add, the state they keep, the environment variables they read). Readers ignore fields they do not know. A change that removes or changes a field is format 2.

An interface that extends others also has `"extends": ["ActionDefinition<F>"]`, the types as written; their exported names are in `references`. Its `members` are only the ones it declares itself; the inherited ones are on the parent type's page. (Added 3 December 2026, within format 1.)
