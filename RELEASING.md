# Releasing Pexis

Every package shares one version and ships at the same time, so there is never a table of which versions work together. Releases are published from GitHub Actions only, never from a laptop, so npm can show provenance: that each version was built by this repository's release workflow, from a known commit.

## Once, before the first release

These need the npm account that owns the `@pexis` organization.

1. **Every package is scoped.** The `@pexis` scope is ours through the organization, so all names are reserved. There is no unscoped package: npm refused `pexis` on 2 December 2026 as too similar to existing names (its typosquatting rule), so what apps install is `@pexis/kit`. Asking npm support for an exception remains possible, and would not change the packages.
2. **The first version is 0.1.0 or later.** `@pexis/kit@0.0.0` was published from a laptop on 2 December 2026 as a placeholder (no code; importing it throws a message pointing to the repository), and npm never lets a version be published twice. `release.mjs check --publish` refuses 0.0.0.
3. **Make the packages public in the repository:** `node scripts/release.mjs public`, then commit. Until then every package is `"private": true`, and the release check refuses to publish.
4. **Let the first publish authenticate.** Apart from the `@pexis/kit` placeholder, the packages do not exist on npm yet, so trusted publishing cannot be set up for them. Create a granular npm access token that can publish `@pexis/*`, valid for a few days, and add it to the repository as the Actions secret `NPM_TOKEN`.
5. **After the first publish, switch to trusted publishing.** On npmjs.com, for each package: Settings → Trusted publishing → GitHub Actions, repository `pexis-dev/pexis`, workflow `release.yml`, environment `npm`. Then delete the `NPM_TOKEN` secret and revoke the token. From then on, publishing uses the workflow's own identity and no long-lived secret exists.

The `npm` environment on GitHub is already set up: publishing waits for approval from @jmcguffee and runs only from `main`.

## Each release

The roadmap's 0.1 to 0.5 are planning scopes, not npm versions. Everything built before launch ships as the first published version; after launch, batch changes into deliberate releases rather than publishing a version per change.

1. Set the version everywhere and date the changelog:

   ```bash
   node scripts/release.mjs version 0.1.0
   npm install
   ```

   Check that `CHANGELOG.md` says what changed under the new version, then commit "Release 0.1.0" and push to `main`.

2. **Dry run.** Actions → Release → Run workflow, with "publish" unticked. It runs the type check, all tests, the install test and the release check, and lists what each package would contain. Nothing is published.

3. **Publish.** Run it again with "publish" ticked, and approve the `npm` environment when asked. Packages are published dependencies first (`node scripts/release.mjs order` shows the order), each with provenance.

4. **Tag it.** Create the GitHub release `v0.1.0` from that commit, with the changelog section as its notes.

If a publish fails part way, fix the cause and publish the remaining packages with the next patch version; npm does not allow publishing the same version twice.

## Checking locally

```bash
npm run build
npm run release:check                         # what would break a publish (private packages allowed)
node scripts/release.mjs check --publish      # the same, as the publish job runs it
node scripts/release.mjs order                # the publish order
```
