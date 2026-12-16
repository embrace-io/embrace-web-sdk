#!/usr/bin/env bash
# Stop and remove this workspace's e2e serve containers, including those started on other branches.
set -euo pipefail

# shellcheck source=e2e-container-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/e2e-container-env.sh"

podman ps -aq --filter "name=^${SERVE_CONTAINER_PREFIX}-" | xargs podman rm -f >/dev/null 2>&1 || true
