# Prebuilt images for the test stacks (docs/plans/ci-images-once.md).
# With KUTUP_SERVER_IMAGE and KUTUP_WEB_IMAGE set (and
# KUTUP_STALWART_SETUP_IMAGE for the mail stacks), a stack runs those images
# through the deployment's own overrides (docker-compose.images.yml,
# docker-compose.mail-images.yml) and builds nothing; unset, it builds from
# this tree as before. CI's browser jobs and live gates set them to the
# images its `images` job pushed for the commit.
# shellcheck shell=bash

kutup_prebuilt() {
  [[ -n "${KUTUP_SERVER_IMAGE:-}" && -n "${KUTUP_WEB_IMAGE:-}" ]]
}

# kutup_image_files <root> [mail]: the --file arguments to add after a
# stack's own compose files, as lines (none when building here).
kutup_image_files() {
  local root=$1
  kutup_prebuilt || return 0
  printf '%s\n' --file "$root/docker-compose.images.yml"
  if [[ "${2:-}" == mail ]]; then
    : "${KUTUP_STALWART_SETUP_IMAGE:?prebuilt mail stacks need KUTUP_STALWART_SETUP_IMAGE too}"
    printf '%s\n' --file "$root/docker-compose.mail-images.yml"
  fi
}
