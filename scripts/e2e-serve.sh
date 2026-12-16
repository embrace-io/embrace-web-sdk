#!/usr/bin/env bash
# Start a long-running container with all integration servers.
# The image is built from source; no pre-build required.
set -euo pipefail

# shellcheck source=e2e-container-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-container-env.sh"

build_integration_image

podman rm -f "${SERVE_CONTAINER}" 2>/dev/null || true
podman run -d \
  --name "${SERVE_CONTAINER}" \
  "${PODMAN_BASE_FLAGS[@]}" \
  -w /workspace \
  "${IMAGE_TAG}" \
  bash /workspace/scripts/test-integration-serve-startup.sh

echo "Waiting for all servers to be ready (may take a few minutes on first run)..."
# macOS has no timeout command, so the deadline uses bash's SECONDS counter.
READY_DEADLINE=$((SECONDS + 300))
until podman logs "${SERVE_CONTAINER}" 2>&1 | grep -q 'All servers ready'; do
  if ! podman ps -q --filter "name=${SERVE_CONTAINER}" | grep -q .; then
    echo "Error: container exited unexpectedly. Last 50 lines of logs:" >&2
    podman logs --tail 50 "${SERVE_CONTAINER}" >&2
    exit 1
  fi
  if ((SECONDS >= READY_DEADLINE)); then
    echo "Error: servers did not become ready within 5 minutes. Last 50 lines of logs:" >&2
    podman logs --tail 50 "${SERVE_CONTAINER}" >&2
    exit 124
  fi
  sleep 2
done
echo "Servers are up. Run tests with: npm run test:integration:test"
