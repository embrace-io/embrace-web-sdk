#!/usr/bin/env bash
# Runs the performance tests inside the integration image (see
# test-integration-podman.sh for podman setup) and copies
# tests/performance/test-results back to the host.

set -euo pipefail

# shellcheck source=e2e-container-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-container-env.sh"

build_integration_image

CONTAINER_ID=$(podman create "${PODMAN_BASE_FLAGS[@]}" -w /workspace "${IMAGE_TAG}" \
  bash -c "npm run test --prefix tests/performance")
podman start -a "${CONTAINER_ID}" && TEST_EXIT=0 || TEST_EXIT=$?
rm -rf "${WORKSPACE}/tests/performance/test-results"
podman cp "${CONTAINER_ID}:/workspace/tests/performance/test-results" \
  "${WORKSPACE}/tests/performance/test-results" ||
  echo "Could not copy test results from the container." >&2
podman rm "${CONTAINER_ID}" >/dev/null 2>&1 || true
exit "${TEST_EXIT}"
