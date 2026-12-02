# Security

Pexis is a framework other people's sites will run on, so security reports are the most useful contribution there is. Thank you.

## Reporting a vulnerability

Report it privately through GitHub: on this repository's **Security** tab, choose **Report a vulnerability**. Please do not open a public issue, pull request or discussion about it.

Include what you can:

- what the problem is and what an attacker could do with it;
- the package and the commit you tested;
- the smallest app, request or steps that show it.

We will confirm we received it, keep you updated while we work on a fix, and credit you in the advisory unless you would rather not be named. Please give us a chance to release a fix before you publish details.

## What counts

Anything that gets around a protection Pexis turns on by default is in scope:

- escaping of rendered values, and `javascript:` URL blocking;
- the Content Security Policy and its nonces;
- CSRF protection, CORS, body limits and rate limits;
- same-site redirects and host checking;
- sessions, sign-in and the admin password;
- the capability registry: running an action without its permission check, validation or approval;
- approval links, MCP tool calls and model output handling (prompt injection reaching a page, a URL or a tool).

A site that turns a protection off, or renders user content outside `<Untrusted>`, is out of scope, though a default that makes that mistake easy is worth reporting.

## Supported versions

Pexis has not had a release yet. Fixes go to the `main` branch. Once releases begin, this section will say which versions get security fixes.
