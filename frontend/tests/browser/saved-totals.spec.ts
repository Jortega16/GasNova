import { test, expect } from '@playwright/test';
const snapshot = {
  Pump: 1, Nozzles: [
    { Nozzle: 1, FuelGradeName: 'Diesel', Volume: 123456.789, Amount: 987654.321 },
    { Nozzle: 3, Volume: 0, Amount: 0 },
  ], native_unit: 'galUS', queried_at: '2026-12-08T12:00:00Z', source: 'PumpGetLastSavedTotals',
};

test('only reads on demand and shows native counters without conversion', async ({ page }, info) => {
  const requests: string[] = [];
  await page.route('**/pumps/*/last-saved-totals', async route => {
    requests.push(route.request().method());
    await route.fulfill({ json: { data: snapshot } });
  });
  await page.goto('/tests/saved-totals.html');
  await expect(page.getByRole('button', { name: 'Consultar totalizadores guardados' })).toBeVisible();
  expect(requests).toEqual([]);
  await page.getByRole('button', { name: 'Consultar totalizadores guardados' }).click();
  await expect(page.getByRole('columnheader', { name: 'Volumen (gal US)' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '123 456,789', exact: true })).toBeVisible();
  await expect(page.getByRole('row')).toHaveCount(3);
  await expect(page.getByRole('status')).toContainText('La fecha de medición no está disponible');
  expect(requests).toEqual(['GET']);
  await page.screenshot({ path: info.outputPath('saved-totals.png'), fullPage: true });
  await page.getByLabel('Bomba (1–100)').fill('7');
  await expect(page.getByRole('table')).toHaveCount(0);
  await page.getByLabel('Bomba (1–100)').fill('101');
  await expect(page.getByRole('button')).toBeDisabled();
});

test('unknown units stay explicitly unknown', async ({ page }) => {
  await page.route('**/pumps/*/last-saved-totals', route => route.fulfill({ json: { data: { ...snapshot, native_unit: null } } }));
  await page.goto('/tests/saved-totals.html');
  await page.getByRole('button').click();
  await expect(page.getByText('Unidad nativa sin confirmar.', { exact: false })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Volumen (unidades nativas)' })).toBeVisible();
});

test('a failed refresh clears old values and does not attempt writes', async ({ page }) => {
  let calls = 0;
  await page.route('**/pumps/*/last-saved-totals', route => {
    expect(route.request().method()).toBe('GET');
    calls++;
    return calls === 1 ? route.fulfill({ json: { data: snapshot } }) : route.fulfill({ status: 400, json: { error: 'Not available' } });
  });
  await page.goto('/tests/saved-totals.html');
  await page.getByRole('button').click();
  await expect(page.getByRole('table')).toBeVisible();
  await page.getByRole('button').click();
  await expect(page.getByRole('alert')).toContainText('Not available');
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(calls).toBe(2);
});

test('empty nozzles are displayed as unavailable, not zero totals', async ({ page }) => {
  await page.route('**/pumps/*/last-saved-totals', route => route.fulfill({ json: { data: { ...snapshot, Nozzles: [] } } }));
  await page.goto('/tests/saved-totals.html');
  await page.getByRole('button').click();
  await expect(page.getByText('El controlador no devolvió totalizadores de mangueras.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});
