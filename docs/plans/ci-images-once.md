# CI: build the images once, test them, ship them

Status: **proposed 2026-12-09**, the user's direction ("if you recommend,
continue") after the development-speed review the same day.

## Why

Every master run builds the same three images again and again. Each browser
job (`chat-backup-browser`, `mail-browser`, `workspace-browser`,
`mail-domains-browser`, `chat-security-e2e`) runs `docker compose up --build`
or a gate script that builds, and its "Start the stack" step takes 15–18
minutes. That is about 75–90 runner minutes per master push for identical
images. The deploy then builds them a further time on the development VM
(`scripts/publish-images.sh`, ~30 minutes; on 2026-12-09 it failed once
when the VM's Docker disk filled). What ships is a fresh build, not the
bytes the tests ran.

## What changes

1. **One `images` job** (master pushes and `workflow_dispatch` only, as the
   browser jobs) runs `scripts/publish-images.sh --push` against
   `ghcr.io/kutup-project`: `kutup-server`, `kutup-web` and
   `kutup-stalwart-setup` tagged with the commit (12 characters), the tags
   the deploy already uses. Its checkout has the full history, since the
   release number counts the day's commits. BuildKit's cache mounts are kept
   as now (`buildkit-cache-dance`).
2. **The browser jobs and live gates use those images.** They need
   `images`, and set `KUTUP_SERVER_IMAGE`, `KUTUP_WEB_IMAGE` and
   `KUTUP_STALWART_SETUP_IMAGE`. Where those are set, the stacks add the
   existing overrides (`docker-compose.images.yml`,
   `docker-compose.mail-images.yml`) and do not build:
   - the jobs' `docker compose up --detach --build --wait`;
   - `scripts/lib/live-stack.sh` (backup gate, `test-live.sh`);
   - `scripts/test-mail-inbound.sh`, `scripts/test-mail-domains-browser.sh`
     (`compose build …`);
   - `scripts/test-chat-federation.sh` (its `KUTUP_FEDERATION_IMAGE` and
     `KUTUP_FEDERATION_FRONTEND_IMAGE` already exist).
   Unset, everything builds locally as today: developers and pull requests
   are unchanged.
3. **The deploy ships the tested images.** It already deploys
   `ghcr.io/kutup-project/*:<commit>`; it stops building them and only
   checks they exist (and that master CI for that commit is green, as now).
4. **Pull requests are unchanged**: their jobs build what they need, and
   nothing from a pull request is pushed.

## What it needs

- `packages: write` for the `images` job only (GITHUB_TOKEN).
- **A one-time setting by the user**: the three ghcr packages were created
  by pushes from the VM, so each needs this repository added under its
  "Manage Actions access" with the Write role.

## How it is checked

- Locally first: the scripts with the image variables set use the images
  and build nothing (`docker compose … config`, then a gate run).
- Then one `workflow_dispatch` run of CI on the branch before merging: the
  `images` job pushes, every browser job and live gate passes on the pulled
  images, and their "Start the stack" steps drop from 15–18 minutes to a
  pull.

## Later

- **Layers across runs.** `docker build --cache-from <last image>` reuses
  only the final stage's layers; the OnlyOffice stages (frontend/Dockerfile)
  are intermediate. Reusing them run to run needs a registry cache
  (`--cache-to type=registry,mode=max`) on a `docker-container` buildx
  builder. A step of its own once this one has run for a while.

## Not proposed

- A separate CI-only registry or per-run tags: the commit tag is already the
  release tag, so nothing extra needs cleaning up.
- Building on pull requests to share with master: pull requests don't run
  the browser jobs.

## The apt cache, taken out (2026-12-15)

The same PR (#502) also installed the jobs' apt packages from `.deb` files
kept in the Actions cache (`.github/actions/apt-cached`), against slow apt
mirrors. On master it broke the browser jobs:

- The first master run (49297357516, 975fa6c70) installed Chromium's system
  packages that way, and Photos uploads then stalled in CI only: five tests
  of spec 121 waited 120 s for "Uploads complete", and spec 49's upload
  never reached 25%. The same images passed the whole account suite on the
  development VM (28 passed), and the server's diagnostics showed no error.
- Its re-run failed before the tests: the kept files no longer matched the
  runner's packages (`libpango-1.0-0`, `libasound2-data` had moved on), so
  `dpkg -i` left apt with unmet dependencies and the mirror fallback could
  not repair it.

A cache of `.deb` files keyed on the runner image still mixes package
versions when the image's own packages change under the same key, and a
half-installed set fails late and unclearly. The jobs install from the
mirror again (`apt-get`, `playwright install --with-deps chromium`); the
images built once stay. A slow mirror costs minutes; a mixed install costs
a red master and a day of diagnosis.
