// Reuses the buildQuad fixture from tests/e2e/helpers.ts, without the test runner.
import { expect } from '@playwright/test'
export async function createProject(page, name, frame = 'Quad X') {
    await page.getByTestId('new-project').click();
    await page.getByLabel('Name').fill(name);
    await page.locator('label').filter({ hasText: frame }).click();
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page).toHaveURL(/#\/workshop\//)
    await page.getByTestId('nav-/').click()
}
const library = (page) => page.getByTestId('part-library');
export const commit = async (page, id, value) => {
    await page.getByTestId(id).fill(value);
    await page.getByTestId(id).press('Enter');
};
/**
 * The propulsion spec's quad (four MN3110 KV470 with P13*4.4 on a Tattu 4S pack, 550 mm diagonal, 300 g frame),
 * with the two values no source states for these parts entered as a user would: the rotor inertia and the pack's
 * internal resistance (library gap-fills), plus the body drag. The environment values are entered when asked.
 */
export async function buildQuad(page, name, { environment }) {
    await page.evaluate(async () => {
        const api = globalThis.api
        const all = (await api.components.list()).data;
        const byName = (n) => all.find((c) => c.name === n);
        await api.components.setFill(byName('MN3110 KV470').id, 'rotorInertia', { value: 150, unit: 'g·cm²', source: 'measured', condition: 'bifilar pendulum, bell and shaft' });
        // The air density of T-Motor's bench table: no source states it, so it is the user's entry for that data.
        await api.components.setFill(byName('MN3110 KV470').id, 'referenceDensity', { value: 1.225, unit: 'kg/m³', source: 'user', condition: 'bench air, as stated by the user' });
        await api.components.setFill(byName('Tattu G-Tech 5200mAh 4S 35C').id, 'internalResistance', { value: 12, unit: 'mΩ', source: 'measured', condition: '4-wire AC, 1 kHz, 25 °C' });
    });
    await createProject(page, name);
    await page.getByTestId('recent-projects').getByRole('link', { name }).click();
    await expect(page.getByTestId('viewport-3d').locator('canvas')).toBeVisible();
    await commit(page, 'frame-motorDiagonal', '550');
    for (let n = 1; n <= 4; n++) {
        await page.getByTestId(`mount-motor-${n}`).click();
        await library(page).getByRole('button', { name: 'Motor' }).click();
        await page.getByTestId('part-component').selectOption({ label: 'T-Motor MN3110 KV470' });
        await library(page).getByRole('button', { name: 'Propeller' }).click();
        await page.getByTestId('part-component').selectOption({ label: 'T-Motor P13*4.4 CF propeller' });
    }
    await page.getByTestId('viewport-3d').click({ position: { x: 5, y: 5 } }); // deselect: the battery goes on the frame
    await library(page).getByRole('button', { name: 'Battery' }).click();
    await page.getByTestId('part-component').selectOption({ label: 'Tattu Tattu G-Tech 5200mAh 4S 35C' });
    await commit(page, 'frame-mass', '300');
    await commit(page, 'body-cd-x', '1.1');
    if (environment) {
        await commit(page, 'ground-friction', '0.6');
        await commit(page, 'ground-restitution', '0.1');
        await expect(page.getByTestId('environment-ready')).toBeVisible();
    }
    // Let the debounced save reach the database before leaving the workshop.
    await page.waitForTimeout(600);
}
