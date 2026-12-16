import type { Page } from 'playwright';
import type { ILogRecord } from '../../types.ts';
import {
  extendedMockApiTestExpect as expect,
  goldenFile,
  hasBody,
  isEndedBy,
  isEndedByTest,
  isFirstInteraction,
  isStartedBy,
  isWebVital,
  partTimeline,
  recordAttribute,
  SESSION_PARTS_SCOPE,
  spanRequests,
  testGolden as test,
} from '../../utils/index.ts';

const DOCUMENT_LOAD_SCOPE = 'DocumentLoadInstrumentation';
const LIFECYCLE_SCOPES = [
  SESSION_PARTS_SCOPE,
  'NavigationInstrumentation',
  'MaxScrollDepthInstrumentation',
  'DOMStateInstrumentation',
  'WebVitalsInstrumentation',
  'FirstInteractionInstrumentation',
  'embrace-web-sdk-logs',
];
// Firefox reports no TTFB on some runs (see navigationReportsTtfb), and the
// INP of a key press is reported only once web-vitals has processed its Event
// Timing entry in an idle callback.
const UNPINNED_VITALS = ['ttfb', 'inp'];

const isPinned = (record: ILogRecord): boolean =>
  !UNPINNED_VITALS.some((name) => isWebVital(name)(record));

// Only Chromium reports layout shifts, so only it reports CLS when the page is
// first hidden. The untrusted visibilitychange finalizes no LCP.
const vitalsOnFirstHidden = (browserName: string): string[] =>
  browserName === 'chromium' ? ['cls'] : [];

const logMessage = (page: Page, body: string) =>
  page.evaluate((message) => {
    window.EMBRACE_SDK.log.message(message, 'info');
  }, body);

const lifecycleFile = (browserName: string, scenario: string) =>
  goldenFile(browserName, 'lifecycle', scenario);

test.describe.configure({ timeout: 30_000 });

