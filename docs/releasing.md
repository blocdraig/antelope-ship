# Releasing antelope-ship

The Rust crate and npm SDK share one version. Keep `core/Cargo.toml` and the root `package.json` in sync. The root npm project and Node binding crate stay private. The only public Rust package is `antelope-ship`, with optional feature `client`.

## Before tagging

1. Check the changelog, version and repository links. Use a clean commit with passing CI and GitHub noreply author and committer addresses.
2. Confirm that the publishing account uses a verified email alias suitable for public display. [npm stores the account email in public metadata](https://docs.npmjs.com/threats-and-mitigations/). Changing it afterwards cannot remove historic metadata. Keep two-factor authentication enabled.
3. Run `pnpm install --frozen-lockfile`, `pnpm test` and `pnpm release:check`. The last command builds and installs the two local npm tarballs, runs registry dry runs and scans the unpacked files. It uses the system `tar` command. Local checks allow a dirty working tree for development. Never publish those development artifacts.
4. Tag the approved commit with the matching version, for example `v0.1.0`. Dispatch **Release** on that tag with **Publish** unchecked. Review all five runner results and the combined `npm-release` artifact. A tag push alone does not publish.

The scan checks common personal path patterns, local build roots and email-like strings in UTF-8 and UTF-16LE. It checks the latest Git identities. It cannot check registry-added metadata or guarantee detection of all private data.

## First release

Use the approved tag in a clean checkout. The following commands include real uploads. Run them only after reviewing the dry run and confirming publication. Both registries are public even if the repository is private.

- Sign in with `npm login` and verify ownership of the `@blocdraig` scope. Confirm all six package names are available.
- For crates.io use `cargo login` with a short-lived token allowed to create new crates. Avoid putting tokens in commands, logs, repository files or GitHub secrets.
- Download the **npm-release** artifact from that tag's successful run into an empty `target/registry` directory. Verify the checksums against the workflow output. The commands below use Bash with GNU coreutils.

```sh
set -e
(cd target/registry && sha256sum -c SHA256SUMS)
node scripts/release.mjs verify
cargo package --locked --all-features -p antelope-ship
node scripts/release.mjs crate
cargo publish --locked --dry-run --all-features -p antelope-ship
```

After approval, publish the crate and platform packages before the SDK. npm may prompt for authentication for each package.

```sh
set -e
cargo publish --locked --all-features -p antelope-ship
for archive in target/registry/blocdraig-*.tgz target/registry/antelope-ship-*.tgz; do
  npm publish "./$archive" --access public --ignore-scripts
done
```

Verify installation in a fresh project with `npm install antelope-ship` and `cargo add antelope-ship --features client`. Revoke the temporary crate token. If a release partially succeeds, check the published versions and integrity against the approved artifacts. Resume only the missing packages. Versions are immutable.

## Subsequent releases

Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) separately for the SDK and all five native packages, plus [crates.io trusted publishing](https://crates.io/docs/trusted-publishing/) for the crate. Select GitHub Actions, owner `blocdraig`, repository `antelope-ship`, workflow `release.yml` and environment `release`. Allow direct npm publishing. Configure npm shortly before the next release because new unvalidated connections expire. Protect the GitHub environment with tag restrictions and reviewer approval where available.

Dispatch **Release** on the approved version tag with **Publish** checked. The workflow repeats the checks and uses short-lived OIDC credentials. It does not need stored registry tokens. Check the registry installs and create the GitHub release from the changelog.
