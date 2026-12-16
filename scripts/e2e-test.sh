#!/usr/bin/env bash
# Run Playwright tests in a fresh container sharing the serve container's network.
# Requires the serve container to be running (npm run test:integration:serve).
set -euo pipefail

# shellcheck source=e2e-container-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-container-env.sh"

if ! podman ps -q --filter "name=${SERVE_CONTAINER}" | grep -q .; then
  echo "Error: serve container is not running. Start it with: npm run test:integration:serve"
  exit 1
fi

# Edits to the folders mounted below change IMAGE_TAG, so reuse the serve container's image.
IMAGE_TAG="$(podman container inspect --format '{{.Image}}' "${SERVE_CONTAINER}")"

# Mount test source directories from the host so changes are picked up without
# rebuilding the image. The built artifacts (platforms/, node_modules/) are
# intentionally left from the image, which is why we mount subdirs rather than
# the whole tests/integration tree. The golden files are inside the mounted
# tests directory, so an update writes them to the host directly; copying them
# back out of the container would copy the mounted files onto themselves.
podman run --rm "${PODMAN_BASE_FLAGS[@]}" \
  -e UPDATE_GOLDEN="${UPDATE_GOLDEN}" \
  --network "container:${SERVE_CONTAINER}" \
  -w /workspace/tests/integration \
  -v "${WORKSPACE}/tests/integration/tests:/workspace/tests/integration/tests" \
  -v "${WORKSPACE}/tests/integration/utils:/workspace/tests/integration/utils" \
  "${IMAGE_TAG}" \
  bash -c "npx playwright test --config playwright.config.prebuilt.ts"