test.describe('Vite 7 golden page: user session lifecycle', () => {
  test('ends the part when hidden and starts the next one in the same user session when visible', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    addSpacer,
    scrollToAndWait,
    setPageVisibility,
    waitForSessionPart,
    waitForPartEndRecords,
    waitForLogRecordMatching,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();
    await addSpacer(3000);
    // Half of the 2280px scrollable range. The next part starts at this
    // offset without scrolling.
    await scrollToAndWait(1140);
    await waitForLogRecordMatching(
      'the scroll first interaction',
      isFirstInteraction('scroll'),
    );

    await setPageVisibility('hidden');
    const first = await waitForSessionPart(
      'the part the page started with',
      isStartedBy('init'),
    );
    const firstEndRecords = await waitForPartEndRecords(first.partId, {
      vitals: vitalsOnFirstHidden(browserName),
    });
    // The canonical form masks web vital values, and nothing on the page
    // shifts.
    expect(
      firstEndRecords
        .filter(isWebVital('cls'))
        .map((record) => recordAttribute(record, 'browser.web_vital.value')),
    ).toEqual(browserName === 'chromium' ? [0] : []);
    await logMessage(page, 'golden logged while hidden');
    await waitForLogRecordMatching(
      'the record logged while hidden',
      hasBody('golden logged while hidden'),
    );

    await setPageVisibility('visible');
    await setPageVisibility('hidden');
    const second = await waitForSessionPart(
      'the part the page started when visible',
      isStartedBy('foreground'),
    );
    await waitForPartEndRecords(second.partId);

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(requests, LIFECYCLE_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      lifecycleFile(browserName, 'visibility-cycle-sequence'),
    );
  });

  test('ends the part on blur and starts the next one in the same user session on activity', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    setPageFocus,
    dispatchActivity,
    setPageVisibility,
    waitForSessionPart,
    waitForPartEndRecords,
    waitForLogRecordMatching,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();

    await setPageFocus(false);
    const first = await waitForSessionPart(
      'the part the page started with',
      isStartedBy('init'),
    );
    expect(first.attributes['emb.session_part_end_reason']).toBe('background');
    await waitForPartEndRecords(first.partId);
    // Visible but not focused, so the record is foreground and not engaged.
    await logMessage(page, 'golden logged while blurred');
    await waitForLogRecordMatching(
      'the record logged while blurred',
      hasBody('golden logged while blurred'),
    );

    // A focus event would start a foreground part. Activity starts a part
    // only while the page is focused.
    await setPageFocus(true, { dispatch: false });
    await dispatchActivity();
    await setPageVisibility('hidden');
    const second = await waitForSessionPart(
      'the part activity started',
      isStartedBy('web_activity'),
    );
    await waitForPartEndRecords(second.partId, {
      vitals: vitalsOnFirstHidden(browserName),
    });

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(requests, LIFECYCLE_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      lifecycleFile(browserName, 'blur-activity-sequence'),
    );
  });

  test('rolls over to a new user session on endUserSession and keeps only permanent properties', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    endUserSession,
    setPageVisibility,
    waitForSessionPart,
    waitForPartEndRecords,
    waitForLogRecordMatching,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();

    await page.evaluate(() => {
      const { log, session, user } = window.EMBRACE_SDK;
      user.setUserId('golden-user');
      session.addBreadcrumb('golden breadcrumb in the first user session');
      // One character over the breadcrumb and property key limits.
      session.addBreadcrumb('b'.repeat(257));
      session.addProperty('golden_user_session', 'first user session');
      session.addProperty('k'.repeat(129), 'first user session');
      session.addProperty('golden_permanent', 'every user session', {
        lifespan: 'permanent',
      });
      session.addProperty('golden_flipped', 'first user session');
      session.addProperty('golden_flipped', 'every user session', {
        lifespan: 'permanent',
      });
      session.addProperty('golden_removed', 'removed');
      session.removeProperty('golden_removed');
      log.message('golden logged in the first user session', 'info');
    });
    await waitForLogRecordMatching(
      'the record logged in the first user session',
      hasBody('golden logged in the first user session'),
    );

    await endUserSession();
    const first = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    await waitForPartEndRecords(first.partId);

    // The trusted key press finalizes LCP, which the page painted in the
    // ended part, while the rollover part is active.
    await page.keyboard.press('Shift');
    await waitForLogRecordMatching('the lcp web vital', isWebVital('lcp'));
    await page.evaluate(() => {
      window.EMBRACE_SDK.session.addBreadcrumb(
        'golden breadcrumb in the second user session',
      );
    });
    await setPageVisibility('hidden');
    const second = await waitForSessionPart(
      'the part the rollover started',
      isStartedBy('user_session_rollover'),
    );
    await waitForPartEndRecords(second.partId, {
      vitals: vitalsOnFirstHidden(browserName),
    });
    // No part is active, so the record takes the second user session's ID.
    await logMessage(page, 'golden logged while hidden after the rollover');
    await waitForLogRecordMatching(
      'the record logged while hidden after the rollover',
      hasBody('golden logged while hidden after the rollover'),
    );

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(requests, LIFECYCLE_SCOPES, isPinned),
    ).toMatchGoldenSequence(lifecycleFile(browserName, 'rollover-sequence'));
  });

  test('continues the user session in the part a reload starts', async ({
    page,
    requests,
    openGoldenPage,
    reloadGoldenPage,
    waitUntilSettled,
    endUserSession,
    setPageVisibility,
    waitForSessionPart,
    waitForPartEndRecords,
    waitForLogRecordMatching,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();
    // Without a trusted input before it, the unload's own visibilitychange
    // finalizes LCP in Firefox and WebKit, in an export that races the
    // teardown.
    await page.keyboard.press('Shift');
    await waitForLogRecordMatching('the lcp web vital', isWebVital('lcp'));

    // Ended while the page is alive, so no record depends on an export during
    // unload.
    await setPageVisibility('hidden');
    const first = await waitForSessionPart(
      'the part the page ended when hidden',
      isEndedBy('background'),
    );
    await waitForPartEndRecords(first.partId, {
      vitals: vitalsOnFirstHidden(browserName),
    });

    await reloadGoldenPage();
    await waitUntilSettled('reload');
    await endUserSession();
    const second = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    await waitForPartEndRecords(second.partId);

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(
        requests,
        [...LIFECYCLE_SCOPES, DOCUMENT_LOAD_SCOPE],
        isPinned,
      ),
    ).toMatchGoldenSequence(lifecycleFile(browserName, 'reload-sequence'));
  });

  test('ends the part and the user session after foreground inactivity, and starts a new user session on activity', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    installClock,
    rearmForegroundInactivityTimer,
    dispatchActivity,
    endUserSession,
    waitForSessionPart,
    waitForPartEndRecords,
    waitForLogRecordMatching,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();

    await installClock();
    await rearmForegroundInactivityTimer();
    await page.clock.fastForward('30:01');
    const first = await waitForSessionPart(
      'the part foreground inactivity ended',
      isEndedBy('web_foreground_inactivity'),
    );
    await waitForPartEndRecords(first.partId);
    // No user session is active until the next part starts.
    await logMessage(page, 'golden logged after the user session ended');
    await waitForLogRecordMatching(
      'the record logged after the user session ended',
      hasBody('golden logged after the user session ended'),
    );

    await dispatchActivity();
    await endUserSession();
    const second = await waitForSessionPart(
      'the part activity started',
      isStartedBy('web_activity'),
    );
    await waitForPartEndRecords(second.partId);

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(requests, LIFECYCLE_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      lifecycleFile(browserName, 'foreground-inactivity-sequence'),
    );
  });

  test('rolls over to a new user session at the max duration from remote config', async ({
    page,
    requests,
    seedRemoteConfig,
    openGoldenPage,
    waitUntilSettled,
    installClock,
    endUserSession,
    waitForSessionPart,
    waitForPartEndRecords,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    // The shortest max duration the SDK accepts. Each inactivity timeout
    // must not exceed it, or the SDK uses that timeout's default instead.
    await seedRemoteConfig({
      threshold: 100,
      user_session: {
        max_duration_seconds: 3600,
        inactivity_timeout_seconds: 1800,
        web_foreground_inactivity_timeout_seconds: 3600,
      },
    });
    await openGoldenPage();
    await waitUntilSettled();

    await installClock();
    // A user session property re-arms the max-duration timer on the fake
    // clock, for the time left of the user session.
    await page.evaluate(() => {
      window.EMBRACE_SDK.session.addProperty(
        'golden_user_session',
        'first user session',
      );
    });
    await page.clock.fastForward('01:00:00');
    const first = await waitForSessionPart(
      'the part the max duration ended',
      (attributes) =>
        attributes['emb.user_session_termination_reason'] ===
        'max_duration_reached',
    );
    await waitForPartEndRecords(first.partId);

    await endUserSession();
    const second = await waitForSessionPart(
      'the part the rollover started',
      isStartedBy('user_session_rollover'),
    );
    await waitForPartEndRecords(second.partId);

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(requests, LIFECYCLE_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      lifecycleFile(browserName, 'max-duration-sequence'),
    );
  });

  test('starts a new user session when the page is visible again after the inactivity timeout', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    setPageVisibility,
    installClock,
    endUserSession,
    waitForSessionPart,
    waitForPartEndRecords,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();

    await setPageVisibility('hidden');
    const first = await waitForSessionPart(
      'the part the page ended when hidden',
      isEndedBy('background'),
    );
    await waitForPartEndRecords(first.partId, {
      vitals: vitalsOnFirstHidden(browserName),
    });

    await installClock();
    // Past the 1800s inactivity timeout that started when the part ended.
    await page.clock.fastForward('30:01');
    await setPageVisibility('visible');
    await endUserSession();
    const second = await waitForSessionPart(
      'the part the page started when visible',
      isStartedBy('foreground'),
    );
    await waitForPartEndRecords(second.partId);

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(requests, LIFECYCLE_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      lifecycleFile(browserName, 'background-expiry-sequence'),
    );
  });

  test('marks a part that ends before the page has loaded as not covering the page load', async ({
    page,
    requests,
    openGoldenPageBeforeLoad,
    waitUntilSettled,
    endUserSession,
    setPageVisibility,
    waitForSessionPart,
    waitForPartEndRecords,
    waitForLogRecordMatching,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    const { releaseLoad } = await openGoldenPageBeforeLoad();
    // The page paints before it loads, so FCP is reported in the part that
    // ends before the load.
    await waitForLogRecordMatching('the fcp web vital', isWebVital('fcp'));
    expect(await page.evaluate(() => document.readyState)).toBe('interactive');

    await endUserSession();
    const first = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    await waitForPartEndRecords(first.partId);

    await releaseLoad();
    await waitUntilSettled();
    await setPageVisibility('hidden');
    const second = await waitForSessionPart(
      'the part the rollover started',
      isStartedBy('user_session_rollover'),
    );
    await waitForPartEndRecords(second.partId, {
      vitals: vitalsOnFirstHidden(browserName),
    });

    expect(spanRequests(requests)).toHaveLength(2);
    expect(
      partTimeline(
        requests,
        [...LIFECYCLE_SCOPES, DOCUMENT_LOAD_SCOPE],
        isPinned,
      ),
    ).toMatchGoldenSequence(lifecycleFile(browserName, 'before-load-sequence'));
  });

  test('counts a failed spans export on the part active when it fails and on the next part', async ({
    requests,
    openGoldenPage,
    waitUntilSettled,
    failNextSpanExport,
    endUserSession,
    setPageVisibility,
    waitForSessionPart,
    waitForPartEndRecords,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();

    const failedExport = await failNextSpanExport();
    await endUserSession();
    // The rollover part stays active until the failure is counted.
    const failed = await failedExport.counted();
    await waitForPartEndRecords(failed.partId);

    await setPageVisibility('hidden');
    const second = await waitForSessionPart(
      'the part the rollover started',
      isStartedBy('user_session_rollover'),
    );
    await waitForPartEndRecords(second.partId, {
      vitals: vitalsOnFirstHidden(browserName),
    });
    await setPageVisibility('visible');
    await setPageVisibility('hidden');
    const third = await waitForSessionPart(
      'the part the page started when visible',
      isStartedBy('foreground'),
    );
    await waitForPartEndRecords(third.partId);

    expect(spanRequests(requests)).toHaveLength(2);
    // The failed payload never reached the server, so it is added here to
    // keep its part in the timeline.
    expect(
      partTimeline([...requests, failed.request], LIFECYCLE_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      lifecycleFile(browserName, 'export-failed-sequence'),
    );
  });

  test('falls back to the default for each remote config duration out of its range', async ({
    requests,
    seedRemoteConfig,
    openGoldenPage,
    waitUntilSettled,
    endUserSession,
    waitForSessionPart,
  }) => {
    expect(requests).toHaveLength(0);
    // Below the 3600s minimum max duration and the 30s minimum inactivity
    // timeout. The foreground inactivity timeout is in range.
    await seedRemoteConfig({
      threshold: 100,
      user_session: {
        max_duration_seconds: 10,
        inactivity_timeout_seconds: 10,
        web_foreground_inactivity_timeout_seconds: 7200,
      },
    });
    await openGoldenPage();
    await waitUntilSettled();

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );

    expect({
      max: part.attributes['emb.user_session_max_duration_seconds'],
      inactivity:
        part.attributes['emb.user_session_inactivity_timeout_seconds'],
      foreground:
        part.attributes[
          'emb.user_session_foreground_inactivity_timeout_seconds'
        ],
    }).toEqual({ max: 43_200, inactivity: 1800, foreground: 7200 });
  });
});
