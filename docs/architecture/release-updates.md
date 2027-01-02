# Release identity and update ownership

## Identity and distribution

Root `package.json` is the Host base version source. Internal Host packages
follow it; Plugin SDK and Android APK versions are independent. Runtime build
identity is generated from `packages/server/src/generated/buildInfo.json` and
consumed by Server, Desktop App (`packages/desktop-supervisor` / `packages/tauri-app`)
and Web. A formal release uses an immutable `vX.Y.Z` tag matching the committed
base version and full source SHA.

The public SDK train publishes contracts, core, plugin-api and the scaffold in
dependency order. Publication waits for each exact dependency version and its
tarball to become available before continuing. The wait is bounded; a registry
failure stops the train and leaves any already published versions immutable.

For an SDK major transition, publish the SDK and its matching source tag
first, then the marketplace bundles, then Host products. Keep older
archives available for supported Hosts. Before publishing a Host, including
a retry, use the product checkout's SDK version to select the newest
compatible non-yanked archive for each active plugin targeting this or an
earlier SDK. Verify its download and SHA-256. A legacy loader warning does
not make a version installable. Future-only and withdrawn entries do not
count towards coverage, and an empty selection blocks publication.

A main-branch publication derives `X.Y.Z-nightly.<UTC commit timestamp>+g<short SHA>`.
The complete SHA remains in the manifest. The current publisher keeps immutable
`build-<nightly version>` GitHub Releases as well as fixed `nightly-<product>`
Releases for existing consumers. Rolling tags/asset names identify update
endpoints, not immutable source evidence. They must not be removed as test
artifacts while referenced by clients or manifests.

Scheduled nightly recovery is scoped to the current main SHA and the original
coordinator run. The completion workflow requests a job rerun only for an
unacquired runner confirmed by GitHub annotations or a failed publication
after all product gates passed. GitHub reruns that job and its dependents.
Successful product jobs and their artifacts stay in the original run.
The next schedule checks failed publications before consulting the build tag,
so a draft or a partially promoted channel can resume with the same bytes.
The read-only plan selects a run. Only a separate job with Actions write
permission may request a retry after rechecking the run, attempt and main.
After three total attempts, recovery stops for review. A new main SHA supersedes
the candidate. Formal release recovery remains an explicit operation.

Versioned manifests contain product, channel, version, source SHA, asset size,
hash, installation metadata and release notes. Missing `schema_version` selects
the explicit legacy decoder. Consumers validate the requested product/channel;
CDN failure may use GitHub for the same target, never another channel. Once
selected, a download/install is bound to its exact URL and checksum.

Assets live under `tx-5dr/<product>/builds/<version>/`. The coordinator builds
all Host products from one SHA and checks their required outputs before
promotion. Version assets cannot be replaced with different bytes. Publication
exposes the version Release, updates product pointers and Docker aliases, then
commits the unified channel catalog. This sequence is serialized but is not an
atomic transaction across providers; partial failure requires verified recovery.
The website uses the stable catalog as its complete-release recommendation.

Current triggers, source gates, signing, artifact recovery and cleanup procedures
are maintained in the [release skill](../../.agents/skills/tx5dr-release/SKILL.md),
not copied into this architecture contract.

## Update owners

Installed channel and subscribed target channel are separate. Selecting a
channel saves a preference and refreshes the preview; it does not install.
Cross-channel downgrades require explicit confirmation and a successful backup.
Same-channel checks do not recommend lower versions. SemVer does not establish
compatibility of Host data or third-party plugin data.

| Distribution | Owner | Installation boundary |
| --- | --- | --- |
| Desktop App (`app`) | Desktop supervisor (`@tx5dr/desktop-supervisor`) + Tauri native Minisign updater (`@tx5dr/tauri-app`) | Minisign-verified Tauri updater or explicit package download; embedded Server does not keep a second preference |
| Linux Server | Shared server/CLI preference logic | Admin webpage selects; terminal CLI downloads, verifies and installs |
| Android Runtime | Native shell; Server consumes its read-only state projection | Trusted local WebView can open native updates; LAN browsers cannot install |
| Docker | Server preference projects the chosen target | Operator recreates container using image/digest and preserved volume; no Docker socket service |

A desktop window showing a remote station is that station's own UI. It is not
given the desktop updater bridge, so its update panel shows the remote station's
own update owner (Linux Server, Docker or Android), and installing it requires
the station's administrator rights there. The desktop shell updates itself through
its own updater, independently of any remote station's version.

