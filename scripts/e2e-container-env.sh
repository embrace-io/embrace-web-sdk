# Shared environment variables for e2e container scripts.
# Source this file; do not execute it directly.
#
#   source "$(dirname "${BASH_SOURCE[0]}")/e2e-container-env.sh"

PLAYWRIGHT_IMAGE="mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579"
WORKSPACE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The image bakes in a copy of the workspace, so each workspace and branch gets
# its own image and serve container, and the tag changes with the checked-out source.
WORKSPACE_ID="$(printf '%s' "${WORKSPACE}" | shasum -a 256 | cut -c1-12)"
BRANCH_ID="$(git -C "${WORKSPACE}" branch --show-current | shasum -a 256 | cut -c1-8)"
SERVE_CONTAINER_PREFIX="embrace-integration-servers-${WORKSPACE_ID}"
SERVE_CONTAINER="${SERVE_CONTAINER_PREFIX}-${BRANCH_ID}"
IMAGE_REPO_PREFIX="embrace-web-sdk-integration-${WORKSPACE_ID}"
IMAGE_REPO="${IMAGE_REPO_PREFIX}-${BRANCH_ID}"
SOURCE_ID="$(
  cd "${WORKSPACE}" &&
    {
      git rev-parse HEAD
      git diff HEAD --binary
      git ls-files --others --exclude-standard -z | xargs -0 shasum -a 256
    } | shasum -a 256 | cut -c1-12
)"
IMAGE_TAG="${IMAGE_REPO}:${SOURCE_ID}"
UPDATE_GOLDEN="${UPDATE_GOLDEN:-0}"

# Auto-detect the host architecture to avoid QEMU emulation on Apple Silicon.
# Override with: PLATFORM=linux/amd64 <script>
HOST_ARCH="$(uname -m)"
if [[ "${HOST_ARCH}" == "arm64" || "${HOST_ARCH}" == "aarch64" ]]; then
  PLATFORM="${PLATFORM:-linux/arm64}"
else
  PLATFORM="${PLATFORM:-linux/amd64}"
fi

PODMAN_BASE_FLAGS=(
  --platform "${PLATFORM}"
  -e HOME=/root
)

# Forward the host's package mirror configuration into the container so the
# image builds on networks that block the public npm registry and Playwright
# CDN. A variable that is unset on the host adds no --build-arg and no ARG
# line, so the Dockerfile and its build cache are byte-identical to what
# an unrestricted network produces. See "Working behind a corporate proxy" in
# DEVELOPING.md.
PROXY_BUILD_ARGS=()
PROXY_DOCKERFILE_ARGS=""
add_proxy_var() {
  local name="$1" value="$2"
  [[ -n "${value}" ]] || return 0
  PROXY_BUILD_ARGS+=(--build-arg "${name}=${value}")
  PODMAN_BASE_FLAGS+=(-e "${name}=${value}")
  # A bare ARG makes the --build-arg value an environment variable for every
  # following RUN, without baking it into the built image.
  PROXY_DOCKERFILE_ARGS+="ARG ${name}"$'\n'
}
add_proxy_var NPM_CONFIG_REGISTRY "${NPM_CONFIG_REGISTRY:-}"
add_proxy_var PLAYWRIGHT_DOWNLOAD_HOST "${PLAYWRIGHT_DOWNLOAD_HOST:-}"

