import { prepareSlides } from './slides.mjs'
import { _electron as electron, chromium, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildQuad, commit } from './fixture.mjs';
import { here, out, segments, timeline } from './media.mjs';
const root = resolve(here, '../../..');
const size = { width: 1920, height: 1080 };
const project = 'Guide quad';
const profile = join(out, 'profile');
const launch = async (record = false) => {
    const app = await electron.launch({
        args: ['--force-device-scale-factor=1', root], cwd: root,
        env: { ...process.env, BLAZE_UAV_USER_DATA: profile, ELECTRON_RENDERER_URL: '', BLAZE_UAV_TEST_HOOKS: '1' },
        ...(record ? { recordVideo: { dir: join(out, 'raw'), size } } : {}),
    });
    const page = await app.firstWindow();
    await page.context().route(/^https?:/, route => route.abort());
    await page.waitForLoadState('domcontentloaded');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => { w.setIgnoreMouseEvents(true); w.setContentSize(1920, 1080); }));
    await page.setViewportSize(size);
    return { app, page };
};
const open = async (page, route) => {
    await page.getByTestId(`nav-/${route}`).click();
};
async function capture() {
    await mkdir(out, { recursive: true });
    timeline();
    await prepareSlides();
    // A fresh profile each run, entirely inside the permitted output directory.
    const { rm } = await import('node:fs/promises');
    const profilePath = resolve(profile);
    if (!profilePath.startsWith(resolve(out) + '\\'))
        throw Error('Profile escaped output directory');
    await rm(profilePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    const seed = await launch();
    try {
        await buildQuad(seed.page, project, { environment: true });
    }
    finally {
        await seed.app.close();
    }
    const browser = await chromium.launch({ headless: true });
    try {
        for (const s of segments) {
            console.log(`${s.id}: ${s.duration.toFixed(2)} seconds`);
            if (s.kind === 'slide') {
                const path = join(out, s.id + '.html');
                const context = await browser.newContext({ viewport: size, recordVideo: { dir: join(out, 'raw'), size } });
                await context.route(/^https?:/, r => r.abort());
                const page = await context.newPage(), video = page.video();
                await page.goto(pathToFileURL(path).href);
                await page.evaluate(() => document.fonts.ready);
                await page.screenshot({ path: join(out, s.id + '.png') });
                await page.waitForTimeout(s.duration * 1000);
                await context.close();
                await video.saveAs(join(out, s.id + '.webm'));
                await video.delete();
                continue;
            }
            const { app, page } = await launch(true);
            const video = page.video();
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            let action = async () => { };
            try {
                if (s.id.includes('launch-clip')) {
                    action = async () => { await page.waitForTimeout(4000); await page.getByTestId('recent-projects').getByRole('link', { name: project }).click(); await expect(page.getByTestId('viewport-3d').locator('canvas')).toBeVisible(); };
                }
                else if (s.id.includes('analysis-clip')) {
                    await open(page, 'analysis');
                    await expect(page.getByTestId('analysis-mass')).toBeVisible();
                    action = async () => { await page.waitForTimeout(8000); await page.getByTestId('analysis-mass').scrollIntoViewIfNeeded(); await page.mouse.wheel(0, 450); };
                }
                else if (s.id.includes('flight-clip')) {
                    await open(page, 'flight');
                    await commit(page, 'flight-altitude', '0');
                    await commit(page, 'flight-cutoff-value', '12');
                    await page.getByTestId('flight-mode').selectOption('position');
                    await page.getByRole('checkbox', { name: 'Record this flight', exact: true }).check();
                    await expect(page.getByTestId('flight-ready')).toBeVisible();
                    action = async () => {
                        await page.getByTestId('flight-start').click();
                        await expect(page.locator('[data-phase=flight]')).toBeVisible({ timeout: 130000 });
                        await page.keyboard.press('f');
                        await expect(page.getByRole('button', { name: 'Takeoff', exact: true })).toBeEnabled();
                        await commit(page, 'flight-takeoff-altitude', '3');
                        await page.getByRole('button', { name: 'Takeoff', exact: true }).click();
                        await page.waitForTimeout(8000);
                        await page.getByRole('button', { name: 'Hold', exact: true }).click();
                        await page.waitForTimeout(7000);
                        await page.getByRole('button', { name: 'Land', exact: true }).click();
                        await page.waitForTimeout(9000);
                        await page.keyboard.press('Escape');
                        await page.getByTestId('flight-stop').click();
                    };
                }
                else if (s.id.includes('scenario-clip')) {
                    await open(page, 'scenarios');
                    action = async () => { await page.getByTestId('scenario-run-balanced_hover').click(); await expect(page.getByTestId('scenario-verdict-balanced_hover')).toHaveText('Pass', { timeout: 60000 }); await page.getByTestId('scenario-toggle-balanced_hover').click(); await page.getByTestId('scenario-result-balanced_hover').scrollIntoViewIfNeeded(); };
                }
                else if (s.id.includes('tuning-clip')) {
                    await open(page, 'tuning');
                    await page.getByLabel('Step', { exact: true }).selectOption('Roll rate');
                    await page.getByLabel('Amplitude (rad/s)', { exact: true }).fill(String(10 * Math.PI / 180));
                    await page.getByLabel('Hold (s)', { exact: true }).fill('1');
                    await page.getByLabel('Duration (s, including hold)', { exact: true }).fill('10');
                    await page.getByLabel('Decimation (simulation steps per sample)', { exact: true }).fill('4');
                    action = async () => { await page.getByRole('button', { name: 'Run step test', exact: true }).click(); await expect(page.getByRole('heading', { name: 'Metrics', exact: true })).toBeVisible({ timeout: 30000 }); await page.getByRole('heading', { name: 'Metrics', exact: true }).scrollIntoViewIfNeeded(); };
                }
                else if (s.id.includes('telemetry-clip')) {
                    await open(page, 'telemetry');
                    await page.getByRole('button', { name: 'Flight Simulator', exact: true }).first().click();
                    action = async () => { await page.getByRole('button', { name: 'Play', exact: true }).click(); await page.waitForTimeout(8000); await page.getByRole('button', { name: 'Pause', exact: true }).click(); await page.getByRole('button', { name: 'Next sample', exact: true }).click(); await page.waitForTimeout(4000); await page.getByRole('link', { name: 'Report', exact: true }).click(); await expect(page.getByRole('button', { name: 'Save as PDF' })).toBeVisible(); };
                }
                else if (s.id.includes('settings-clip')) {
                    await open(page, 'settings');
                    action = async () => { await page.waitForTimeout(6000); await page.getByRole('button', { name: 'Preview diagnostics', exact: true }).click(); };
                }
                await page.evaluate(({ title, caption }) => {
                    const el = document.createElement('aside');
                    el.id = 'guide-caption';
                    el.style.cssText = 'position:fixed;left:280px;right:32px;bottom:24px;z-index:2147483647;pointer-events:none;background:var(--color-chrome);color:var(--color-fg);border-left:4px solid var(--color-accent);padding:18px 26px;font-family:var(--font-sans);font-size:23px;line-height:1.4';
                    const h = document.createElement('strong');
                    h.textContent = title;
                    h.style.cssText = 'display:block;color:var(--color-accent);font-size:26px';
                    el.append(h, document.createTextNode(caption));
                    document.body.append(el);
                }, { title: s.title, caption: s.caption });
                const started = Date.now();
                await action();
                const remaining = s.duration * 1000 - (Date.now() - started);
                if (remaining < 0)
                    throw Error(`Actions exceed narration in ${s.id} by ${-remaining}ms`);
                await page.screenshot({ path: join(out, s.id + '.png') });
                await page.waitForTimeout(Math.max(0, s.duration * 1000 - (Date.now() - started)));
                expect(errors).toEqual([]);
            }
            finally {
                await app.close();
            }
            await video.saveAs(join(out, s.id + '.webm'));
            await video.delete();
        }
    }
    finally {
        await browser.close();
    }
}
await capture();
