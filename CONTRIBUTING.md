# Contributing to ClickHouse Datasource

## Signed commits are required

> [!IMPORTANT]
> All commits must be [signed](https://docs.github.com/en/authentication/managing-commit-signature-verification/signing-commits) (GPG, SSH, or S/MIME) to be merged into this repository. Pull requests with unsigned commits will need to be re-committed with signatures before they can be merged.

Thank you for your interest in contributing to this repository. We are glad you want to help us to improve the project and join our community. Feel free to [browse the open issues](https://github.com/grafana/clickhouse-datasource/issues). If you want more straightforward tasks to complete, [we have some](https://github.com/grafana/clickhouse-datasource/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). For more details about how you can help, please take a look at [Grafana’s Contributing Guide](https://github.com/grafana/grafana/blob/main/CONTRIBUTING.md).

## Development setup

### Getting started

Clone this repository into your local environment. The frontend code lives in the `src` folder, alongside the [plugin.json file](https://grafana.com/docs/grafana/latest/developers/plugins/metadata/). The backend Go code is in the `pkg` folder. To build this plugin refer to [Build a plugin](https://grafana.com/docs/grafana/latest/developers/plugins/)

### Running the development version

Before you can set up the plugin, you need to set up your environment by following [Set up your environment](https://grafana.com/tutorials/build-a-data-source-backend-plugin/#set-up-your-environment).

#### Compiling the backend

You can use [mage](https://github.com/magefile/mage) to compile and test the Go backend.

```sh
mage test # run all Go test cases
mage build:backend && mage reloadPlugin # builds and reloads the plugin in Grafana
```

#### Compiling the frontend

You can build and test the frontend by using `npm`:

```sh
npm run test # run all test cases
npm run dev # builds and puts the output at ./dist
```

You can also have `npm` watch for changes and automatically recompile them:

```sh
npm run watch
```

#### Running E2E tests locally

The Playwright suite in `tests/e2e/` runs against the Docker Compose stack in `docker-compose.yml`, which seeds ClickHouse from `tests/fixtures/`.

1. Build the plugin into `dist/`:

   ```sh
   npm run build
   mage buildAll
   ```

2. Start the stack in one terminal:

   ```sh
   npm run server
   ```

   To start another Grafana release, set `GRAFANA_VERSION` first, for example `GRAFANA_VERSION=13.2.3 npm run server`.

3. Run the suite in a second terminal:

   ```sh
   npm run e2e
   ```

To run the suite against every Grafana version that CI tests:

```sh
npm run e2e:matrix
```

The script resolves the same images as the CI matrix: `grafana-enterprise:nightly` plus the latest patch of each minor release that satisfies `grafanaDependency` in `src/plugin.json`, capped at six. It starts one Compose stack per version on ports from 3100, so the stack from `npm run server` can stay up. It runs the suite with three workers and one retry against each stack. A test that times out under load and passes on the retry counts as flaky, not failed. Each version writes its report to `e2e-results/<version>/report/`.

| Option              | Effect                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------- |
| `--parallel <n>`    | Stacks to run at once. Default `2`. Each stack needs about 2 GiB of memory in the Docker VM. |
| `--versions <list>` | Run these versions instead of the resolved matrix, for example `--versions 13.2.3,nightly`.  |
| `--skip-nightly`    | Leave the nightly image out of the resolved matrix.                                          |
| `--limit <n>`       | Cap the resolved matrix. `0` removes the cap. Default `6`.                                   |
| `--build`           | Rebuild the frontend and backend into `dist/` first.                                         |
| `--port-base <n>`   | First host port for Grafana. Default `3100`.                                                 |

Arguments after a second `--` go to `playwright test`:

```sh
npm run e2e:matrix -- --versions 13.2.3 -- --grep "config editor"
```

## Data Source Configuration Schema

`pkg/schema/dsconfig.json` is the **single source of truth** for the data source's
configuration surface — every field a user can set, where it is stored (`root`,
`jsonData`, `secureJsonData`), its type, validation rules and UI hints. It is consumed by
provisioning tooling, documentation and automation.

The schema format is defined and documented by [`grafana/dsconfig`](https://github.com/grafana/dsconfig/tree/main/dsconfig):

- [README](https://github.com/grafana/dsconfig/tree/main/dsconfig#readme) — concepts and a worked example for each field shape (root / jsonData / secret / array / virtual), plus current gaps and limitations.
- [`schema.md`](https://github.com/grafana/dsconfig/blob/main/dsconfig/schema.md) — full property reference.
- [`schema.json`](https://github.com/grafana/dsconfig/blob/main/dsconfig/schema.json) — the JSON Schema `dsconfig.json` validates against. It is pinned via the `$schema` key at the top of our file, so editors autocomplete from it; bump that URL when you bump `github.com/grafana/dsconfig/schema` in `go.mod`.

The rest of this section covers only what is specific to this plugin.

### Layout

| File in `pkg/schema/` | Description                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `dsconfig.json`       | Source of truth — **edit this**                                                                                                    |
| `dsconfig_test.go`    | Wires the schema into the shared conformance suite; also holds `SecureKeys`                                                        |
| `models/settings.go`  | `ClickHouseSettingsJSON` — the Go struct kept in sync with the schema's `jsonData` fields, purely for conformance-testing purposes |
| `*.gen.json`          | Generated artifacts — **never hand-edit**                                                                                          |

Two field shapes in this plugin's schema map to Go in non-obvious ways:

- **Sectioned fields** — fields under the "Logs" and "Traces" settings declare `"section": "logs"` / `"section": "traces"` (a flattened dotted path, e.g. `logs.otelEnabled`) rather than a nested object schema. These map to the `Logs LogsConfig` / `Traces TracesConfig` fields on `ClickHouseSettingsJSON`, with the section's own fields (json tag = the field's `key`, not its dotted id) living on `LogsConfig`/`TracesConfig`.
- **Array item fields** (`httpHeaders`, `customSettings`, `aliasTables`) — declared as a `valueType: "array"` field whose `item.fields` entries all set `isItemField: true`. These map to a Go slice of struct (`[]HTTPHeader`, `[]CustomSetting`, `[]AliasTableEntry`), one struct field per item field.

`models.ClickHouseSettingsJSON` is separate from whatever struct(s) the backend actually
reads settings into at runtime under `pkg/plugin/`. The conformance suite only checks the
schema against `models.ClickHouseSettingsJSON`, so when a field affects real backend
behaviour, keep the runtime type in sync too — nothing will fail the build if you forget.

### Adding a new settings option

1. **Declare the field** in `pkg/schema/dsconfig.json` under `fields`:
   - A regular top-level field: add its `id` to the appropriate `groups[].fieldRefs` entry. Field ids follow the `<target>_<key>` convention, e.g. `jsonData_httpMethod`.
   - A field that belongs under "Logs" or "Traces": give it `"section": "logs"` or `"section": "traces"` instead of nesting it inside another field.
   - A field that belongs on one entry of an array setting (e.g. another custom-settings column): add it to that array field's `item.fields`, with `isItemField: true`, instead of `groups[].fieldRefs`.
2. **Add the matching Go field** to `ClickHouseSettingsJSON` (or `LogsConfig` / `TracesConfig` /
   the relevant item struct) in `pkg/schema/models/settings.go`, with a json tag equal to the
   schema `key`. This parity is enforced in both directions — a field in the schema but not the
   struct (or vice versa) fails the test suite, **including** fields tagged `backend-only` or
   `frontend-only` — those tags only describe who reads the field, not whether it needs a struct
   field. Secrets (`target: secureJsonData`) are the one true exception: they get no struct
   field, but their key must be added to `SecureKeys` in `pkg/schema/dsconfig_test.go`.
3. **Regenerate the artifacts** and commit them with your change:

   ```bash
   go generate ./pkg/schema/...
   ```

4. **Verify**:

   ```bash
   go test ./pkg/schema/...
   ```

If you add a setting that changes what a typical configuration looks like, update the
provisioning examples in `pkg/schema/dsconfig_test.go` too. Use placeholders like
`REPLACE_WITH_PASSWORD`, never real credentials.

### When the conformance suite fails

Most failures are self-explanatory from the assertion message. The three you are most
likely to hit:

- `SchemaArtifactInSync` — a `.gen.json` file has drifted. Run `go generate ./pkg/schema/...` and commit the result.
- `JSONDataMatchesStruct` / `JSONDataTypesMatchStruct` — the schema and `ClickHouseSettingsJSON` disagree on keys or types. Update whichever side is behind.
- `SecureValuesMatchLoadSettings` — the schema's `secureJsonData` fields and `SecureKeys` disagree.
#### Test quarantine

When a test defect is identified — a test that fails or flakes due to environment, timing, or selector issues rather than a real product bug — demote it with the `@quarantine` tag:

```ts
test('the flaky test', { tag: '@quarantine' }, async ({ page }) => {
  // ...
});
```

Quarantined tests are excluded from the Cloud gating run (`npm run e2e:cloud` and the in-Argo bench gate) and run separately in a non-gating quarantine suite. This keeps the release gate green while the defect is tracked.

Re-promote a test by removing `{ tag: '@quarantine' }` once the underlying issue is fixed.

See the [test-signal taxonomy](https://github.com/grafana/data-sources/blob/main/docs/testing/test-signal-taxonomy.md) for the full quarantine policy.

## Create a pull request

Run `npm run lint` and `npm run prettier:check` to check for any style errors. Any PRs that have linter or `prettier` errors will not pass pull request CI checks. Run `npm run lint:fix && npm run prettier:write` to automatically fix linter or prettier errors.

Once you are ready to make a pull request, please read and follow [Create a pull request](https://github.com/grafana/grafana/blob/master/contribute/create-pull-request.md).

Give the pull request a [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) title, for example `fix(logs): apply the search to the logs volume query`. The subject after the colon starts with a lowercase letter, and a check enforces both rules. Maintainers squash-merge pull requests with the title as the commit subject, and release-please builds the changelog from these subjects.

## Release the ClickHouse data source plugin

[release-please](https://github.com/googleapis/release-please) creates releases. Don't change the version in `package.json` or edit `CHANGELOG.md` by hand.

1. After each merge to `main`, release-please opens or updates a release pull request titled `chore(main): release X.Y.Z`. It bumps the version and adds a `CHANGELOG.md` section built from the commit subjects since the last release.
2. To publish the release, merge the release pull request. The merge creates the `vX.Y.Z` tag and the GitHub release, and publishes that version to the Grafana plugin catalog.

The commit type sets the version bump:

- `feat` bumps the minor version.
- A breaking change bumps the major version. Mark it with `!` before the colon in the pull request title, for example `feat(logs)!: remove the legacy log format`.
- Every other type except `chore` bumps the patch version. `chore` commits don't appear in the changelog and don't start a release.

Routine dependency updates use `chore(deps)`, so they don't start a release. Security updates use `fix(deps)`, so they start a release.

The squash commit on `main` has only the pull request title, so footers in branch commits don't reach release-please. To set the release version, add a `BEGIN_COMMIT_OVERRIDE` block to the pull request description. For example, use it to release a routine update on its own. release-please uses the block in place of the commit message, so start the block with the title:

```text
BEGIN_COMMIT_OVERRIDE
chore(deps): update dependency foo to v2 (#1234)

Release-As: 4.25.0
END_COMMIT_OVERRIDE
```

To publish outside this flow, for example an emergency fix for on-premises users or a docs-only update, run the **Plugins - Publish plugin** workflow (`.github/workflows/publish.yml`) manually.