build_integration_image() {
  if podman image exists "${IMAGE_TAG}" 2>/dev/null; then
    echo "Image '${IMAGE_TAG}' matches the workspace source (use e2e-reset-deps.sh to force rebuild)"
    return 0
  fi
  # Podman/Buildah validates symlinks during build context preparation, before
  # .dockerignore is applied. Locally-built .next dirs contain symlinks pointing
  # back to the host monorepo root, which are invalid in the container context.
  echo "Cleaning locally-built platform artifacts before image build..."
  find "${WORKSPACE}/tests/integration/platforms" -maxdepth 2 -name ".next" -type d \
    -exec rm -rf {} + 2>/dev/null || true
  # Networks whose TLS inspection re-signs traffic with a corporate root need
  # that root trusted by apt, curl and Node inside the image. Unset, this adds
  # no flag and no Dockerfile line, like the mirror variables above.
  local extra_ca_flags=() extra_ca_steps=""
  if [[ -n "${E2E_EXTRA_CA_CERTS:-}" ]]; then
    if [[ ! -f "${E2E_EXTRA_CA_CERTS}" ]]; then
      echo "Error: E2E_EXTRA_CA_CERTS is not a file: ${E2E_EXTRA_CA_CERTS}" >&2
      return 1
    fi
    extra_ca_flags=(--build-context "extra-ca=$(cd "$(dirname "${E2E_EXTRA_CA_CERTS}")" && pwd)")
    extra_ca_steps="COPY --from=extra-ca $(basename "${E2E_EXTRA_CA_CERTS}") /usr/local/share/ca-certificates/e2e-extra-ca.crt
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt
"
  fi
  echo "Building integration image (${IMAGE_TAG})..."
  if ! podman build --platform "${PLATFORM}" \
    ${PROXY_BUILD_ARGS[@]+"${PROXY_BUILD_ARGS[@]}"} \
    ${extra_ca_flags[@]+"${extra_ca_flags[@]}"} \
    -t "${IMAGE_TAG}" \
    -f - "${WORKSPACE}" <<DOCKERFILE
FROM ${PLAYWRIGHT_IMAGE}
${PROXY_DOCKERFILE_ARGS}${extra_ca_steps}WORKDIR /workspace
COPY . .
RUN mkdir -p /root/.cache && ln -sf /ms-playwright /root/.cache/ms-playwright
# The image's Node is older than package.json requires. Installs the latest release of the required
# major version, as CI's setup-node does, from / so npx doesn't check the workspace's devEngines.
RUN cd / && npx --yes n "\$(node -p "require('/workspace/package.json').devEngines.runtime.version.match(/\\d+/)[0]")"
RUN npm ci
RUN npm run build
RUN npm run install-dependencies --prefix tests/integration
RUN npm run build-platforms --prefix tests/integration
DOCKERFILE
  then
    echo "Error: failed to build integration image '${IMAGE_TAG}'" >&2
    return 1
  fi
  remove_integration_images "${IMAGE_REPO}" "${IMAGE_TAG}"
}

# Removes the integration images matching reference pattern $1, except image $2.
remove_integration_images() {
  local reference="$1" keep="${2:-}" image
  while read -r image; do
    [[ "${image}" == "localhost/${keep}" ]] && continue
    podman rmi "${image}" >/dev/null 2>&1 || echo "Could not remove '${image}'. Is a container still using it?"
  done < <(podman images --filter "reference=${reference}" --format '{{.Repository}}:{{.Tag}}')
}

run_with_golden_copy() {
  local cmd="$1"
  shift
  if [[ "${UPDATE_GOLDEN}" == "1" ]]; then
    local CONTAINER_ID TEST_EXIT
    CONTAINER_ID=$(podman create "${PODMAN_BASE_FLAGS[@]}" -e UPDATE_GOLDEN=1 "$@" "${IMAGE_TAG}" bash -c "${cmd}") || {
      echo "Error: failed to create container from image '${IMAGE_TAG}'" >&2
      return 1
    }
    podman start -a "${CONTAINER_ID}" && TEST_EXIT=0 || TEST_EXIT=$?
    if ! podman cp "${CONTAINER_ID}:/workspace/tests/integration/tests/__golden__/." \
         "${WORKSPACE}/tests/integration/tests/__golden__/"; then
      echo "Error: failed to copy golden files from container. The update was not applied." >&2
      podman rm "${CONTAINER_ID}" 2>/dev/null || true
      return 1
    fi
    podman rm "${CONTAINER_ID}" 2>/dev/null || true
    return "${TEST_EXIT}"
  else
    podman run --rm "${PODMAN_BASE_FLAGS[@]}" "$@" "${IMAGE_TAG}" bash -c "${cmd}"
  fi
}
