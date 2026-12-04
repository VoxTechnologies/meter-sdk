# SDK release runbook

Meter publishes `@meter-mcp/sdk`, `@meter-mcp/mcp`, `@meter-mcp/adapters`, and
`@meter-mcp/cli` together from the public `VoxTechnologies/meter-sdk` repository.
Meter's service implementation remains in a separate private repository.

That repository slug is not cosmetic: `scripts/verify-sdk-release.mjs`
asserts that every manifest's `repository.url` is
`git+https://github.com/VoxTechnologies/meter-sdk.git`, and npm binds trusted
publishing to that same slug. Renaming or forking the repository breaks
publishing even though CI stays green.

## One-time npm setup

1. Confirm `gitleaks git .` and the GitHub secret-history job complete with zero findings.
2. Sign in to npm with an account that can publish the `@meter-mcp` scope.
3. Confirm `npm whoami` and `npm access ls-packages` succeed.
4. Bootstrap each package at `0.1.0` using `npm publish --access public` from its package directory.
5. Configure a trusted GitHub publisher for each package:
   - repository: `VoxTechnologies/meter-sdk`
   - workflow: `sdk-publish.yml`
   - environment: `npm`
   - allowed action: `npm publish`
6. Protect `main` with review and required checks. Enable GitHub tag rulesets for
   `sdk-v*` to restrict creation to release maintainers and prevent updates and
   deletions. Keep creation bypasses separate from update and deletion rules.
7. Limit the GitHub `npm` environment to `sdk-v*` tags. Configure required
   reviewers and disallow token-based publishing on npm. **Prevent self-review**
   is off: the SDK has one maintainer, so the maintainer who pushes the tag
   also approves the deployment.
8. Keep the repository public for npm provenance. The release verification job
   checks visibility, protection for `main` and the tag, and that the `npm`
   environment requires a reviewer approval.

Bootstrap commands, after creating or joining the `@meter-mcp` npm organization:

```bash
npm login
npm whoami
npm run verify
npm publish --workspace @meter-mcp/sdk --access public
npm publish --workspace @meter-mcp/mcp --access public
npm publish --workspace @meter-mcp/adapters --access public
npm publish --workspace @meter-mcp/cli --access public
```

Then install npm 11.11.0 or newer and register the workflow as the trusted
publisher for each package. The publish job uses the npm CLI bundled with its
pinned Node.js release:

```bash
npm install --global npm@latest
npm trust github @meter-mcp/sdk --file sdk-publish.yml --repo VoxTechnologies/meter-sdk --env npm --allow-publish --yes
npm trust github @meter-mcp/mcp --file sdk-publish.yml --repo VoxTechnologies/meter-sdk --env npm --allow-publish --yes
npm trust github @meter-mcp/adapters --file sdk-publish.yml --repo VoxTechnologies/meter-sdk --env npm --allow-publish --yes
npm trust github @meter-mcp/cli --file sdk-publish.yml --repo VoxTechnologies/meter-sdk --env npm --allow-publish --yes
```

The bootstrap publish is the only step that needs interactive npm credentials.
Subsequent releases use GitHub OIDC and do not use a long-lived npm token.

## Prepare a release

1. Add a changeset with `npm run changeset` for every user-visible SDK change.
2. Merge the generated version changes from `npm run version:packages`, or run
   the `SDK version PR` workflow. That workflow pushes `changeset-release/main`
   but cannot open the pull request, because the repository does not allow
   GitHub Actions to create pull requests; open it by hand with
   `gh pr create --base main --head changeset-release/main`.
3. Run `npm run verify` from a clean checkout.
4. Create and push the matching protected tag, for example `sdk-v0.2.0`, on the
   verified commit on `main`.
5. Review the verified commit and approve the `npm` environment deployment
   with **Review deployments** on the run. The approval is the maintainer's own:
   it is a deliberate stop between verification and publishing, not an
   independent review. Do not use **Start all waiting jobs**, which skips every
   environment rule rather than recording an approval.
6. Confirm all four packages have the expected version, provenance, README, license, and repository link on npm.

The verification job checks that the tagged commit is reachable from `main`
and that the tag and package manifests agree. It runs `npm run verify` and
uploads the same tarballs tested by the packed-consumer checks. This job has
read-only repository access.

The GitHub-hosted publish job receives npm OIDC permission after environment
approval. It downloads the artifact by ID from the same workflow run and
checks the tarball digest recorded by the verification job. It publishes the
four archives with lifecycle scripts disabled, in dependency order: SDK, MCP,
adapters, CLI.

The publish job must stay on `ubuntu-latest`. npm provenance only accepts an
OIDC token from a cloud-hosted runner, so the Blacksmith move every other job
in this organization has taken is not available here, and this is the only job
in the organization that spends GitHub Actions minutes. It carries
`timeout-minutes: 15` (measured: 30 seconds to 1m22s over seven runs) because
the 360-minute default would put 18% of the monthly allowance behind one hung
`npm publish`, and `concurrency` sets `cancel-in-progress: false` so a later
tag will not stop it. A $0 Actions budget would block releases outright.

## Recovery

Never overwrite a published version. Fix the issue, add a changeset, and
publish a new patch version. Use npm deprecation messages for a defective
version instead of unpublishing it unless npm security policy requires removal.

After a partial failure, rerun the failed job within the artifact's 14-day
retention period. The publish job reuses the verified artifact. It skips a
package only if the existing registry entry has the same tarball integrity.
Any mismatch stops the run. If the verified artifact has expired, prepare a
new patch release rather than replacing any existing version.
