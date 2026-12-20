import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('gasnova_api_user', JSON.stringify({ role: 'Admin' }));
    localStorage.setItem('gasnova_api_token', 'test-token');
  });
});

test('reads without writing, applies explicit choices, and resets on pump change', async ({ page }, testInfo) => {
  const writes: unknown[] = [];
  await page.route('**/configuration/pumps/*/automatic-operation', async route => {
    if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: { Pump: 1, State: 'Off', AutoCloseTransaction: writes.length ? 'On' : 'Off' } } });
  });
  await page.goto('/tests/automatic-operation.html');
  await expect(page.getByText('Estado sin consultar.', { exact: false })).toBeVisible();
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Consultar bomba' }).click();
  await expect(page.getByRole('button', { name: 'Aplicar a bomba 1 y verificar' })).toBeDisabled();
  await page.getByLabel('Cerrar automáticamente al terminar el despacho').check();
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Aplicar a bomba 1 y verificar' }).click();
  await expect(page.getByRole('status')).toContainText('aplicada y verificada');
  expect(writes).toEqual([{ state: 'Off', auto_close_transaction: 'On' }]);
  await page.screenshot({ path: testInfo.outputPath('automatic-operation.png'), fullPage: true });
  await page.getByLabel('Bomba', { exact: true }).fill('7');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  expect(writes).toHaveLength(1);
});

test('uncertain write requires a fresh read before any retry', async ({ page }) => {
  let writes = 0;
  await page.route('**/configuration/pumps/*/automatic-operation', async route => {
    if (route.request().method() === 'PUT') {
      writes++;
      return route.fulfill({ status: 400, json: { error: 'verification failed' } });
    }
    await route.fulfill({ json: { data: { Pump: 1, State: 'Off', AutoCloseTransaction: 'Off' } } });
  });
  await page.goto('/tests/automatic-operation.html');
  await page.getByRole('button', { name: 'Consultar bomba' }).click();
  await page.getByLabel('Autorizar automáticamente al levantar la pistola').check();
  await page.getByRole('button', { name: 'Aplicar a bomba 1 y verificar' }).click();
  await expect(page.getByRole('alert')).toContainText('Consulte la bomba');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  expect(writes).toBe(1);
});

test('failed read never offers editable settings', async ({ page }) => {
  await page.route('**/configuration/pumps/*/automatic-operation', route => route.abort());
  await page.goto('/tests/automatic-operation.html');
  await page.getByRole('button', { name: 'Consultar bomba' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
});
