#!/usr/bin/env bash
# Remove this workspace's integration container images, forcing a full rebuild on next run.
set -euo pipefail

# shellcheck source=e2e-container-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-container-env.sh"

remove_integration_images
echo "Done. Image will be rebuilt on next run."
