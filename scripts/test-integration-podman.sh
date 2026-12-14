#!/usr/bin/env bash
# Runs integration tests inside the same container used in CI.
# This ensures golden file comparisons are consistent between local and CI.
#
# Usage:
#   npm run test:integration                 # Run tests
#   npm run test:integration:update-golden   # Regenerate golden files
#   npm run test:integration:headed          # Run the headed suite (playwright.config.headed.ts)
#
# On Apple Silicon the script defaults to linux/arm64 (native, no QEMU).
# On Intel Macs it defaults to linux/amd64 to match CI.
# Override with PLATFORM=linux/amd64 if you want to force amd64 emulation (requires QEMU, may be unstable):
#   PLATFORM=linux/amd64 ./scripts/test-integration-podman.sh
#
# The Next.js platform builds are killed with SIGKILL in the default 2 GiB
# podman machine. Give it more memory first:
#   podman machine stop && podman machine set --memory 12288 && podman machine start
#
# Behind TLS inspection, set E2E_EXTRA_CA_CERTS (see DEVELOPING.md).

set -euo pipefail

# shellcheck source=e2e-container-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-container-env.sh"

echo "Image:     ${PLAYWRIGHT_IMAGE}"
echo "Workspace: ${WORKSPACE}"
echo "Platform:  ${PLATFORM}"
if [[ "${UPDATE_GOLDEN}" == "1" ]]; then
  echo "Mode:      UPDATE GOLDEN FILES"
fi

build_integration_image

if [[ "${1:-}" == "headed" ]]; then
  # Headed Chromium needs a display, which xvfb-run provides. As PID 1,
  # xvfb-run never receives Xvfb's ready signal, so --init runs it under tini.
  run_with_golden_copy "xvfb-run --auto-servernum npm run test:headed" \
    --init -w /workspace/tests/integration
else
  run_with_golden_copy "npx turbo run e2e --filter=tests-integration" \
    -w /workspace
fi
