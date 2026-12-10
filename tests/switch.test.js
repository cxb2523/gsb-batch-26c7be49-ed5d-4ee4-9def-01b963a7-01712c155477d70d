import {expect, test} from '@playwright/test';

import {listen, send} from './sources/events.js';

/**
 * Collects the runtime errors of the given page.
 * @param {import('@playwright/test').Page} $page The page context.
 * @returns {Array<string>}
 */
function collectErrors($page) {

    const errors = [];

    $page.on('pageerror', ($error) => {

        errors.push(String($error));
    });

    $page.on('console', ($message) => {

        if ($message.type() === 'error') {

            errors.push($message.text());
        }
    });

    return errors;
}

/**
 * Starts the switch sandbox.
 * @param {import('@playwright/test').Page} $page The page context.
 * @returns {Promise<void>}
 */
async function start($page) {

    await $page.goto('/sandbox-switch.html');

    const promiseReady = listen($page, 'switch-ready');

    await send($page, 'start-engine');

    await promiseReady;
}

/**
 * Performs a run of stage switches and returns the sampled reports.
 * @param {import('@playwright/test').Page} $page The page context.
 * @param {object} $detail The switch parameters.
 * @returns {Promise<Array<object>>}
 */
async function switchStages($page, $detail) {

    const promiseFinished = listen($page, 'switch-finished');

    await $page.evaluate(($detail) => {

        window.dispatchEvent(new CustomEvent('switch-stages', {'detail': $detail}));
    }, $detail);

    await promiseFinished;

    const error = await $page.evaluate(() => (window.$errorSwitch));

    expect(error).toBeUndefined();

    return $page.evaluate(() => (window.$reportsSwitch));
}

/**
 * Asserts that every report sampled the expected stage.
 * @param {Array<object>} $reports The reports to check.
 */
function expectMatched($reports) {

    $reports.forEach(($report) => {

        expect($report.$matched).toBe(true);
    });
}

/**
 * Reads the memory report of the sandbox.
 * @param {import('@playwright/test').Page} $page The page context.
 * @returns {Promise<object>}
 */
async function readMemory($page) {

    const promiseMemory = listen($page, 'memory-finished');

    await $page.evaluate(() => {

        window.dispatchEvent(new CustomEvent('memory-check'));
    });

    await promiseMemory;

    return $page.evaluate(() => (window.$memorySwitch));
}

test('stages switch without placeholders, stale textures or leaks', async ({page}) => {

    const errors = collectErrors(page);

    await start(page);

    const reports = await switchStages(page, {'count': 12, 'delay': 0});

    expect(reports).toHaveLength(12);

    expectMatched(reports);

    const memory = await readMemory(page);

    expect(memory.$texturesRelease).toBe(true);
    expect(memory.$actorsRelease).toBe(true);
    expect(memory.$promisesTextures).toBe(0);

    const promiseInput = listen(page, 'input-checked');

    await page.evaluate(() => {

        window.dispatchEvent(new CustomEvent('switch-input-check'));
    });

    await promiseInput;

    const input = await page.evaluate(() => (window.$inputSwitch));

    expect(input.$stageCreated).toBe(true);
    expect(input.$actorCount).toBeGreaterThan(input.$actorCountBefore);

    expect(errors).toHaveLength(0);
});

test('stages switch correctly even when switching faster than loading', async ({page}) => {

    const errors = collectErrors(page);

    await start(page);

    const reports = await switchStages(page, {'count': 24, 'delay': 0, 'rapid': true});

    expect(reports).toHaveLength(24);

    expectMatched(reports);

    const memory = await readMemory(page);

    expect(memory.$texturesRelease).toBe(true);
    expect(memory.$promisesTextures).toBe(0);

    expect(errors).toHaveLength(0);
});

test('re-entering the same stage does not accumulate resources', async ({page}) => {

    const errors = collectErrors(page);

    await start(page);

    const promiseReentered = listen(page, 'reenter-checked');

    await page.evaluate(() => {

        window.dispatchEvent(new CustomEvent('reenter-check', {'detail': {'count': 20}}));
    });

    await promiseReentered;

    const reload = await page.evaluate(() => (window.$reloadSwitch));

    expect(reload.$texturesStable).toBe(true);
    expect(reload.$promisesTextures).toBe(0);
    expect(reload.$sourcesFailed).toBe(0);

    expect(errors).toHaveLength(0);
});

test('terminating and restarting the engine returns to a clean initial state', async ({page}) => {

    const errors = collectErrors(page);

    await start(page);

    const promiseTerminated = listen(page, 'terminate-checked');

    await page.evaluate(() => {

        window.dispatchEvent(new CustomEvent('terminate-check'));
    });

    await promiseTerminated;

    const terminate = await page.evaluate(() => (window.$terminateSwitch));

    expect(terminate.$after.$stageDefined).toBe(false);
    expect(terminate.$after.$textures).toBe(0);
    expect(terminate.$after.$pending).toBe(0);
    expect(terminate.$after.$canvases).toBe(0);
    expect(terminate.$canvasesRestart).toBe(1);
    expect(terminate.$committed).toBe(true);
    expect(terminate.$matched).toBe(true);

    expect(errors).toHaveLength(0);
});
