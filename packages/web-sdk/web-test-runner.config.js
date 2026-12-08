import { resolve } from 'node:path';
import { vitePlugin } from '@remcovaes/web-test-runner-vite-plugin';
import { playwrightLauncher } from '@web/test-runner-playwright';

const filterBrowserLogs = ({ args, type }) => {
  // These errors are generated on purpose in
  // src/instrumentations/exceptions/GlobalExceptionInstrumentation/GlobalExceptionInstrumentation.test.ts
  if (
    args.some(
      (arg) =>
        typeof arg === 'string' && arg.includes('GlobalExceptionTestErrorName'),
    )
  ) {
    return false;
  }

  // Logged when we trigger an ErrorEvent with only `message` and no `error`
  if (type === 'error' && args.length === 1 && args[0] === undefined) {
    return false;
  }

  return true;
};

const REVALIDATION_PREFIX = '/__revalidation__/';
const REVALIDATION_BODY = 'x'.repeat(1000);
const REVALIDATION_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);
const REVALIDATION_TYPES = {
  script: 'js',
  style: 'css',
  image: 'gif',
  xhr: 'json',
  fetch: 'json',
};
const revalidationLogs = new Map();

/**
 * Serves real 304 responses for
 * src/instrumentations/document-load/DocumentLoadInstrumentation/utils.test.ts.
 * Paths are /__revalidation__/<token>/<file>, where the token keeps each test
 * run out of the HTTP cache of earlier runs. <token>/log returns and clears
 * the status the server sent for each request. The files have no extension,
 * because the test runner gives every path with one a max-age of a year.
 */
const revalidationMiddleware = async (ctx, next) => {
  if (!ctx.path.startsWith(REVALIDATION_PREFIX)) {
    return next();
  }
  const [token, file] = ctx.path.slice(REVALIDATION_PREFIX.length).split('/');
  const log = revalidationLogs.get(token) ?? [];
  revalidationLogs.set(token, log);

  if (file === 'log') {
    ctx.set('Cache-Control', 'no-store');
    ctx.body = log.splice(0);
    return;
  }

  ctx.set('Cache-Control', 'no-cache');
  if (file === 'frame') {
    ctx.set('Cache-Control', 'no-store');
    ctx.type = 'html';
    ctx.body = `<!doctype html>
<script src="script"></script>
<link rel="stylesheet" href="style">
<img src="image">
<script src="cached"></script>
<script>
  const xhr = new XMLHttpRequest();
  xhr.open('GET', 'xhr');
  xhr.send();
  Promise.all([
    fetch('fetch'),
    fetch('no-content'),
    fetch('empty'),
    new Promise((resolve) => { xhr.onloadend = resolve; }),
  ]).then(() => setTimeout(() => parent.postMessage('${token}', '*'), 100));
</script>`;
  } else if (file === 'cached') {
    ctx.set('Cache-Control', 'max-age=3600');
    ctx.type = 'js';
    ctx.body = REVALIDATION_BODY;
  } else if (file === 'no-content') {
    ctx.set('Cache-Control', 'no-store');
    ctx.status = 204;
  } else if (file === 'empty') {
    ctx.set('Cache-Control', 'no-store');
    ctx.type = 'text';
    ctx.body = '';
  } else if (ctx.get('If-None-Match') === '"v1"') {
    ctx.set('ETag', '"v1"');
    ctx.status = 304;
  } else {
    ctx.set('ETag', '"v1"');
    ctx.type = REVALIDATION_TYPES[file] ?? 'text';
    ctx.body = file === 'image' ? REVALIDATION_GIF : REVALIDATION_BODY;
  }
  log.push({ file, status: ctx.status });
};

/**
 * Web Test Runner configuration
 * @type {import('@web/test-runner').TestRunnerConfig}
 */
export default {
  nodeResolve: true,
  testsFinishTimeout: 5000,
  files: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  middleware: [revalidationMiddleware],
  plugins: [
    vitePlugin({
      resolve: {
        alias: {
          '#embrace-io/otlp-transformer': resolve(
            import.meta.dirname,
            'packages/otlp-transformer/src/index.ts',
          ),
        },
      },
      optimizeDeps: {
        // Vite dependency optimization can cause flakiness in CI test runs, turn it off except for the specific modules
        // where we need to convert from cjs to esm
        noDiscovery: true,
        include: [
          'hoist-non-react-statics',
          'react',
          // transitive CJS deps, named through their parent so they resolve
          // under an isolated linker as well as a hoisted one
          'react-router-domv6plus > react-router > cookie',
          'react-router-domv6plus > react-router > set-cookie-parser',
          'react-dom/client',
          'react-dom',
          'react/jsx-dev-runtime',
          'react-router-domv4v5 > prop-types',
          'hoist-non-react-statics > react-is',
          'react-router-domv4v5 > react-router > path-to-regexp',
          '@opentelemetry/otlp-transformer', // used by test utils for internal types
          '@opentelemetry/instrumentation-fetch',
        ],
      },
      server: {
        host: '0.0.0.0',
        port: 5173,
        strictPort: false,
        hmr: false,
      },
    }),
  ],
  browsers: [
    playwrightLauncher({
      product: 'chromium',
      concurrency: 3,
      // needed for the docker container in CI
      launchOptions: {
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-web-security',
        ],
      },
    }),
  ],
  browserLogs: true,
  filterBrowserLogs,
};
