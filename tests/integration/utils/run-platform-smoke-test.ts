import assert from 'node:assert';
import { exec } from 'node:child_process';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { resultsToMarkdownTable } from '../../utils/jsonToMarkdownTable.ts';
import { TOTAL_GZIP_SIZE_THRESHOLD_IN_KB } from '../config/index.ts';
import { processSondaReport } from './process-sonda-report.ts';

const execAsync = promisify(exec);

type RunPlatformBuildSmokeTestOptions = {
  targets: string[];
  platformName: string;
  includePlatformSizeTest?: boolean;
  // These are useful to perform more tests for each target, or to log the results
  onSuccess?: (target: string, stdout: string) => void;
  onError?: (target: string, stderr: string) => void;
};

/**
 * Runs a smoke test for the platform build process.
 * It checks if the build for each target runs without errors and optionally checks the bundle size.
 *
 * It requires the platform to have a `build:clean` script to clean the build directory before running the tests.
 * For each target, it runs the `build:<target>` script and checks the output.
 *
 * If `includePlatformSizeTest` is true, it processes the Sonda report to check the total gzip size against a threshold,
 * producing a markdown report with the results in `./test-results/<platformName>-tests.md`.
 * Sonda output is expected to be in the `.sonda/<target>/sonda_0.json` file in the app directory.
 */
const runPlatformBuildSmokeTest = async (
  platformPath: string,
  {
    targets,
    onSuccess,
    onError,
    includePlatformSizeTest = true,
    platformName = platformPath,
  }: RunPlatformBuildSmokeTestOptions,
) => {
  await describe(`${platformName} Platform Tests`, () => {
    const results: Record<
      string,
      Awaited<ReturnType<typeof processSondaReport>>
    > = {};

    before(async () => {
      await execAsync('npm run build:clean', {
        cwd: platformPath,
      });
    });

    for (const target of targets) {
      it(`should run build:${target} without errors`, async () => {
        const { stdout, errorMessage } = await execAsync(
          `npm run build:${target}`,
          { cwd: platformPath },
        ).then(
          (result) => ({ stdout: result.stdout, errorMessage: undefined }),
          (error: unknown) => ({
            stdout: '',
            errorMessage:
              error instanceof Error ? error.message : String(error),
          }),
        );

        if (errorMessage !== undefined) {
          onError?.(target, errorMessage);
        }
        assert.equal(
          errorMessage,
          undefined,
          `Build for ${target} failed: ${errorMessage}`,
        );

        console.log('Build output:', stdout);

        onSuccess?.(target, stdout);
      });

      if (includePlatformSizeTest) {
        it(`should keep build:${target} under the gzip size threshold`, () => {
          const report = processSondaReport(
            resolve(platformPath, `.sonda/${target}/sonda_0.json`),
          );

          assert.ok(
            report.totalGzipSize < TOTAL_GZIP_SIZE_THRESHOLD_IN_KB,
            `Gzip size of ${report.totalGzipSize.toFixed(2)} KB for ${target} exceeds threshold of ${TOTAL_GZIP_SIZE_THRESHOLD_IN_KB.toFixed(2)} KB`,
          );

          results[target] = report;
        });
      }
    }

    after(() => {
      if (!includePlatformSizeTest) {
        return;
      }

      const tabledResults = Object.entries(results).reduce<
        Record<string, { name: string; value: number; unit: string }[]>
      >((acc, [target, report]) => {
        acc[`${platformName} - ${target}`] = [
          {
            name: 'Total Uncompressed Size',
            value: report.totalUncompressedSize,
            unit: 'KB',
          },
          {
            name: 'Total Gzip Size',
            value: report.totalGzipSize,
            unit: 'KB',
          },
        ];

        return acc;
      }, {});

      // Creat folder if it doesn't exist
      const resultsDir = './build-test-results';
      if (!fs.existsSync(resultsDir)) {
        // Override existing directory if it exists
        fs.rmSync(resultsDir, { recursive: true, force: true });
        fs.mkdirSync(resultsDir, { recursive: true });
      }

      fs.writeFileSync(
        `./build-test-results/${platformName}-tests.md`,
        `### ${platformName} Platform Tests \n\n${resultsToMarkdownTable(tabledResults)}`,
      );
    });
  });
};

export default runPlatformBuildSmokeTest;
