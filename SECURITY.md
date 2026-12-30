# Security

## Report a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/blocdraig/antelope-ship/security/advisories/new) if available. If the form is unavailable, open an issue requesting a private contact channel and omit technical details until one is established.

Include the affected revision, runtime, impact and a minimal synthetic reproduction in the private report. Remove tokens, private endpoints, keys and sensitive data.

## Scope

During initial development, fixes target the latest source on `main`. Include the package version when reporting an issue with a registry release.

The optional `bench/legacy` package pins older libraries for comparisons. Its dependency tree has known advisories, including [GHSA-vjh7-7g9h-fjfh](https://github.com/advisories/GHSA-vjh7-7g9h-fjfh). It has its own lockfile and is excluded from the SDK install and distribution. Use only trusted inputs in an isolated environment without credentials. Run `pnpm --dir bench/legacy audit` to review current findings.
