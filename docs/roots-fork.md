# T3 Roots fork

This branch rebases T3 Roots onto upstream [v0.1.14-nightly.20261202.5597](https://github.com/pingdotgg/t3code/releases/tag/v0.1.14-nightly.20261202.5597) (`909351f92e`). [Roots CLI](https://github.com/iodigital-com/roots-cli) writes the project settings. The fork adds generic support for those settings without bundling gateway credentials or model defaults.

## Maintained patches

| Capability                                                                                    | Rebased commit | Main implementation                                                                                                                                          |
| --------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1Password Environment references, batched reads and the native Node relay on Windows          | `6f6cec7c4b`   | [1Password driver](../packages/secret-provider-onepassword/src/server/driver.ts)                                                                             |
| Recovery when provider credentials are unavailable                                            | `4d7c41876a`   | [Provider registry](../apps/server/src/provider/ProviderInstanceRegistry.ts)                                                                                 |
| Project-selected helpers and provider model allowlists                                        | `db728c1d85`   | [Text generation](../apps/server/src/textGeneration/TextGeneration.ts), [model allowlists](../apps/server/src/provider/providerModelAllowlist.ts)            |
| Saved, host-scoped GitLab access token and readable authentication errors                     | `e4c39d0f42`   | [GitLab CLI](../packages/source-control-gitlab/src/server/GitLabCli.ts)                                                                                      |
| Antigravity private MCP, including blank config files, configured models and readable replies | `c4ff5f272a`   | [Private MCP handling](../apps/server/src/provider/antigravityMcpSupport.ts), [Antigravity driver](../apps/server/src/provider/Drivers/AntigravityDriver.ts) |
| Compatible Antigravity launchers                                                              | `ad6396419f`   | [Launcher validation](../apps/server/src/provider/AntigravityInstallation.ts)                                                                                |
| Pull request refresh on branch changes, with explicitly linked PRs retained                   | `f6f4d58400`   | [VCS status](../apps/server/src/vcs/VcsStatusBroadcaster.ts), [linked pull requests](../packages/client-runtime/src/threadPullRequests.ts)                   |
| Open a prefilled Jira worklog in Bridge when settling a thread                                | `34e2700a7a`   | [Bridge worklog](../apps/web/src/lib/bridgeWorklog.ts)                                                                                                       |
| Thread spend, context and cache bar                                                           | `8bff5b25ac`   | [Spend bar](../apps/web/src/components/chat/ThreadSpendBar.tsx)                                                                                              |
| Coordinated desktop shutdown for `roots sync`                                                 | `220ed15d62`   | [Desktop shutdown](../apps/desktop/src/app/DesktopSafeShutdown.ts), [server shutdown service](../apps/server/src/orchestration-v2/SafeShutdownService.ts)    |
| T3 Roots branding, ad-hoc macOS signing and fork update metadata                              | `de41319e04`   | [Desktop packaging](../scripts/build-desktop-artifact.ts), [desktop updates](../apps/desktop/src/updates/DesktopUpdates.ts)                                  |
| Fork CI and manual draft releases                                                             | `2889806288`   | [CI workflow](../.github/workflows/ci.yml), [release workflow](../.github/workflows/release-roots.yml)                                                       |

## Upstream overlap

- Antigravity form handling now uses upstream's question card text and support for write-in and multi-select choices. These changes cover the core behavior of fork PR #2. [Question cards](https://github.com/pingdotgg/t3code/pull/43258), [write-in fields](https://github.com/pingdotgg/t3code/pull/43233), [multi-select](https://github.com/pingdotgg/t3code/pull/40547).
- Antigravity scheduled waits and background replies now use upstream's open-run tracking, pending reply recovery and wake handling. The old fork PR #10 also correlated individual tasks through Antigravity's SQLite state and carried children across some interruptions. Test those edge cases in a real Antigravity session when evaluating the new build. [Scheduled waits](https://github.com/pingdotgg/t3code/pull/39806), [pending replies](https://github.com/pingdotgg/t3code/pull/39989), [wake steering](https://github.com/pingdotgg/t3code/pull/39767).
- Upstream forwards the provider process environment and supports deferred T3 tools. The fork keeps private MCP validation and thread-scoped restarts. [Deferred tools](https://github.com/pingdotgg/t3code/pull/39362).
- The GitLab patch retains a regression test for the upstream host guard. The Windows desktop packager retains its 102-file limit for unpacked payloads, including the startup cache.

## Updating the fork

1. Fetch the chosen upstream tag and replay the patches on a new branch. Check overlap against the upstream implementation and run the affected tests before dropping a patch.
2. Run `vp run check:changed <upstream-tag>`, the focused packaging tests, and Roots CLI's T3 settings tests. Check that settings generated by Roots still decode with the new `ServerSettings` and that Roots can still read the project projection.
3. Push the review branch for approval before replacing the fork's release branch.

## Building a release

1. On the approved `main` commit, push a signed fork tag. A stable base uses `vX.Y.Z-roots.N`. A prerelease base uses `vX.Y.Z-nightly.YYYYMMDD.BUILD-roots.N` or `vX.Y.Z-preview.YYYYMMDD.BUILD-roots.N`.
2. Dispatch **Roots release** on `main` in `iodigital-com/t3-roots` with the tag and a short changelog. The workflow checks the upstream base and builds Windows x64, both macOS architectures, and the Linux x64 CLI archive used by the Windows Subsystem for Linux. It verifies the build and saves a draft with `SHA256SUMS`.
3. Review the draft and verify its checksums before manual publication. Set it as the latest release so Windows can discover `latest.yml`. Update `t3Fork.tag` and the three installer checksums in Roots CLI's `src/defaults.mjs` for the release that Roots should install.

All fork builds use the `T3-Roots-` asset prefix and the Windows `latest.yml` feed, including those based on an upstream nightly or preview. The app ID, protocol schemes and Windows install identity let existing installs upgrade in place. Ad-hoc macOS builds update through Roots or manual installation.
