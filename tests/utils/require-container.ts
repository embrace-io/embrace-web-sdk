import { existsSync } from 'node:fs';

// The integration and performance suites install packages, build and start
// servers, so they run only in a container: podman (`/run/.containerenv`) or
// CI's job container (`/.dockerenv`).
if (!existsSync('/run/.containerenv') && !existsSync('/.dockerenv')) {
  console.error(
    'These tests run only in a container. From the repo root, run npm run test:integration or npm run test:performance.',
  );
  process.exit(1);
}
