# Releasing `dsh-chat-slim`

The GitHub repository is https://github.com/yotasama/dsh-chat-slim. These steps cover npm publication and catalog submission with your npm account.

## 1. Publish to npm

Discover indexes list plugins published on npm, so an npm release is the way to appear in the Discover tab. GitHub-only installs still work for the awesome-list entry.

```sh
npm login
npm install
npm test
npm pack --dry-run
npm publish --access public
git tag v0.1.0
git push --tags
```

The npm name `dsh-chat-slim` was unclaimed when this project was prepared. Confirm it is still available before publishing.

## 2. Test the published package

In a fresh profile, or after disabling the local bundle:

```sh
dsh plugin --profile web add dsh-chat-slim@0.1.0
```

Installing with an explicit version avoids pnpm skipping a release that is less than 24 hours old. Open the **Plugins** page, confirm the title, description, icon, and detail page, then verify the behaviour described in `README.md`.

## 3. Submit to the awesome-dsh-plugin list

Copy `contributing/yotasama__dsh-chat-slim.yml` to `data/plugins/yotasama__dsh-chat-slim.yml` in a pull request against [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin). One YAML file is the whole submission. The list's generated index is what the Discover tab can consume; the entry installs from GitHub as well, but only npm-published versions enter the index. The repository must be public, at least one day old, and actively maintained.