Packaged identity selects the distribution path. A Linux Server package running
inside a container remains a Linux Server installation; `/.dockerenv` does not
override that identity. Unpackaged execution retains environment/path detection.

Channel changes invalidate earlier checks/downloads, and an installer handoff
cannot be treated as successful installation. Verify the actual version/channel
on restart. Legacy Electron pending-install records may omit channel and carry
short or full SHA; accept a known matching installed identity without discarding
real mismatches. Notification identity includes the selected product/channel/
build so different channel results do not suppress one another.

## Data and recovery

Updates stop RF and drain persistence through the owning lifecycle before
replacing executable files. Backups are outside the installation directory.
The desktop shell verifies the downloaded package (Minisign signature and signed
bundle version) before anything is stopped. It offers automatic installation
only for the package type that can replace the running installation (NSIS,
macOS app, AppImage, from the Tauri bundle type); deb, rpm, MSI and portable
installations get manual downloads. Those packages replace the Electron
(<= 1.0.2) desktop install through the package manager: the deb keeps the
Electron package name `tx-5dr`, and the rpm (named `TX-5DR` by Tauri) declares
`obsoletes: tx-5dr` in `tauri.conf.json`. The desktop supervisor backs up station
config/data only after the embedded Server exits (`prepareForUpdateInstall`),
and records a pending install marker before handing off to
`tauri-plugin-updater`. If the platform installer then fails, the shell
relaunches the current version, which reports the unfinished install. Browser-owned storage/cache entries at that
exact root (including legacy Chromium/Electron session files from earlier installs)
plus nested app `logs/`, `cache/`, and WebView profile directories are excluded
from the station snapshot so locked or high-churn files cannot fail or bloat the
backup. The same names inside plugin/station subdirectories remain included.
Exclusions are recorded in the backup manifest; restoration overlays the backed-up
files and does not remove excluded browser state.
After a new update snapshot is atomically committed, both the Desktop App and
Linux Server CLI retain the latest 3 completed update backups and prune older
completed snapshots best-effort (never touching unrelated directories, partial
backups, or existing snapshots when a backup fails).
Station-file copy failures still abort installation; failed staging is removed
best-effort and never published as a complete backup.
Download or backup failure must not proceed into destructive replacement.
Program rollback and data restoration are separate operations; do not silently
overwrite current user data with an older snapshot. See
[persistence durability](persistence-durability.md).

APK replacement is independent of Runtime channel selection and preserves the
package/signature/data identity with increasing `versionCode`. Docker stable
publication controls `stable` and `latest`; development consumers use `nightly`.
Existing users keep their selected channel until they explicitly change it.

### Optional mainland nightly transfer

A scheduled or manually published main nightly in boybook/tx-5dr with TX5DR_PUBLISHER_CN=true
uses the draft → transfer → publish path. Hosted jobs own the release,
manifests, channel promotion and Docker aliases. The transfer job runs
a preinstalled module without checkout and checks each staged asset by ID, size and SHA256.
The host downloads the draft into a temporary directory mounted read-only. The hosted publisher verifies the original
artifacts again and compares the sorted transfer plan digest before
promotion. Failed stages reuse the nightly retry policy. Formal tags,
verification-only runs and disabled transfers use the hosted publisher directly.

The oss-upload environment allows main only. CN_OSS_ACCESS_KEY_ID and
CN_OSS_ACCESS_KEY_SECRET must be separate credentials restricted to
nightly build objects under app, server and android-runtime. Never fall
back to the coordinator credentials. Check authenticated draft access
and OSS readback before enabling. Existing repository secrets remain
accessible to trusted workflow authors.

Copy scripts/publisher-cn contents plus scripts/release-{http,transfer}.mjs
into a dedicated host directory and run bash prepare.sh. Rebuild after
transfer changes. A user LaunchAgent periodically runs bash serve.sh.
It uses the host gh installation to request one JIT registration when a
nightly transfer queues. Only the JIT configuration crosses stdin.
Each container drops capabilities before starting the runner, mounts only the read-only
draft directory and expires after one job or timeout. Labels select jobs
but cannot authorize them. Keep fork approval enabled and review workflow
changes. The network filter blocks direct private IP traffic and permits
outbound HTTPS, including addresses synthesized by the host proxy.

With TX5DR_MACOS_ARM64=true, scheduled and manually published main nightly Activity and ARM64 builds
use a run-specific label. The host passes a single JIT registration over
localhost SSH to the standard tx5drci account running start-mac.sh.
Each job gets a fresh runner directory. The account and its home persist.
