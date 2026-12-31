# Changelog

## [4.27.0](https://github.com/grafana/clickhouse-datasource/compare/v4.26.0...v4.27.0) (2026-12-31)


### 🎉 Features

* **query-builder:** suggest the values of JSON paths in filters ([#2480](https://github.com/grafana/clickhouse-datasource/issues/2480)) ([6964ea1](https://github.com/grafana/clickhouse-datasource/commit/6964ea1f7dd43ba21fea6c1f19dc95105199eef4))


### 🐛 Bug Fixes

* **deps:** bump Go to 1.27.5 ([#2566](https://github.com/grafana/clickhouse-datasource/issues/2566)) ([bf9f9cf](https://github.com/grafana/clickhouse-datasource/commit/bf9f9cffab188114f9b96e19b9fd8761fa663aaf))
* **macros:** honour backslash-escaped quotes in macro arguments ([#2516](https://github.com/grafana/clickhouse-datasource/issues/2516)) ([906b182](https://github.com/grafana/clickhouse-datasource/commit/906b182bdaa8974febbc1a2d0d0e534588313354))
* **migration:** ignore v3 builder options that are not arrays ([#2510](https://github.com/grafana/clickhouse-datasource/issues/2510)) ([c3206e7](https://github.com/grafana/clickhouse-datasource/commit/c3206e7137ddf42216512d4ee4d7b6a00e8ede66))
* **query-builder:** keep decimal and boolean values when reading SQL back ([#2508](https://github.com/grafana/clickhouse-datasource/issues/2508)) ([438fb59](https://github.com/grafana/clickhouse-datasource/commit/438fb594edee7abd242f83a294ebcb0241b7fbba))
* **query-builder:** keep the LIMIT of a query a whole number ([#2511](https://github.com/grafana/clickhouse-datasource/issues/2511)) ([df5f93f](https://github.com/grafana/clickhouse-datasource/commit/df5f93fae52158ea05da7d83a4ff849cf4b7bdff))
* **query-builder:** skip Array and Tuple columns when picking a default time column ([#2512](https://github.com/grafana/clickhouse-datasource/issues/2512)) ([bd13130](https://github.com/grafana/clickhouse-datasource/commit/bd13130e2339f5353f9e12e4ae49c1bf1b3968ec))


### 📝 Documentation

* **logs:** document JSON log bodies and unflattened attribute columns ([#2316](https://github.com/grafana/clickhouse-datasource/issues/2316)) ([33a973b](https://github.com/grafana/clickhouse-datasource/commit/33a973b037e7c3df7be41f0701d60fdb1e1fa0cd))

## [4.26.0](https://github.com/grafana/clickhouse-datasource/compare/v4.25.0...v4.26.0) (2026-12-18)


### 🎉 Features

* **autocomplete:** show function documentation as Markdown ([#2328](https://github.com/grafana/clickhouse-datasource/issues/2328)) ([34883d1](https://github.com/grafana/clickhouse-datasource/commit/34883d1d536a296d481bf998328d5f584ef0a588))
* **editor:** mark where ClickHouse rejected the query in the SQL editor ([#2319](https://github.com/grafana/clickhouse-datasource/issues/2319)) ([0531846](https://github.com/grafana/clickhouse-datasource/commit/0531846295d81c969cdc3cb93f5bf7a6439709a8))
* **variables:** escape quotes and backslashes in variable values ([#2477](https://github.com/grafana/clickhouse-datasource/issues/2477)) ([1d8d152](https://github.com/grafana/clickhouse-datasource/commit/1d8d152b4ac663578357dfa472c1095d4e506a1b))


### 🐛 Bug Fixes

* **adhoc:** keep dotted JSON column names whole after the table name ([#2435](https://github.com/grafana/clickhouse-datasource/issues/2435)) ([4b04015](https://github.com/grafana/clickhouse-datasource/commit/4b040154968a2c9366eef3270652f03e52104c8f))
* **adhoc:** list values for JSON columns with dots in their names ([#2406](https://github.com/grafana/clickhouse-datasource/issues/2406)) ([7d16df4](https://github.com/grafana/clickhouse-datasource/commit/7d16df433e3cf5823de2f08f0b4109256a5974a2))
* **autocomplete:** keep select list aliases that are keywords ([#2409](https://github.com/grafana/clickhouse-datasource/issues/2409)) ([638138d](https://github.com/grafana/clickhouse-datasource/commit/638138dd77825ddd1d7b633a752ba094522816b4))
* **dashboards:** apply every variable filter on the panels it scopes ([#2198](https://github.com/grafana/clickhouse-datasource/issues/2198)) ([4f3d66c](https://github.com/grafana/clickhouse-datasource/commit/4f3d66cfd120f75980d5218538da37d838efaca2))
* **editor:** name the expected tokens of a syntax error as they are typed ([#2432](https://github.com/grafana/clickhouse-datasource/issues/2432)) ([e573375](https://github.com/grafana/clickhouse-datasource/commit/e57337548a13f2a742bd29b2fdc01825112affa7))
* **errorsource:** label native dial failures as downstream ([#2448](https://github.com/grafana/clickhouse-datasource/issues/2448)) ([f42f57d](https://github.com/grafana/clickhouse-datasource/commit/f42f57d3e578752d8233eb18010aa14765f8372e))
* **logs:** keep the digits of large integers in JSON log fields ([#2484](https://github.com/grafana/clickhouse-datasource/issues/2484)) ([f02aa1a](https://github.com/grafana/clickhouse-datasource/commit/f02aa1a7f2aab20e8ba617f56a29d4c3d4054241))
* **macros:** round fractional-second intervals up in $__timeInterval and $__interval_s ([#2488](https://github.com/grafana/clickhouse-datasource/issues/2488)) ([ad58c35](https://github.com/grafana/clickhouse-datasource/commit/ad58c350a9e8546e2628e0509390b2174fae7f68))
* **query-builder:** keep string operators for JSON columns with typed number paths ([#2481](https://github.com/grafana/clickhouse-datasource/issues/2481)) ([01fda51](https://github.com/grafana/clickhouse-datasource/commit/01fda51ef778f6ffc37b8de28e4637f7bc663af5))
* remove react-router override ([#2420](https://github.com/grafana/clickhouse-datasource/issues/2420)) ([eaa4064](https://github.com/grafana/clickhouse-datasource/commit/eaa40649f900061aad3a32a423de4d9435d50900))
* **security/unknown/:** update module golang.org/x/net to v0.64.0 [security] ([#2504](https://github.com/grafana/clickhouse-datasource/issues/2504)) ([0fcc669](https://github.com/grafana/clickhouse-datasource/commit/0fcc669590b43bc1c0cd484cf6d54e6b9b4cab8a))
* **settings:** parse a string port as decimal ([#2471](https://github.com/grafana/clickhouse-datasource/issues/2471)) ([3ce3e12](https://github.com/grafana/clickhouse-datasource/commit/3ce3e1291a0dda587517e7b737f92259be0f76e5))


### ✅ Tests

* **canary:** update the snapshot for OTel collector 0.167.0 ([#2540](https://github.com/grafana/clickhouse-datasource/issues/2540)) ([81e82c2](https://github.com/grafana/clickhouse-datasource/commit/81e82c2c74023849825a87a2b41fb4b6a8e39d22))
* **e2e:** add coverage for variables, macros, ad hoc filters and panels ([#2124](https://github.com/grafana/clickhouse-datasource/issues/2124)) ([08f12ac](https://github.com/grafana/clickhouse-datasource/commit/08f12ac02a2684feacf3be16b5865ecfe00a9f7c))
* **e2e:** fix failures on Grafana 13.4.0 and 12.4.17 ([#2503](https://github.com/grafana/clickhouse-datasource/issues/2503)) ([cedb334](https://github.com/grafana/clickhouse-datasource/commit/cedb334751906fcdbcdc80a66e793ab25341c8cf))
* **e2e:** fix failures on Grafana 13.4.0 and 12.4.17 ([#2503](https://github.com/grafana/clickhouse-datasource/issues/2503)) ([4fb871c](https://github.com/grafana/clickhouse-datasource/commit/4fb871c634ca8c9927df0a28c680343a6fbe9e93))


### 🤖 Continuous Integration

* call the shared renovate-approve workflow ([#2337](https://github.com/grafana/clickhouse-datasource/issues/2337)) ([b726dd9](https://github.com/grafana/clickhouse-datasource/commit/b726dd982d5f561c2fea5540068c55efe8dd03e2))
* open create-plugin update PRs on a schedule ([#2467](https://github.com/grafana/clickhouse-datasource/issues/2467)) ([0ffc3b5](https://github.com/grafana/clickhouse-datasource/commit/0ffc3b54862573388e22cc48770c6dd37a480f5e))
* **publish:** rename the environment input to scope ([#2414](https://github.com/grafana/clickhouse-datasource/issues/2414)) ([7a75da5](https://github.com/grafana/clickhouse-datasource/commit/7a75da51ddfb5c13e22efa9eed5ccab2950a11da))
* **renovate-gate:** move the gate to prompt 1d on Opus 5.5 at extra-high effort, with an every-major rule ([#2514](https://github.com/grafana/clickhouse-datasource/issues/2514)) ([d5ee202](https://github.com/grafana/clickhouse-datasource/commit/d5ee2025406bdba57af3b9d49dba36a0a7a074b7))

## [4.25.0](https://github.com/grafana/clickhouse-datasource/compare/v4.24.0...v4.25.0) (2026-12-02)


### 🎉 Features

* **editor:** wrap long lines in the SQL editor ([#2327](https://github.com/grafana/clickhouse-datasource/issues/2327)) ([5609a7d](https://github.com/grafana/clickhouse-datasource/commit/5609a7de9025f642d97d9224f9d515cad7bf86e4))
* **metrics:** add OTel metrics as a single-source signal ([#2282](https://github.com/grafana/clickhouse-datasource/issues/2282)) ([156d839](https://github.com/grafana/clickhouse-datasource/commit/156d839bddd499586eefdf34dcdc8efc13ceb869))


### 🐛 Bug Fixes

* **adhoc:** keep dotted column names whole when table names are hidden ([#2341](https://github.com/grafana/clickhouse-datasource/issues/2341)) ([5f61dee](https://github.com/grafana/clickhouse-datasource/commit/5f61dee006cac5e3b13ca70c2a47ba554b3b390e))
* **adhoc:** keep dotted Map and JSON column names whole when table names are hidden ([#2400](https://github.com/grafana/clickhouse-datasource/issues/2400)) ([419b538](https://github.com/grafana/clickhouse-datasource/commit/419b53806c9eddecfb33284a16c7dd5de73b6ed6)), closes [#2398](https://github.com/grafana/clickhouse-datasource/issues/2398)
* **adhoc:** leave a filter out of a table that lacks its column ([#2331](https://github.com/grafana/clickhouse-datasource/issues/2331)) ([47fe5b7](https://github.com/grafana/clickhouse-datasource/commit/47fe5b7d60aeca40566f278acf8b9e9dc31ab42a))
* **adhoc:** read keys from a query source as column names, dots included ([#2401](https://github.com/grafana/clickhouse-datasource/issues/2401)) ([0f49562](https://github.com/grafana/clickhouse-datasource/commit/0f495627211552c68dffb0c1e978a643513e3e52)), closes [#2399](https://github.com/grafana/clickhouse-datasource/issues/2399)
* **adhoc:** resolve chained CTEs to their table in ad-hoc filters ([#2321](https://github.com/grafana/clickhouse-datasource/issues/2321)) ([6ca8106](https://github.com/grafana/clickhouse-datasource/commit/6ca81068cf603250485898860fee187865b66f62))
* **ast:** keep names that contain default or settings intact ([#2382](https://github.com/grafana/clickhouse-datasource/issues/2382)) ([d58acdb](https://github.com/grafana/clickhouse-datasource/commit/d58acdbf5894ad3b35baffac513f440280f7c0a6))
* **autocomplete:** insert a variable without repeating the typed $ ([#2326](https://github.com/grafana/clickhouse-datasource/issues/2326)) ([e463510](https://github.com/grafana/clickhouse-datasource/commit/e46351062cd0b6c74a7da9469905ee7524918d2e))
* **autocomplete:** start a new line on Enter after a space ([#2325](https://github.com/grafana/clickhouse-datasource/issues/2325)) ([ee97ecb](https://github.com/grafana/clickhouse-datasource/commit/ee97ecbd8819f9c01bfa48fd15e2e502be3f2122))
* **autocomplete:** stop repeating suggestions when several SQL editors are open ([#2318](https://github.com/grafana/clickhouse-datasource/issues/2318)) ([b25ebbd](https://github.com/grafana/clickhouse-datasource/commit/b25ebbd671d875acff3aebb40175710a378d439e))
* **autocomplete:** suggest columns inside and on top of CTEs ([#2320](https://github.com/grafana/clickhouse-datasource/issues/2320)) ([9d8dbe1](https://github.com/grafana/clickhouse-datasource/commit/9d8dbe12555d640b2dbd0b4191e4dfe225e8e637))
* **autocomplete:** suggest functions on ClickHouse older than 23.8 ([#2333](https://github.com/grafana/clickhouse-datasource/issues/2333)) ([957a70b](https://github.com/grafana/clickhouse-datasource/commit/957a70b0049f942cf3a117a443a065c69a187d3d))
* **explore:** share the set-operation rule between log volume and ad-hoc filters ([#2314](https://github.com/grafana/clickhouse-datasource/issues/2314)) ([7f37839](https://github.com/grafana/clickhouse-datasource/commit/7f37839bccbf587349cb70c0d506a1598ba0b881))
* **format:** format queries with a bare interval such as 5m ([#2380](https://github.com/grafana/clickhouse-datasource/issues/2380)) ([f0d8003](https://github.com/grafana/clickhouse-datasource/commit/f0d8003a83bad576383ba060733bbcd4f288b139))
* **format:** keep Grafana macros and variables intact when formatting SQL ([#2317](https://github.com/grafana/clickhouse-datasource/issues/2317)) ([ae01d8a](https://github.com/grafana/clickhouse-datasource/commit/ae01d8aa43309f5f74b261eb7f711a456ac7df7d))
* **health:** check the table of a Single source data source on Save & test ([#2356](https://github.com/grafana/clickhouse-datasource/issues/2356)) ([758f7c0](https://github.com/grafana/clickhouse-datasource/commit/758f7c099640cca2d9cce1f9772c4ff09bae78c3))
* **logs:** show a notice when the logs builder has no columns to query ([#2309](https://github.com/grafana/clickhouse-datasource/issues/2309)) ([80f9cb7](https://github.com/grafana/clickhouse-datasource/commit/80f9cb70681a172ba5b4f643b51e4002b50ceaf4))
* **logs:** show plain columns in SQL log details next to attribute maps ([#2329](https://github.com/grafana/clickhouse-datasource/issues/2329)) ([d4ac0f7](https://github.com/grafana/clickhouse-datasource/commit/d4ac0f743deb304b7543da50db19c5fdab693577))
* **macros:** accept day and week intervals in $__timeGroup ([#2336](https://github.com/grafana/clickhouse-datasource/issues/2336)) ([60de7bb](https://github.com/grafana/clickhouse-datasource/commit/60de7bb67d62ec677eb31133443b386230716319))
* **macros:** keep dollar signs in $__conditionalAll conditions ([#2381](https://github.com/grafana/clickhouse-datasource/issues/2381)) ([6e136b9](https://github.com/grafana/clickhouse-datasource/commit/6e136b9067f12932ab94157ab918cda52e13ee6b))
* **queryBuilder:** quote aggregate aliases that are not plain identifiers ([#2390](https://github.com/grafana/clickhouse-datasource/issues/2390)) ([ab5865a](https://github.com/grafana/clickhouse-datasource/commit/ab5865a75eed35ae27f21e15736053c1a4406c80))
* **validation:** treat the Unicode spaces ClickHouse skips as whitespace ([#2313](https://github.com/grafana/clickhouse-datasource/issues/2313)) ([ea55df8](https://github.com/grafana/clickhouse-datasource/commit/ea55df8ea6e456924177ec5f64ac8ddd2ac1b64d))


### ♻️ Code Refactoring

* fix React Compiler lint findings and restore them as errors ([#2385](https://github.com/grafana/clickhouse-datasource/issues/2385)) ([f4e77de](https://github.com/grafana/clickhouse-datasource/commit/f4e77defa72de8849ad8b9d60d6045c61d4fa77f))


### ✅ Tests

* **e2e:** fix two Explore tests that fail on their first try ([#2408](https://github.com/grafana/clickhouse-datasource/issues/2408)) ([4e8f6fb](https://github.com/grafana/clickhouse-datasource/commit/4e8f6fb80c2b317fec8e1cdf62e29ab14eb8e872))
* **e2e:** re-hover the column-roles tooltip until it can be read ([#2364](https://github.com/grafana/clickhouse-datasource/issues/2364)) ([7639331](https://github.com/grafana/clickhouse-datasource/commit/76393313c6eb2d4b5632eaae80c68194d9ce8160))
* **e2e:** run the Playwright suite against the CI Grafana matrix locally ([#2201](https://github.com/grafana/clickhouse-datasource/issues/2201)) ([0520e39](https://github.com/grafana/clickhouse-datasource/commit/0520e39855ae583a113cface24544008686498b6))


### 🤖 Continuous Integration

* **pr-title:** don't cancel overlapping runs, so Renovate can automerge ([#2393](https://github.com/grafana/clickhouse-datasource/issues/2393)) ([4f2e11c](https://github.com/grafana/clickhouse-datasource/commit/4f2e11cfaad1b9f81c1dd635967b296f988b63fb))

## [4.24.0](https://github.com/grafana/clickhouse-datasource/compare/v4.23.5...v4.24.0) (2026-11-24)


### 🎉 Features

* **links:** let dashboards choose the tables trace and log links open ([#2197](https://github.com/grafana/clickhouse-datasource/issues/2197)) ([5d08e4d](https://github.com/grafana/clickhouse-datasource/commit/5d08e4d55039b71adfbc3ebfcb812f2f1180b7e2))
* **logs:** flatten JSON/Map columns into log fields with path exclusions ([#2312](https://github.com/grafana/clickhouse-datasource/issues/2312)) ([11cf85f](https://github.com/grafana/clickhouse-datasource/commit/11cf85fc846d15b1f59789afea7214b9adefa332))
* **query-builder:** suggest filter values from the column ([#2202](https://github.com/grafana/clickhouse-datasource/issues/2202)) ([b91a4fd](https://github.com/grafana/clickhouse-datasource/commit/b91a4fd635a867805483a65116d09a0c215d0dad))
* **queryBuilder:** add filter chip edit mode ([#2118](https://github.com/grafana/clickhouse-datasource/issues/2118)) ([4c11771](https://github.com/grafana/clickhouse-datasource/commit/4c11771567c0296ee5290a7008dcc79d8c69db1d))
* **queryBuilder:** bucket DateTime64 time columns with $__timeInterval_ms in aggregate time series ([#2301](https://github.com/grafana/clickhouse-datasource/issues/2301)) ([c401cc7](https://github.com/grafana/clickhouse-datasource/commit/c401cc739aa1b55666d8c076705b1fcfd1c43c3d))
* **timeseries:** let administrators limit the long-to-wide conversion ([#2339](https://github.com/grafana/clickhouse-datasource/issues/2339)) ([53003c8](https://github.com/grafana/clickhouse-datasource/commit/53003c8f9fce3d2876bd6dd3bfe71e8ec93c5619))


### 🐛 Bug Fixes

* **adhoc:** handle trailing comments, set operations and keyword table names in ad-hoc filters ([#2177](https://github.com/grafana/clickhouse-datasource/issues/2177)) ([e6debc1](https://github.com/grafana/clickhouse-datasource/commit/e6debc1c338f3da95437cf7579f2f49ba04cde98))
* **connections:** close idle header-forwarding pools and send X-Grafana-User ([#2299](https://github.com/grafana/clickhouse-datasource/issues/2299)) ([322824d](https://github.com/grafana/clickhouse-datasource/commit/322824d87b9422578f9e59b5de435fb76cea04ae))
* **errorsource:** mark handshake read failures as downstream errors ([#2294](https://github.com/grafana/clickhouse-datasource/issues/2294)) ([46c7a45](https://github.com/grafana/clickhouse-datasource/commit/46c7a45bff88b5c4fdcb5f77af50fdff7e510bd1))
* **logs:** stop infinite scrolling from stalling on busy tables ([#2297](https://github.com/grafana/clickhouse-datasource/issues/2297)) ([2c25a9f](https://github.com/grafana/clickhouse-datasource/commit/2c25a9fa8c6ae916358af2fc0436a83c283acaed))
* **migration:** keep explicit queryType for v4 queries without pluginVersion ([#2303](https://github.com/grafana/clickhouse-datasource/issues/2303)) ([434ed0e](https://github.com/grafana/clickhouse-datasource/commit/434ed0eb15eb0d9b66b1fe85c47089282b0b992b))
* **queryBuilder:** apply edits in the classic builder fallback in single-table mode ([#2266](https://github.com/grafana/clickhouse-datasource/issues/2266)) ([50610af](https://github.com/grafana/clickhouse-datasource/commit/50610affa207c509c70f8b15ed51aaeb1eaf9db9))
* **queryBuilder:** handle IN and NOT IN filters on Enum, UUID, IP and Bool columns ([#2302](https://github.com/grafana/clickhouse-datasource/issues/2302)) ([18b9abc](https://github.com/grafana/clickhouse-datasource/commit/18b9abc1f49c256a7030a782283e91d757896b93)), closes [#2225](https://github.com/grafana/clickhouse-datasource/issues/2225)
* **queryBuilder:** handle single-value IN filters ([#2251](https://github.com/grafana/clickhouse-datasource/issues/2251)) ([8dd44cc](https://github.com/grafana/clickhouse-datasource/commit/8dd44cca460df1f4ad44da93d1a72fd71755605b))
* **queryBuilder:** keep the query when switching from SQL to the builder ([#2335](https://github.com/grafana/clickhouse-datasource/issues/2335)) ([7874514](https://github.com/grafana/clickhouse-datasource/commit/7874514e44f4d9fe1bd23ecb2bd9b010407c6124))
* retry logs config schema fetch after Save & test ([#2308](https://github.com/grafana/clickhouse-datasource/issues/2308)) ([65c80ca](https://github.com/grafana/clickhouse-datasource/commit/65c80caacfe85e2c07b248c32a7ff12656880317))
* **security/medium/:** update dependency basic-ftp to v6.2.4 [security] ([#2343](https://github.com/grafana/clickhouse-datasource/issues/2343)) ([1db5d8a](https://github.com/grafana/clickhouse-datasource/commit/1db5d8a429ba32c1934fc83e9891964e7b097be8))
* settings type checks, non-positive timeouts, UTC time zone and ad-hoc operators ([#2256](https://github.com/grafana/clickhouse-datasource/issues/2256)) ([5d5ca2c](https://github.com/grafana/clickhouse-datasource/commit/5d5ca2c2555c071fc5e1af3db293e9b21d39c582))
* **traces:** leave events and links out of trace queries when no column prefix is configured ([#2306](https://github.com/grafana/clickhouse-datasource/issues/2306)) ([9847335](https://github.com/grafana/clickhouse-datasource/commit/984733525a383c1a4b4b3c0fd41fc9ee34543984)), closes [#1715](https://github.com/grafana/clickhouse-datasource/issues/1715)


### ✅ Tests

* **e2e:** check pool settings reach the backend through Save & test ([#2185](https://github.com/grafana/clickhouse-datasource/issues/2185)) ([5c194a8](https://github.com/grafana/clickhouse-datasource/commit/5c194a832cd76697eff9e1921c2928cda0d132c6))


### 🤖 Continuous Integration

* add stable aggregate result job for the integration matrix ([#2305](https://github.com/grafana/clickhouse-datasource/issues/2305)) ([7bf2e87](https://github.com/grafana/clickhouse-datasource/commit/7bf2e87187b39e56e884b5c09dbc60818aaeb756))
* add the renovate-approve automerge gate ([#2165](https://github.com/grafana/clickhouse-datasource/issues/2165)) ([153ad18](https://github.com/grafana/clickhouse-datasource/commit/153ad18ef1485b6cc27f23e7df629de7c4afe3e6))
* build the dev catalog publish with go 1.27.4 ([#2311](https://github.com/grafana/clickhouse-datasource/issues/2311)) ([0333ec7](https://github.com/grafana/clickhouse-datasource/commit/0333ec7b9da9310a2f7522215c7355206cfdb753))
* report required checks on merge queue groups ([#2203](https://github.com/grafana/clickhouse-datasource/issues/2203)) ([5e639a2](https://github.com/grafana/clickhouse-datasource/commit/5e639a260a0ee0e000b6875e3e32a1c6011c1e69))

## [4.23.5](https://github.com/grafana/clickhouse-datasource/compare/v4.23.4...v4.23.5) (2026-11-10)


### 🐛 Bug Fixes

* **deps:** update backend dependencies ([#2252](https://github.com/grafana/clickhouse-datasource/issues/2252)) ([c34f59d](https://github.com/grafana/clickhouse-datasource/commit/c34f59db1929aacacdc9e9dd44605a428360b203))
* **deps:** update golang.org/x/crypto to fix GO-2026-5932 ([#2274](https://github.com/grafana/clickhouse-datasource/issues/2274)) ([2cbde29](https://github.com/grafana/clickhouse-datasource/commit/2cbde2993673a3548878e82f003fd6330bb7cee6))
* **error type:** 'failed to query server hello' as downstream error ([#2269](https://github.com/grafana/clickhouse-datasource/issues/2269)) ([753c0e9](https://github.com/grafana/clickhouse-datasource/commit/753c0e93d3ee1509737a92621c72ac92dea78de0))
* gRPC deadlock that freezes the plugin connection under load ([#2265](https://github.com/grafana/clickhouse-datasource/issues/2265)) ([7bea76e](https://github.com/grafana/clickhouse-datasource/commit/7bea76e5e04daab3d6af29fcb3ac4c6cfe854eb0))
* **security/medium/:** update dependency glob to v14 [security] ([2b137ed](https://github.com/grafana/clickhouse-datasource/commit/2b137eda59a15fba46834409114d89d9a74251c1))
* **security/medium/:** update dependency glob to v14 [security] - abandoned ([#2268](https://github.com/grafana/clickhouse-datasource/issues/2268)) ([2b137ed](https://github.com/grafana/clickhouse-datasource/commit/2b137eda59a15fba46834409114d89d9a74251c1))

## [4.23.4](https://github.com/grafana/clickhouse-datasource/compare/v4.23.3...v4.23.4) (2026-10-29)


### 🐛 Bug Fixes

* **adhoc:** declare multiValueFilterOperators support in plugin.json ([ca4855e](https://github.com/grafana/clickhouse-datasource/commit/ca4855ed18f00c63a8b132d5ef42d4cc058f999e))
* **adhoc:** enable multiValueFilterOperators support in plugin.json ([#2218](https://github.com/grafana/clickhouse-datasource/issues/2218)) ([ca4855e](https://github.com/grafana/clickhouse-datasource/commit/ca4855ed18f00c63a8b132d5ef42d4cc058f999e))

## [4.23.3](https://github.com/grafana/clickhouse-datasource/compare/v4.23.2...v4.23.3) (2026-10-28)


### 🐛 Bug Fixes

* **driver:** close the connection pool and keep the cause when connect fails ([#2234](https://github.com/grafana/clickhouse-datasource/issues/2234)) ([9ad3679](https://github.com/grafana/clickhouse-datasource/commit/9ad367949bc5c0c3850dcd338ca5f9e54d7aa62e))
* **http:** name the FORMAT clause or HTML page behind "block decode" errors ([#2242](https://github.com/grafana/clickhouse-datasource/issues/2242)) ([1ac0318](https://github.com/grafana/clickhouse-datasource/commit/1ac0318eb0ad337ef92aba129f1983e8eddfc36f))
* **logs:** count the same rows in the builder logs volume as in the logs query ([#2236](https://github.com/grafana/clickhouse-datasource/issues/2236)) ([bb8280a](https://github.com/grafana/clickhouse-datasource/commit/bb8280a0071115865075d9e36e561f4adbef7b41))
* **logs:** show level and other fields in log details for Columns and labels maps ([#2232](https://github.com/grafana/clickhouse-datasource/issues/2232)) ([07bce6d](https://github.com/grafana/clickhouse-datasource/commit/07bce6d0edf9281770be693810dd52409b3655a0))
* **query-builder:** keep the query when changing type, database or table ([#2200](https://github.com/grafana/clickhouse-datasource/issues/2200)) ([6f89eb3](https://github.com/grafana/clickhouse-datasource/commit/6f89eb367a593ed4a02f9739b7445b2082e7341d))


### ✅ Tests

* **e2e:** bump @grafana/plugin-e2e to 3.12.0 ([#2261](https://github.com/grafana/clickhouse-datasource/issues/2261)) ([3c20297](https://github.com/grafana/clickhouse-datasource/commit/3c202971c0e1618d5a2d80a27ef536f342751191))

## [4.23.2](https://github.com/grafana/clickhouse-datasource/compare/v4.23.1...v4.23.2) (2026-10-21)


### 🐛 Bug Fixes

* **query-builder:** keep Limit when changing table or database ([#2163](https://github.com/grafana/clickhouse-datasource/issues/2163)) ([32e4f1a](https://github.com/grafana/clickhouse-datasource/commit/32e4f1a44c3c958de6aaff16b77afba3a99bdecd))


### 🤖 Continuous Integration

* update golangci-lint to 2.15.0 ([cc56d77](https://github.com/grafana/clickhouse-datasource/commit/cc56d776a1a30f392e8f4fb9a1a3818d124f329f))

## [4.23.1](https://github.com/grafana/clickhouse-datasource/compare/v4.23.0...v4.23.1) (2026-10-21)


### 🐛 Bug Fixes

* **annotations:** keep text and tags selectable on region annotations ([1e391dd](https://github.com/grafana/clickhouse-datasource/commit/1e391ddcaf695fdc6748f92cdda23f3116463a87)), closes [#2174](https://github.com/grafana/clickhouse-datasource/issues/2174)
* **annotations:** region annotations making text and tags unselectable in the column mapping ([#2175](https://github.com/grafana/clickhouse-datasource/issues/2175)) ([1e391dd](https://github.com/grafana/clickhouse-datasource/commit/1e391ddcaf695fdc6748f92cdda23f3116463a87))
* **suggestions:** suggest the paths inside JSON columns in the SQL editor ([#2206](https://github.com/grafana/clickhouse-datasource/issues/2206)) ([5b79e79](https://github.com/grafana/clickhouse-datasource/commit/5b79e7984dd38d8b4d3c71311339c2a74e4d4916))


### ♻️ Code Refactoring

* **macros:** keep the $__interval format independent of the macropro version ([#2214](https://github.com/grafana/clickhouse-datasource/issues/2214)) ([c7086a9](https://github.com/grafana/clickhouse-datasource/commit/c7086a9140c2298f0eea9c62dcd00a548059c8f6))


### ✅ Tests

* **e2e:** group specs into thematic directories and adopt the shared helpers ([#2123](https://github.com/grafana/clickhouse-datasource/issues/2123)) ([c233eb4](https://github.com/grafana/clickhouse-datasource/commit/c233eb4a20806427d658c7b38a24bd1f2d2bfd14))

## [4.23.0](https://github.com/grafana/clickhouse-datasource/compare/v4.22.1...v4.23.0) (2026-10-19)


### 🎉 Features

* **macros:** add $__fromGrafanaInterval to convert dashboard interval variables ([#2160](https://github.com/grafana/clickhouse-datasource/issues/2160)) ([a617629](https://github.com/grafana/clickhouse-datasource/commit/a6176298d279b8bb0204a5950cfb5b80b2a8001b))


### 🐛 Bug Fixes

* **adhoc:** scope ad-hoc filters to the table named in the key ([#2213](https://github.com/grafana/clickhouse-datasource/issues/2213)) ([fb47d3c](https://github.com/grafana/clickhouse-datasource/commit/fb47d3ca6163b9a8fc79292499c6d23a2714ecaf))
* **annotations:** generate valid change-detection SQL for JSON attribute columns ([#2062](https://github.com/grafana/clickhouse-datasource/issues/2062)) ([26b6982](https://github.com/grafana/clickhouse-datasource/commit/26b698211e2c7c2be63a7f0bd3600b9d2ae1b5b7))
* **deps:** resolve security vulnerabilities ([#2220](https://github.com/grafana/clickhouse-datasource/issues/2220)) ([ff48c3f](https://github.com/grafana/clickhouse-datasource/commit/ff48c3f064136f52881125b60fddcb4f4422442e))
* **logs:** otel version switching, filter toggles, and log context fixes ([#2078](https://github.com/grafana/clickhouse-datasource/issues/2078)) ([277d41a](https://github.com/grafana/clickhouse-datasource/commit/277d41aef0d170ed11686155032e6391ed38d09e))
* **macros:** accept $__timeFrom() and $__timeTo() and name the expected form in arity errors ([#2215](https://github.com/grafana/clickhouse-datasource/issues/2215)) ([bd6c2af](https://github.com/grafana/clickhouse-datasource/commit/bd6c2af35bb87dba963d84dd6a331d54192284d6))
* **queryBuilder:** convert the query when switching between single-table data sources in Explore ([#2228](https://github.com/grafana/clickhouse-datasource/issues/2228)) ([01ae280](https://github.com/grafana/clickhouse-datasource/commit/01ae2803b689c08e9749c0f9b754c5357f9d8b39))


### 📝 Documentation

* add gcx CLI query note to ClickHouse data source ([#2204](https://github.com/grafana/clickhouse-datasource/issues/2204)) ([13c746d](https://github.com/grafana/clickhouse-datasource/commit/13c746d7f3968974065fbea7142698d9133b4e72))
* describe the release-please release process in CONTRIBUTING.md ([#2238](https://github.com/grafana/clickhouse-datasource/issues/2238)) ([5efce5a](https://github.com/grafana/clickhouse-datasource/commit/5efce5acf3865a972da2223073721e71df4cf2e4))


### 🤖 Continuous Integration

* **e2e:** add quarantine split to nightly cloud E2E ([#2195](https://github.com/grafana/clickhouse-datasource/issues/2195)) ([52a1bbd](https://github.com/grafana/clickhouse-datasource/commit/52a1bbdf49260edf7ebebc8109eda68f1a164312))
* let a bundled-image dispatch opt out of the per-merge frontend ([#2219](https://github.com/grafana/clickhouse-datasource/issues/2219)) ([d1bba23](https://github.com/grafana/clickhouse-datasource/commit/d1bba235118dc02333b8c31e4df844dfeb21f208))

## [4.22.1](https://github.com/grafana/clickhouse-datasource/compare/v4.22.0...v4.22.1) (2026-10-02)


### 🐛 Bug Fixes

* always apply the Grafana row limit to query results ([#2150](https://github.com/grafana/clickhouse-datasource/issues/2150)) ([0637465](https://github.com/grafana/clickhouse-datasource/commit/06374654e7eef755cadbe667eeaab0a1adb36d44))

## [4.22.0](https://github.com/grafana/clickhouse-datasource/compare/v4.21.3...v4.22.0) (2026-09-30)


### 🎉 Features

* **adhoc:** support JSON-typed columns and escape filter values ([#2095](https://github.com/grafana/clickhouse-datasource/issues/2095)) ([90ce33e](https://github.com/grafana/clickhouse-datasource/commit/90ce33e9625228ded153af04039b64659ad7f61c))
* **dashboards:** add database selector variable to OTel dashboards ([#2080](https://github.com/grafana/clickhouse-datasource/issues/2080)) ([9c3bdb7](https://github.com/grafana/clickhouse-datasource/commit/9c3bdb7683bfa66009b15dc11d1edd0697682803))
* **dashboards:** add interval variable to control panel min interval ([#2082](https://github.com/grafana/clickhouse-datasource/issues/2082)) ([bb04001](https://github.com/grafana/clickhouse-datasource/commit/bb04001219e32222a68a7b2de3b8dc9b035e8975))
* **dashboards:** let Query Analysis read any query_log source ([#2145](https://github.com/grafana/clickhouse-datasource/issues/2145)) ([51dd076](https://github.com/grafana/clickhouse-datasource/commit/51dd07614ce20d85d54ce92fb5229fa8ed548042))
* **dashboards:** make OTel dashboards importable via datasource input ([#2081](https://github.com/grafana/clickhouse-datasource/issues/2081)) ([9a20ba8](https://github.com/grafana/clickhouse-datasource/commit/9a20ba8c588e629777d706ab2b9b3b8ed5fe278d))
* **explore:** show log volume for SQL editor queries ([37bc128](https://github.com/grafana/clickhouse-datasource/commit/37bc128036ed5df0e6f1b1c0096d5f7ecb70a118)), closes [#2112](https://github.com/grafana/clickhouse-datasource/issues/2112)
* **logs:** browse and filter by any log table column ([#2108](https://github.com/grafana/clickhouse-datasource/issues/2108)) ([c88708c](https://github.com/grafana/clickhouse-datasource/commit/c88708cd5f4c85ec4fe0375463f094ae6d9317c5))
* **query:** add a per-query min interval override ([#2149](https://github.com/grafana/clickhouse-datasource/issues/2149)) ([3fe9c39](https://github.com/grafana/clickhouse-datasource/commit/3fe9c396160cba30a88942f908a11b3352614b86))
* **traces:** accept human-friendly units in the Duration filter ([#2135](https://github.com/grafana/clickhouse-datasource/issues/2135)) ([6351016](https://github.com/grafana/clickhouse-datasource/commit/63510165e2d87ef578000ff1ce55011b519e5741))


### 🐛 Bug Fixes

* **adhoc:** resolve ad-hoc filter table with the ClickHouse parser ([#1936](https://github.com/grafana/clickhouse-datasource/issues/1936)) ([7335492](https://github.com/grafana/clickhouse-datasource/commit/733549218aa5b76e41c3bf92f5cc1ef5803f0f67))
* **adhoc:** support Grafana's built-in multi-value ad hoc operators ([#2181](https://github.com/grafana/clickhouse-datasource/issues/2181)) ([9dc2e67](https://github.com/grafana/clickhouse-datasource/commit/9dc2e67fecad625dfca773d34de3e3fd6218879c))
* **autocomplete:** stop offering NULL when the typed prefix rules it out ([#2156](https://github.com/grafana/clickhouse-datasource/issues/2156)) ([061fca2](https://github.com/grafana/clickhouse-datasource/commit/061fca27f509ff5de3ba232c7b29acd668388e3d))
* **dashboards:** quote template variables in bundled dashboards ([#2083](https://github.com/grafana/clickhouse-datasource/issues/2083)) ([ec147cf](https://github.com/grafana/clickhouse-datasource/commit/ec147cf421fe17e59b8c6571bba840f0afe2ceea))
* **settings:** apply connection pool settings from the data source config ([#2180](https://github.com/grafana/clickhouse-datasource/issues/2180)) ([4429dc8](https://github.com/grafana/clickhouse-datasource/commit/4429dc8e0097976aa4cfb494afa74380b28af6dc))
* warn when time series queries include Map/Array/JSON columns ([#2136](https://github.com/grafana/clickhouse-datasource/issues/2136)) ([717f5be](https://github.com/grafana/clickhouse-datasource/commit/717f5be782820388743d3fd57af365d12cb323d4))


### ✅ Tests

* bind the proxy on an ephemeral port and inherit the Cloud expect timeout ([#2168](https://github.com/grafana/clickhouse-datasource/issues/2168)) ([1bc1f7e](https://github.com/grafana/clickhouse-datasource/commit/1bc1f7e3162f3f10763f4a108012fe154c426501))
* **e2e:** add shared E2E helpers ([#2122](https://github.com/grafana/clickhouse-datasource/issues/2122)) ([10b0944](https://github.com/grafana/clickhouse-datasource/commit/10b094480b8c0f0eac5293cfa5837897b6150b5b))
* **e2e:** let the config editor wait inherit the Cloud expect timeout ([#2176](https://github.com/grafana/clickhouse-datasource/issues/2176)) ([fb4346c](https://github.com/grafana/clickhouse-datasource/commit/fb4346c9d0d41ff7576d7724dcfe91fc3a882d0b))
* **e2e:** remount the SQL editor in document so the dedupe test can fail ([#2157](https://github.com/grafana/clickhouse-datasource/issues/2157)) ([c2d9a7e](https://github.com/grafana/clickhouse-datasource/commit/c2d9a7e7596801ff1259ff55f71948b49a6ad48f))
* **e2e:** run a query through the backend on Cloud runs ([#2194](https://github.com/grafana/clickhouse-datasource/issues/2194)) ([60f8cf7](https://github.com/grafana/clickhouse-datasource/commit/60f8cf78f6adbe8f0cd6dddc78b269e8ac9ecf0e))
* **settings:** fail when a Settings field has no parsing branch ([#2184](https://github.com/grafana/clickhouse-datasource/issues/2184)) ([ae1ef82](https://github.com/grafana/clickhouse-datasource/commit/ae1ef821927a4ca4d9636bd445fc50cb4f94785c))
* **suggestions:** guard the internal-function filter against origin-only matching ([#2154](https://github.com/grafana/clickhouse-datasource/issues/2154)) ([2ec7da0](https://github.com/grafana/clickhouse-datasource/commit/2ec7da055f15a383e6dc0f305a06b75eef8535f5))


### 🤖 Continuous Integration

* **otel:** add scheduled canary for collector schema drift ([#2018](https://github.com/grafana/clickhouse-datasource/issues/2018)) ([bebeb48](https://github.com/grafana/clickhouse-datasource/commit/bebeb48712475fcb81a3a576e64bb1c8a4c33c39))

## [4.21.3](https://github.com/grafana/clickhouse-datasource/compare/v4.21.2...v4.21.3) (2026-09-15)


### 🐛 Bug Fixes

* **deps:** bump brace-expansion override to 5.0.9 ([4d58c70](https://github.com/grafana/clickhouse-datasource/commit/4d58c70f23e22f88fcb404136c4508eb9b9a48cb))
* **deps:** bump brace-expansion to resolve HIGH severity CVEs ([#2166](https://github.com/grafana/clickhouse-datasource/issues/2166)) ([4d58c70](https://github.com/grafana/clickhouse-datasource/commit/4d58c70f23e22f88fcb404136c4508eb9b9a48cb))
* **deps:** update backend dependencies ([#2120](https://github.com/grafana/clickhouse-datasource/issues/2120)) ([84c172a](https://github.com/grafana/clickhouse-datasource/commit/84c172abeae068bfd9ed31b3ffd8df9d4d8b4585))
* trace logs linking with timeframe ([#2111](https://github.com/grafana/clickhouse-datasource/issues/2111)) ([801725f](https://github.com/grafana/clickhouse-datasource/commit/801725f674249600a3204b65eee8bbc3037c1457))


### 🤖 Continuous Integration

* forward the bundled pipeline's ref input on manual dispatch ([#2148](https://github.com/grafana/clickhouse-datasource/issues/2148)) ([3d00b58](https://github.com/grafana/clickhouse-datasource/commit/3d00b5820a0e51f184b48d4718f50f070baa03f9))

## [4.21.2](https://github.com/grafana/clickhouse-datasource/compare/v4.21.1...v4.21.2) (2026-09-01)


### 🐛 Bug Fixes

* **autocomplete:** show query macros instead of ClickHouse internal functions ([#2153](https://github.com/grafana/clickhouse-datasource/issues/2153)) ([4b1f085](https://github.com/grafana/clickhouse-datasource/commit/4b1f085bc3c340663c0bd63d48fbd83301b9bb7e))

## [4.21.1](https://github.com/grafana/clickhouse-datasource/compare/v4.21.0...v4.21.1) (2026-08-27)


### 🐛 Bug Fixes

* **pdc:** apply TLS to native protocol connections made through PDC ([#2146](https://github.com/grafana/clickhouse-datasource/issues/2146)) ([8ee9a17](https://github.com/grafana/clickhouse-datasource/commit/8ee9a1732e00db79bee9d1e808899a0fd5e6324a))

## [4.21.0](https://github.com/grafana/clickhouse-datasource/compare/v4.20.0...v4.21.0) (2026-08-27)


### 🎉 Features

* add time series statement macros ($__columns, $__rateColumns, $__perSecondColumns, $__increaseColumns, $__lttb) ([#2019](https://github.com/grafana/clickhouse-datasource/issues/2019)) ([d90dbb1](https://github.com/grafana/clickhouse-datasource/commit/d90dbb172b72cd352d911092639345bdd89b9d31))
* **auth:** add Forward OAuth Identity authentication ([#1987](https://github.com/grafana/clickhouse-datasource/issues/1987)) ([769e1bd](https://github.com/grafana/clickhouse-datasource/commit/769e1bd47d97d78595d8d8b1b71dabc6c7023e59))
* **dashboards:** add JSON-schema OTel logs dashboard ([#2084](https://github.com/grafana/clickhouse-datasource/issues/2084)) ([39c6261](https://github.com/grafana/clickhouse-datasource/commit/39c62614b9b411025daaeb1ca19aaa1e5e811be1))


### 🐛 Bug Fixes

* **adhoc:** single-table sources, stateless Map keys, and pre-24.3 discovery ([#2079](https://github.com/grafana/clickhouse-datasource/issues/2079)) ([b915269](https://github.com/grafana/clickhouse-datasource/commit/b91526902a20870e91db45f07f38863cb73b70b2))
* **config:** v1/v2 editor validation, Map keys switch, and feature toggle fixes ([#2076](https://github.com/grafana/clickhouse-datasource/issues/2076)) ([9b087dd](https://github.com/grafana/clickhouse-datasource/commit/9b087dd66da42a13401148c18a28ee0527ac9076))
* **dashboards:** annotation presets, free-text search, and datasource ref fixes ([#2077](https://github.com/grafana/clickhouse-datasource/issues/2077)) ([8225d94](https://github.com/grafana/clickhouse-datasource/commit/8225d9463c162b1fa678ca08a34a6a4aeaaae70d))
* **deps:** update backend dependencies ([#2089](https://github.com/grafana/clickhouse-datasource/issues/2089)) ([afa6962](https://github.com/grafana/clickhouse-datasource/commit/afa6962e69f580234abbcba197651b64dda16d30))
* **logs:** apply log message search to logs volume and sample queries ([#2092](https://github.com/grafana/clickhouse-datasource/issues/2092)) ([d95e79b](https://github.com/grafana/clickhouse-datasource/commit/d95e79bf576d82a0002495dff11bbafe4f5f46d1))
* **macros:** preserve backtick identifiers and dollar-quoted literals ([#2045](https://github.com/grafana/clickhouse-datasource/issues/2045)) ([6a565ed](https://github.com/grafana/clickhouse-datasource/commit/6a565edbfadb5010b644965a57bca6cfd49b09ec))
* **queryBuilder:** compact editor, filter popover, and column auto-detection fixes ([#2073](https://github.com/grafana/clickhouse-datasource/issues/2073)) ([431359a](https://github.com/grafana/clickhouse-datasource/commit/431359a6fea1b89364d0eef198d2b10624c95014))
* **query:** surface frontend query processing errors instead of hanging panels ([#2090](https://github.com/grafana/clickhouse-datasource/issues/2090)) ([c003a5d](https://github.com/grafana/clickhouse-datasource/commit/c003a5dc1066bc9ad8814d90d821ed96d7aa3cc8))
* **schema:** honour the plugin cache settings in schema resource responses ([#2063](https://github.com/grafana/clickhouse-datasource/issues/2063)) ([13e8b3b](https://github.com/grafana/clickhouse-datasource/commit/13e8b3b7da77e1b76b539f84b75f69d59854097d))
* **traces:** trace-ID lookup, companion-table validation, and span-link fixes ([#2075](https://github.com/grafana/clickhouse-datasource/issues/2075)) ([83f8d10](https://github.com/grafana/clickhouse-datasource/commit/83f8d108aa96a67609a82e1d599ee36905af1cab))
* **variables:** forward scoped variables and filter missing Map keys ([#2074](https://github.com/grafana/clickhouse-datasource/issues/2074)) ([8370829](https://github.com/grafana/clickhouse-datasource/commit/837082975a1b944e3b8b500fc52aa7c266fb0d56))


### 📝 Documentation

* ClickHouse quarterly update (FY27 Y3) ([#2114](https://github.com/grafana/clickhouse-datasource/issues/2114)) ([f26229a](https://github.com/grafana/clickhouse-datasource/commit/f26229a22f984f14c470a215c9ce8e083c4f7718))


### ✅ Tests

* **e2e:** default Playwright video off ([#2129](https://github.com/grafana/clickhouse-datasource/issues/2129)) ([923183e](https://github.com/grafana/clickhouse-datasource/commit/923183eca44a829ccce546da4adf8d8e50710d9d))
* **e2e:** raise cloud-run timeouts to fix nightly cron flakiness ([#2121](https://github.com/grafana/clickhouse-datasource/issues/2121)) ([1327901](https://github.com/grafana/clickhouse-datasource/commit/1327901fd32fe03a9779f09fdbedf5e2b4e30738))


### 🤖 Continuous Integration

* add a dispatch-only caller for the bundled image pipeline ([#2134](https://github.com/grafana/clickhouse-datasource/issues/2134)) ([1d04063](https://github.com/grafana/clickhouse-datasource/commit/1d04063a31fb30f9582cd0b3aeaacb7d350b0dcf))
* **cron:** notify Slack on Cloud E2E failure ([#2117](https://github.com/grafana/clickhouse-datasource/issues/2117)) ([0ec6744](https://github.com/grafana/clickhouse-datasource/commit/0ec674428ed1b4b290e4455c0750a56d743f1aa3))
* **cron:** pass run-stage to the Cloud E2E workflow for DER labelling ([#2107](https://github.com/grafana/clickhouse-datasource/issues/2107)) ([03f906f](https://github.com/grafana/clickhouse-datasource/commit/03f906f386aa0bfbd6bf83b52e110bd0385c5d59))
* enforce conventional commit pr titles and adopt release-please ([#2015](https://github.com/grafana/clickhouse-datasource/issues/2015)) ([df673cc](https://github.com/grafana/clickhouse-datasource/commit/df673cc1d9322899d193047e8f8dbc9178bfd592))
* ship every merge to dev0 through the bundled pipeline ([#2140](https://github.com/grafana/clickhouse-datasource/issues/2140)) ([d092bee](https://github.com/grafana/clickhouse-datasource/commit/d092bee8ea1dc494c7750f6d015d7e74f950713e))
* trigger the full bundled rollout when a release is published ([#2143](https://github.com/grafana/clickhouse-datasource/issues/2143)) ([511324d](https://github.com/grafana/clickhouse-datasource/commit/511324d20dd1f689ba5e0d3eb1b1834e5b95d18b))
* use shared reusable add-to-project workflow ([#2088](https://github.com/grafana/clickhouse-datasource/issues/2088)) ([2be5f6a](https://github.com/grafana/clickhouse-datasource/commit/2be5f6aec88290ea0c7f732558a7a70b6e0259b3))
* use shared reusable stale workflow ([#2087](https://github.com/grafana/clickhouse-datasource/issues/2087)) ([bfbea5e](https://github.com/grafana/clickhouse-datasource/commit/bfbea5e3ab488c0907c1b8107c858bbe95a44019))

## 4.20.0

### Features

- Add `1.3.0` OTel schema version to support `opentelemetry-collector-contrib` clickhouseexporter `v0.151.0`+, which removed the `TimestampTime` column from `otel_logs`. The `latest` selector now points to this schema; existing data sources continue to use `1.2.9` until manually updated (#1882)
- Auto-detect the OTel logs schema version from the table's columns when the version selector is on `auto (latest)`, removing the manual version pick for the common case. Pinned versions are unchanged (#1900)
- Add optional Row Capacity Hint setting for large query responses (#2014)

### Fixes

- Fix dashboard query variables that return numeric or numeric-looking string values (for example `toString(toUnixTimestamp(...))`) failing to resolve with "Couldn't find any field of type string in the results" (#2021)
- Expand macros nested inside another macro's arguments (#2043)
- Don't break variable loading when `version()` returns no rows (#2023)
- Correct and align attribute filters added from the log view (#2020)
- Handle NaN/Inf in Tuple, Map and Nested JSON conversion (#2002)
- Dependency updates (#2012, #2013)

### Refactors

- Expand macros via the sqlds Interpolator extension point (#2008)
- Unify the converter type registry behind generic builders (#1990)

## 4.19.0

### Features

- Compact query mode for single-table data sources (#1841)
- Pre-built OpenTelemetry dashboards for logs, traces, and per-service deep dives (#1869)
- Guided variable editor with column values and Map-key support (#1868)
- Preset-driven annotation editor with change detection (#1922)
- SchemaPicker for cascading schema navigation in the query builder (#1828)
- Group OTel attributes in log details (#1829)
- Native type support for SimpleAggregateFunction numeric/bool/date columns (#1928)
- Implement DataSourceWithToggleableQueryFiltersSupport interface (#1824)

### Fixes

- Ad-hoc: stop Map-key filters colliding across columns; bound free-form Map-key probe (#1993)
- Traces: recover OTel columns on schema-fetch failure and guard compact SQL switch (#1992)
- Traces: only apply the trace-ID timestamp optimization when the companion has Start/End/TraceId columns (#1994)
- Traces: prevent crash when running Traces queries on older Grafana (#1937)
- Traces: preserve trace-ID link optimization on cold cache (#1919)
- Traces: prevent crash on raw-SQL queries with a trace_id column (#1920)
- Macros: preserve macros in queries with backslash-escaped string literals (#1991)
- Config: restore inline required-field validation for host/port on default installs (#1995)
- Render SimpleAggregateFunction string columns correctly (#1927)
- Fix datasource variable refs in Data Analysis dashboard (#1896)

### Refactors

- Config: migrate the ClickHouse config page design to OpenFeature (#1921)
- Macros: adopt grafana/macropro as the macro engine (#1802)

## 4.18.0

### Features

- Introduce single-table mode for logs and traces configuration (#1832)
- Auto-detect log/trace column roles by conventional names (#1791)
- Add JSON attributes (tags) support (#1866)

### Performance

- Decouple trace ID lookup optimization from OTel mode (#1786)

### Fixes

- Bound Map-key probe to avoid full-column scans in ad-hoc filters (#1885)
- Open the linked trace when following a span link (#1890)
- Default trace optimization to true (#1853)
- Support Map-typed columns in ad-hoc filters (#1793)
- Support scope variables in the datasource (#1840)
- Support JSON column filters and JSON-typed trace tags (#1792)
- Preserve `grafanaDependency` compatibility with Grafana prereleases (#1892)
- Remove Grafana 13 hard-break call sites (#1861)
- Trim whitespace from host setting (#1830, #1831)
- Dependency updates

## 4.17.1

### Fixes

- Dependency updates

## 4.17.0

### Features

- Allow `$__adhocFilters` macro to work with multiple tables (#1757)

### Performance

- Hold a single `*sql.DB` on `SchemaProvider` and dispose it with the instance (#1819)

### Fixes

- Dedupe autocomplete suggestions and dispose Monaco providers on unmount (#1820)
- Map adhoc regex operators to `REGEXP` instead of `ILIKE` (#1794)
- Close `*sql.DB` after each schema introspection query (#1818)
- Dependency updates

## 4.16.0

### Features

- Explain column roles in logs/traces/timeseries query builders (#1790)
- Cache system.tables/columns schema introspection with single flight (#1787)

### Fixes

- Drop LIMIT from single-trace span query (#1795)
- Forward X-Grafana-User header to ClickHouse when enabled (#1797)
- Fix slow traceId lookup (#1705)
- Replace `js-sql-parser` with existing ClickHouse lexer for SQL validation (#1778)
- Match column suggestions case-insensitively in autocomplete (#1779)
- Dependency updates

## 4.15.0

### Features

- Add LogsSample supplemental query, remove deprecated getDataProvider (#1744)
- Add Grafana query metadata support (#1743)
- Allow disabling logs and trace links (#1754)
- Improve query modification (#1738)
- Add initial support for SQL abstractions (dsAbstraction) (#1756)
- Add OpenTelemetry instrumentation (#1734)
- Add field config to trace search results for better default display (#1733)
- Add filterQuery method to datasource (#1732)
- Support grouping orderBy columns by their column hint values (#1695)
- Bump Grafana minimum version to v11.6.0 (#1753)

### Fixes

- Fix log context field returning labels (#1737)
- Fix additional settings config bug (#1630)
- Dependency updates

## 4.14.1

### Features

- Extract `Map` value type for `mapKey` filter in `getFilters` (#1694)

### Fixes

- Dependency updates

## 4.14.0

### Features

- Add FilterTime hint to enable multi-timestamp log filtering/sorting (#1642)
- Skip OTel trace time range optimization when trace timestamp table does not exist (#1663)

### Fixes

- Dependency updates
- Add separate columns for Resource/Scope/Log Attributes (#1560)
- Fix panic when configuring datasource with numeric timeout values (#1559)

## 4.13.0

### Features

- Support for hiding table names in ad-hoc filters (#1493)
- Allow manual placement of ad-hoc filters (#1488)
- Add support for Nullable(Enum8/16) column types (#1523)
- Add dashboard variable to control AdHoc filter syntax (#1464)

### Fixes

- Fix generating query with column names containing colons (#1538)
- Update config HTTPS language (#1537)
- Dependency updates

## 4.12.0

### Features

- Support log volume queries for the SQL editor. Note that this will only work for Grafana versions >= 12.4.0 (#1475)
- Support columns with `.` in ad-hoc filters (#1481)

### Fixes

- Dependency updates

## 4.11.4

## Fixes

- Fix view logs link in Explore and Dashboards (#1462)
- Fix filter for map type LogLabels (#1456)
- Temporarily disable slow JSON suggestions function (#1468)
- Dependency updates

## 4.11.3

### Fixes

- Fix config UI bugs (#1409) and update design (#1422)
- Dependency updates

## 4.11.2

### Features

- Second part of redesigned ClickHouse config page (behind newClickhouseConfigPageDesign) (#1387)

### Fixes

- Improved error classification to mark all ClickHouse errors as downstream errors, including errors wrapped in HTTP response bodies and multi-error chains (#1405)
- Dependency updates

## 4.11.1

### Fixes

- All Clickhouse errors are marked as downstream errors for Grafana (#1378)

## 4.11.0

### Features

- Merge OpenTelemetry resource/scope/log attributes into a unified Labels column in Logs (#1369)
- First part of redesigned ClickHouse config page with sidebar navigation and collapsible sections (behind newClickhouseConfigPageDesign) (#1370)

### Fixes

- Fix ad-hoc filter application with templated target tables (#1241)
- Fix column sorting by formatting bytes in Grafana (#1352)
- Fix events and links not displaying correctly for table view queries (#1345)
- Dependency updates

## 4.10.2

### Fixes

- Fix Ad-Hoc filters for variable datasources #1330
- Fix switching between SQL Editor and Query Builder #1337
- Fix large JSON objects + complex JSON types #1326
- Configuration fixes related to row limit implementation #1294
- Fix bug where switched to logs query type errored #1341
- Dependency updates

## 4.10.1

### Fixes

- Bump grafana/plugin-actions from ff169fa386880e34ca85a49414e5a0ff84c3f7ad to b788be6746403ff9bae26d5e800794f2a5620b4c (#1286)
- Bump cspell from 9.0.2 to 9.1.1 (#1278)

## 4.10.0

### Features

- Ad-hoc queries: Allow to filter by values inside the map (#1265)

### Fixes

- Fix ad-hoc filter application with templated target tables (#1241)
- Dependency updates

## 4.9.1

### Fixes

- Error logging fix

## 4.9.0

### Features

- Add support for the Grafana `row_limit` [configuration setting](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/#row_limit).
- Add support for kind, status, instrumentation library, links, events and state data for traces (#1043, #1208)
- Cancel JSON paths query after 10s (#1206)
- SQL Editor now suggests database, table, column, and function names while typing (#1204)
- Add SQL Formatter button + shortcut for making long queries more readable in the editor (#1205)

### Fixes

- Fixed "run query" shortcut from running stale query (#1205)
- Dependency updates

## 4.8.2

### Fixes

- Dependency updates

## 4.8.1

### Fixes

- Dependency updates

## 4.8.0

### Features

- Enable CtrlCmd + Enter keyboard shortcut to Run Query (#1158)

### Fixes

- Refactor `MutateResponse` function and PDC dialler creation (#1155)
- Refactor `clickhouse.Connect` to improve context cancellation handling (#1154)
- Prevent usage of failed connections and improve connection management (#1156). Please note that following this change, the following limits will be set. Although we believe these limits are reasonable, you can adjust them in the datasource settings if needed:
  - `MaxOpenConns` to 50.
  - `MaxIdleConns` to 25.
  - `ConnMaxLifetime` to 5 minutes.
- Dependency updates

## 4.7.0

### Features

- Add JSON column sub-paths to column selection in query builder
- Added events support in trace detail view.(https://github.com/grafana/clickhouse-datasource/pull/1128)

## 4.6.0

### Features

- Add support for new Variant, Dynamic, and JSON types (https://github.com/grafana/clickhouse-datasource/pull/1108)

### Fixes

- Optimized performance for log volumes processing using ClickHouse `multiSearchAny`

## 4.5.1

### Fixes

- Dependency updates

## 4.5.0

### Features

- Implemented log context for log queries
- Added configuration options for log context columns
- Queries parsed from the SQL editor will now attempt to re-map columns into their correct fields for Log and Trace queries.
- Added support for IN operator in adhoc filters

### Fixes

- Fixed and enhanced the logic for parsing a query back into the query builder.

## 4.4.0

### Features

- Added "Labels" column selector to the log query builder
- Datasource OTel configuration will now set default table names for logs and traces.

### Fixes

- Added warning for when `uid` is missing in provisioned datasources.
- Map filters in the query builder now correctly show the key instead of the column name
- Updated and fixed missing `system.dashboards` dashboard in list of dashboards
- Updated the duration value in example traces dashboard to provide useful information
- Fix to display status codes from spans in trace queries (#950)

## 4.3.2

### Fixes

- Optimized performance for types dependent on the JSON converter
- Dependency updates

## 4.3.1

### Features

- Added preset dashboard from `system.dashboards` table

### Fixes

- Fix trace start times in trace ID mode (#900)
- Fixed OTel dashboard that waa failing to import (#908)

## 4.3.0

### Features

- Added OpenTelemetry dashboard (#884)

### Fixes

- Fix support for LowCardinality strings (#857)
- Update trace queries to better handle time fields (#890)
- Dependency bumps

## 4.2.0

### Features

- Added `$__dateTimeFilter()` macro for conveniently filtering a PRIMARY KEY composed of Date and DateTime columns.

## 4.1.0

### Features

- Added the ability to define column alias tables in the config, which simplifies query syntax for tables with a known schema.

## 4.0.8

### Fixes

- Fixed `IN` operator escaping the entire string (specifically with `Nullable(String)`), also added `FixedString(N)` (#830)
- Fixed query builder filter editor on alert rules page (#828)

## 4.0.7

- Upgrade dependencies

## 4.0.6

### Fixes

- Add support for configuring proxy options from context rather than environment variables (supported by updating `sqlds`) (#799)

## 4.0.5

### Fixes

- Fixed converter regex for `Nullable(IP)` and `Nullable(String)`. It won't match to `Array(Nullable(IP))` or `Array(Nullable(String))` any more. (#783)
- Updated `grafana-plugin-sdk-go` to fix a PDC issue. More details [here](https://github.com/grafana/grafana-plugin-sdk-go/releases/tag/v0.217.0) (#790)

## 4.0.4

### Fixes

- Changed trace timestamp table from the constant `otel_traces_trace_id_ts` to a suffix `_trace_id_ts` applied to the current table name.

## 4.0.3

### Features

- Added `$__fromTime_ms` macro that represents the dashboard "from" time in milliseconds using a `DateTime64(3)`
- Added `$__toTime_ms` macro that represents the dashboard "to" time in milliseconds using a `DateTime64(3)`
- Added `$__timeFilter_ms` macro that uses `DateTime64(3)` for millisecond precision time filtering
- Re-added query type selector in dashboard view. This was only visible in explore view, but somehow it affects dashboard view, and so it has been re-added. (#730)
- When OTel is enabled, Trace ID queries now use a skip index to optimize exact ID lookups on large trace datasets (#724)

### Fixes

- Fixed performance issues caused by `$__timeFilter` using a `DateTime64(3)` instead of `DateTime` (#699)
- Fixed trace queries from rounding span durations under 1ms to `0` (#720)
- Fixed AST error when including Grafana macros/variables in SQL (#714)
- Fixed empty builder options when switching from SQL Editor back to Query Editor
- Fix SQL Generator including "undefined" in `FROM` when database isn't defined
- Allow adding spaces in multi filters (such as `WHERE .. IN`)
- Fixed missing `AND` keyword when adding a filter to a Trace ID query

## 4.0.2

### Fixes

- Fixed migration script not running when opening an existing v3 config

## 4.0.1

### Fixes

- Set `protocol` to `native` by default in config view. Fixes the "default port" description.

## 4.0.0

### Features

Version 4.0.0 contains major revisions to the query builder and datasource configuration settings.

#### Query Builder

- Completely rebuilt query builder to have specialized editors for Table, Logs, Time Series, and Traces.
- Completely rebuilt SQL generator to support more complicated and dynamic queries.
- Updated query builder options structure to be clearer and support more complex queries.
- Updated database/table selector to be in a more convenient location. Database and table options are automatically selected on initial load.
- Upgraded query builder state management so queries stay consistent when saving/editing/sharing queries.
- Separated Table and Time Series query builders. Table view operates as a catch-all for queries that don't fit the other query types.
- Combined "format" into the query type switcher for simplicity. The query tab now changes the builder view and the display format when on the Explore page. This includes the raw SQL editor.
- Added an OTEL switch for logs and trace views. This will allow for quicker query building for those using the OTEL exporter for ClickHouse.
- Updated Time Series query builder with dedicated Time column. Default filters are added on-load.
- Added an `IS ANYTHING` filter that acts as a placeholder for easily editing later (useful for query templates/bookmarks on the Explore page.)
- Added better support for Map types on the Filter editor.
- LIMIT editor can now be set to 0 to be excluded from the query.
- Table and Time Series views now have a simple / aggregate mode, depending on the query complexity.
- Updated the logs histogram query to use the new query builder options and column hints.
- Added Logs query builder with dedicated Time, Level, and Message columns. Includes OTEL switch for automatically loading OTEL schema columns. Default filters are added on-load.
- Added Trace query builder with dedicated trace columns. Includes OTEL switch for automatically loading OTEL schema columns. Default filters are added on-load.
- Updated data panel filtering to append filters with column hints. Visible in logs view when filtering by a specific level. Instead of referencing a column by name, it will use its hint.
- Order By now lists aggregates by their full name + alias.
- Order By column allows for custom value to be typed in.
- Aggregate column name allows for custom value to be typed in.
- Filter editor allows for custom column names to be typed in.
- Increased width of filter value text input.
- Columns with the `Map*` type now show a `[]` at the end to indicate they are complex types. For example, `SpanAttributes[]`.
- Filter editor now has a dedicated field for map key. You can now select a map column and its key separately. For example, `SpanAttributes['key']`.
- Map types now load a sample of options when editing the `key` for the map. This doesn't include all unique values, but for most datasets it should be a convenience.
- Added column hints, which offers better linking across query components when working with columns and filters. For example, a filter can be added for the `Time` column, even without knowing what the time column name is yet. This enables better SQL generation that is "aware" of a column's intended use.

### Plugin Backend

- Added migration logic for `v3` configs going to `v4+`. This is applied when the config is loaded when building a database connection.
- `$__timeFilter`, `$__fromTime`, and `$__toTime` macros now convert to `DateTime64(3)` for better server-side type conversion. Also enables millisecond precision time range filtering.

#### Datasource Configuration

- Added migration script for `v3.x` configurations to `v4+`. This runs automatically when opening/saving the datasource configuration.
- Renamed config value `server` to `host`.
- Renamed config value `timeout` to the more specific `dial_timeout`.
- Updated labeling for port selection. The default port will now change depending on native/http and secure/unsecure setting.
- Rearranged fields and sections to flow better for initial setup of a new datasource.
- Added plugin version to config data for easier config version migrations in the future.
- Added fields for setting default values for database/table.
- Added section for setting default log database/table/columns. Includes OTEL. These are used when using the log query builder.
- Added section for setting default trace database/table/columns. Includes OTEL. These are used when using the trace query builder.
- Added OTEL switches for logs/traces for quicker query building. OTEL defaults to the latest version, and will auto update if kept on this setting.
- Increased width of inputs for typically long values (server URL, path, etc.)
- Allow adding custom HTTP headers with either plain text or secure credentials. [#633](https://github.com/grafana/clickhouse-datasource/pull/633)
- Add `path` setting to specify an additional URL path when using the HTTP protocol. [#512](https://github.com/grafana/clickhouse-datasource/pull/512)

### Fixes

- Queries will now remain consistent when reloading/editing a previously saved query.
- Fixed default Ad-Hoc filters. [#650](https://github.com/grafana/clickhouse-datasource/pull/650)
- Fixed Ad-Hoc filters parsing numeric fields. [#629](https://github.com/grafana/clickhouse-datasource/pull/629)
- Fixed majority of usability quirks with redesigned query builder.

### Upgrades

- Updated all dependencies to latest compatible versions (Includes Dependabot PRs)

## 3.3.0

### Features

- Support Point geo data type.

### Fixes

- Fix timeInterval_ms macro.
- Fix Table summary and Parts over time panels in Data Analysis dashboard.

### Upgrades

- Upgrade [grafana-plugin-sdk-go](https://github.com/grafana/grafana-plugin-sdk-go).

## 3.2.0

### Features

- Add `timeInterval_ms` macro to allow higher precision queries on DateTime64 columns. [#462](https://github.com/grafana/clickhouse-datasource/pull/462).

### Fixes

- Ensure databases, tables, and columns are escaped correctly. [#460](https://github.com/grafana/clickhouse-datasource/pull/460).
- Fix conditionAll handling. [#459](https://github.com/grafana/clickhouse-datasource/pull/459).
- Fix support for ad-hoc regexp filters: `=~`, `!~` [#414](https://github.com/grafana/clickhouse-datasource/pull/414).
- Do not create malformed adhoc filters [#451](https://github.com/grafana/clickhouse-datasource/pull/451). invalid values will be ignored.
- Fix auto formatting by reverting to table correctly. [#469](https://github.com/grafana/clickhouse-datasource/pull/469).
- Fix parsing of numeric configuration values in `yaml` file. [#456](https://github.com/grafana/clickhouse-datasource/pull/456).

## 3.1.0

- Stable release of v3.0.4-beta

## 3.0.4-beta

- Update Grafana dependencies to >=v9.0.0
- **Feature** - [Add support for the secure socks proxy](https://github.com/grafana/clickhouse-datasource/pull/389)

## 3.0.3-beta

- Update ClickHouse driver to v2.9.2

## 3.0.2-beta

- Custom ClickHouse settings can be set in data source settings. [Allow passing custom ClickHouse settings in datasource](https://github.com/grafana/clickhouse-datasource/pull/366)
- Histogram UI fixes [Histogram UI fixes](https://github.com/grafana/clickhouse-datasource/pull/363)
  - Support filter/filter out logs view actions
  - Fix undefined database name by default
  - Reset level and time field properly on table/database change
  - Make it possible to clear the level field (so the histogram will render without grouping by level)
  - Fix filter value that gets stuck in the UI
- Tracing dashboard added to default dashboards. [Tracing dashboard ](https://github.com/grafana/clickhouse-datasource/pull/336)

## 3.0.1-beta

- Users on v8.x of Grafana are encouraged to continue to use v2.2.0 of the plugin.
- Users of Grafana v9.x can use v3 however it is beta and may contain bugs.

## 3.0.0

- **Feature** - [Logs volume histogram support](https://github.com/grafana/clickhouse-datasource/pull/352)
- **Chore** - Update clickhouse-go to v2.8.1

## 2.2.1

- **Chore** - Backend binaries compiled with latest go version 1.20.4
- Custom ClickHouse settings can be set in data source settings. Allow passing custom [ClickHouse settings in datasource](https://github.com/grafana/clickhouse-datasource/pull/371)
- Standard Golang HTTP proxy environment variables support (`HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`). See [FromEnvironment](https://pkg.go.dev/golang.org/x/net/http/httpproxy#FromEnvironment) for more information. If the Grafana instance is started with one of these env variables, the driver will automatically load them now.

## 2.2.0

- **Feature** - [Support format dropdown and support for rendering traces](https://github.com/grafana/clickhouse-datasource/pull/329)

## 2.1.1

- **Fix** - [Date and Date32 type normalization with user's timezone](https://github.com/grafana/clickhouse-datasource/pull/314)

## 2.1.0

- **Fix** - Quote table names with dots by @slvrtrn in https://github.com/grafana/clickhouse-datasource/pull/298
- Add a predefined TimeRange filter if there is at least one DateTime\* column by @slvrtrn in https://github.com/grafana/clickhouse-datasource/pull/304

## 2.0.7

- **Fix** - Empty template variables used with the conditionalAll macro work the same as selecting All. [Allow empty Inputs for $\_\_conditionalAll](https://github.com/grafana/clickhouse-datasource/issues/262)
- **Fix** - Intervals are limited to 1 second. [limit $\_\_interval_s to at least 1 second](https://github.com/grafana/clickhouse-datasource/pull/270)
- **Chore** - Bump ClickHouse go API to v2.5.1 [Bump github.com/ClickHouse/clickhouse-go/v2 from 2.4.3 to 2.5.1](https://github.com/grafana/clickhouse-datasource/pull/283)

## 2.0.6

- **Chore** - Backend binaries compiled with latest go version 1.19.4
- **Chore** - Backend grafana dependencies updated to latest version
- **Chore** - Clickhouse-go client updated to [v2.4.3](https://github.com/ClickHouse/clickhouse-go/blob/main/CHANGELOG.md#243-2022-11-30)

## 2.0.5

- **Chore** - Update sqlds to 2.3.17 which fixes complex macro queries
- **Chore** - Backend grafana dependency updated
- **Fix** - Allow default protocol toggle value when saving in settings

## 2.0.4

- **Fix** - Query builder: allow custom filter values for fields with [`Map`](https://clickhouse.com/docs/en/sql-reference/data-types/map/) type

## 2.0.3

- **Chore** - Backend binaries compiled with latest go version 1.19.3
- **Chore** - Backend grafana dependencies updated

## 2.0.2

- **Feature** - Update sqlds to 2.3.13 which fixes some macro queries

## 2.0.1

- **Bug** - Now works with Safari. Safari does not support regex look aheads

## 2.0.0

- **Feature** - Upgrade driver to support HTTP
- **Feature** - Changed how ad hoc filters work with a settings option provided in CH 22.7
- **Feature** - Conditional alls are now handled with a conditional all function. The function checks if the second parameter is a template var set to all, if it then replaces the function with 1=1, and if not set the function to the first parameter.
- **Bug** - Visual query builder can use any date type for time field
- **Fix** - 'any' is now an aggregation type in the visual query builder
- **Fix** - Time filter macros can be used in the adhoc query
- **Bug** - Time interval macro cannot have an interval of 0
- **Fix** - Update drive to v2.1.0
- **Bug** - Expand query button works with grafana 8.0+
- **Fix** - Added adhoc columns macro

## 1.1.2

- **Bug** - Add timerange to metricFindQuery

## 1.1.1

- **Bug** - Add timeout

## 1.1.0

- **Feature** - Add convention for showing logs panel in Explore

## 1.0.0

- Official release

## 0.12.7

- **Fix** - Ignore template vars when validating sql

## 0.12.6

- **Fix** - Time series builder - use time alias when grouping/ordering

## 0.12.5

- **Chore** - Dashboards

## 0.12.4

- **Fix** - timeseries where clause. make default db the default in visual editor

## 0.12.3

- **Fix** - When removing conditional all, check scoped vars (support repeating panels)

## 0.12.2

- **Fix** - When removing conditional all, only remove lines with variables

## 0.12.1

- **Fix** - Handle large decimals properly

## 0.12.0

- **Feature** - Time series builder: use $\_\_timeInterval macro on time field so buckets can be adjusted from query options.

## 0.11.0

- **Feature** - Time series: Hide fields, use group by in select, use time field in group by

## 0.10.0

- **Feature** - Ad-Hoc sourced by database or table

## 0.9.13

- **Fix** - Update sdk to show streaming errors

## 0.9.12

- **Fix** - Format check after ast change

## 0.9.11

- **Feature** - $**timeInterval(column) and $**interval_s macros

## 0.9.10

- **Fix** - Set format when using the new Run Query button.

## 0.9.9

- **Feature** - Query Builder.

## 0.9.8

- **Fix** - Detect Multi-line time series. Handle cases with functions.

## 0.9.7

- **Feature** - Multi-line time series.

## 0.9.6

- **Bug** - Change time template variable names.

## 0.9.5

- **Bug** - Fix global template variables.

## 0.9.4

- **Bug** - Fix query type variables.

## 0.9.3

- **Bug** - Support Array data types.

## 0.9.2

- **Bug** - Fix TLS model.

## 0.9.1

- **Feature** - Add secure toggle to config editor.

## 0.9.0

- Initial Beta release.
