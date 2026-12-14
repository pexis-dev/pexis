# Releasing Pexis

Every package shares one version and ships at the same time, so there is never a table of which versions work together. Releases are published from GitHub Actions only, never from a laptop, so npm can show provenance: that each version was built by this repository's release workflow, from a known commit.

## Once, before the first release

These need the npm account that owns the `@pexis` organization.

1. **Every package is scoped.** The `@pexis` scope is ours through the organization, so all names are reserved. There is no unscoped package: npm refused `pexis` on 2 December 2026 as too similar to existing names (its typosquatting rule), so apps install `@pexis/core` and the other scoped packages. Asking npm support for an exception remains possible, and would not change the packages.
2. **The first version is 0.1.0 or later.** A placeholder 0.0.0 was published from a laptop on 2 December 2026 to reserve a name, and npm never lets a version be published twice. `release.mjs check --publish` refuses 0.0.0.
3. **Make the packages public in the repository:** `node scripts/release.mjs public`, then commit. Until then every package is `"private": true`, and the release check refuses to publish.
4. **Trusted publishing.** npm accepts publishes of each `@pexis/*` package only from this repository's `release.yml` workflow in the `npm` environment, using the workflow's own identity, so no npm token exists. The first publish (0.1.0) used a short-lived token, since trusted publishing can only be set up for packages that already exist. The token was removed afterward. A new package must be published once by its owner, then linked: `npm trust github @pexis/<name> --file release.yml --repository pexis-dev/pexis --environment npm --allow-publish`.

The `npm` environment on GitHub is already set up: publishing waits for approval from @jmcguffee and runs only from `main`.

## Each release

The roadmap's 0.1 to 0.5 are planning scopes, not npm versions. Everything built before launch ships as the first published version; after launch, batch changes into deliberate releases rather than publishing a version per change.

1. Set the version everywhere and date the changelog:

   ```bash
   node scripts/release.mjs version 0.1.0
   npm install
   ```

   Check that `CHANGELOG.md` says what changed under the new version, then commit "Release 0.1.0" and push to `main`.

2. **Dry run.** Actions → Release → Run workflow, with "publish" unticked. It runs the type check, all tests, the install test and the release check, lists what each package would contain, then builds and packs every package and runs the publish command on each tarball with `--dry-run`. Nothing is published.

3. **Publish.** Run it again with "publish" ticked, and approve the `npm` environment when asked. A "Build and pack" job installs, builds and packs every package into a tarball; then the publish job, the only one that can ask for the workflow's identity, publishes those tarballs dependencies first (`node scripts/release.mjs order` shows the order), each with provenance. The publish job checks out nothing and installs nothing, so no dependency's code (an install script, the compiler) runs where it could take that identity.

4. **Tag it.** Create the GitHub release `v0.1.0` from that commit, with the changelog section as its notes.

If a publish fails part way, run the workflow again with "publish" ticked: it leaves out the packages npm already has and publishes the rest. Until it finishes, installing the new version may fail, because the packages name each other's exact version. If the cause was in the code, set the next patch version instead; npm does not allow publishing a version twice, and the workflow stops if a package on npm has other contents.

## What a release may change

The rules in the README's "Versions and upgrades" section are a promise to people building on Pexis:

- During 0.1.x, while the API is being built, every release is a patch and may change an API, stable or not; each change has an "Upgrading" entry. From 0.2 on, a patch release never breaks a stable API, and anything that does waits for the next minor release (decided 3 December 2026).
- A change to an experimental API may ship in a patch release, but its changelog entry has an "Upgrading" part saying exactly what to change.
- Before releasing, read the Unreleased changelog section for anything that breaks a stable API or lacks upgrade steps.

## Checking locally

```bash
npm run build
npm run release:check                         # what would break a publish (private packages allowed)
node scripts/release.mjs check --publish      # the same, as the publish job runs it
node scripts/release.mjs order                # the publish order
```
