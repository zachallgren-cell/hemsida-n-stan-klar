// Optional visual and end-to-end check, run from the project root with local Chrome.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright-core');
import { readFile } from 'node:fs/promises';
import { setup } from './helpers/adm08-db.mjs';
import { staffId } from './helpers/planning-db.mjs';
const c = await setup();
await c.insert();
await c.db.query('update bookings set booking_date=$1 where id=1', [c.today]);
const job = await c.admin(() => c.rpc('admin_create_staff_shift', ['1', 120, 0, 1]));
await c.admin(() => c.rpc('admin_assign_staff_job', [job, staffId]));
await c.db.query("update staff_profiles set role='supervisor' where user_id=$1", [staffId]);
await c.call('admin', 'employee', {
  person: staffId,
  hired: '2025-01-01',
  number: '103',
  owner: false,
  team: 'Öst',
});
await c.call('admin', 'rate', {
  person: staffId,
  wage: 150,
  valid: '2025-01-01',
  holiday: 12,
  fee: 30,
  extra: 15,
  category: 0,
});
await c.db.query("update staff_jobs set scheduled_start=now()-interval '10 minutes' where id=$1", [job]);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: 'Europe/Stockholm' });
page.setDefaultTimeout(8000);
page.on('console', (m) => console.log(m.type(), m.text().slice(0, 200)));
page.on('requestfailed', (r) => console.log('failed', r.url().slice(0, 120)));
page.on('pageerror', (e) => {
  console.error(e.message);
  process.exitCode = 1;
});
let role = 'staff',
  pending = Promise.resolve();
await page.exposeFunction('invoke', (name, args) => {
  const f = pending
    .then(() =>
      c[role](async () => {
        if (name === 'staff_list_jobs') return (await c.db.query('select * from staff_list_jobs()')).rows;
        if (
          ![
            'adm08',
            'staff_get_me',
            'staff_planning',
            'staff_get_job',
            'work_order_get_for_job',
            'staff_stop_job_time',
          ].includes(name)
        )
          return [];
        return c.rpc(name, Object.values(args));
      }),
    )
    .then((data) => ({ data }))
    .catch((e) => {
      console.log(name, e.message);
      return { error: { message: e.message } };
    });
  pending = f;
  return f;
});
await page.route('**/*', async (r) => {
  const url = new URL(r.request().url()),
    path = url.pathname.slice(1);
  if (url.hostname !== 'localhost' || !/^([\w.-]+\/)?[\w.-]+$/.test(path)) return r.abort();
  try {
    let body = await readFile(path);
    if (path.endsWith('.html'))
      body = body.toString().replace(/<script src="vendor\/supabase[^>]+><\/script>/, '');
    return r.fulfill({
      body,
      contentType:
        { js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', html: 'text/html' }[
          path.split('.').pop()
        ] || 'image/png',
    });
  } catch {
    console.log('missing', path);
    return r.abort();
  }
});
await page.addInitScript(() => {
  const q = new Proxy({ then: (fn) => fn({ data: [] }) }, { get: (t, k) => t[k] || (() => q) });
  window.supabase = {
    createClient: () => ({
      from: () => q,
      auth: {
        onAuthStateChange: () => {},
        getSession: async () => ({
          data: { session: { user: { email: 'test@example.invalid' }, access_token: 'test' } },
        }),
        mfa: {
          getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal2', nextLevel: 'aal2' } }),
        },
      },
      rpc: (name, args = {}) => window.invoke(name, args),
    }),
  };
});
const press = async (text) =>
  page.locator('.a8').getByRole('button', { name: text, exact: true }).first().click();
const shot = async (n) => {
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'docs/adm08-' + n + '.jpg', quality: 85 });
  assert.ok(await page.evaluate(() => innerWidth >= document.body.scrollWidth), n);
};
try {
  await page.goto('http://localhost/personal.html');
  await press('Stämpla in');
  await page.waitForSelector('[data-op=break]');
  await page.reload();
  await press('Starta rast');
  await press('Avsluta rast');
  await page.waitForSelector('[data-op=break]');
  await shot('mobil');
  await page.waitForFunction(() => document.querySelector('#paidTime').textContent !== '00:00:00');
  await page.locator('#staffJobList [data-job-id]').first().click();
  await press('Starta putsning');
  await press('Pausa putsning');
  await press('Återuppta putsning');
  await press('Avsluta putsning');
  await page.locator('#staffJobClose').click();
  await press('Stämpla ut');
  await page.locator('#myTime summary').filter({ hasText: 'Begär saknat pass' }).click();
  const request = page.locator('#myTime form[data-action=request]').first();
  await request.locator('[name=started]').fill('2025-11-06T08:00');
  await request.locator('[name=ended]').fill('2025-11-06T16:00');
  await request.locator('[name=reason]').fill('Testpass för november');
  await request.locator('button').click();
  await page.waitForSelector('#myTime .a8-actions button');
  await page.waitForFunction(() =>
    document.querySelector('#myTime').textContent.includes('Testpass för november'),
  );
  role = 'admin';
  await page.setViewportSize({ width: 1400, height: 940 });
  await page.goto('http://localhost/admin.html');
  await page.locator('[data-admin-view=time]').click();
  await press('Tidrapporter');
  await press('Kalender');
  await press('Avvikelser');
  await page.locator('#timeRoot summary').filter({ hasText: 'Testpass för november' }).click();
  const decision = page.locator('#timeRoot form[data-action=decision]').first();
  await decision.locator('[name=reason]').fill('Verifierat testpass');
  await decision.locator('button').click();
  await page.waitForFunction(() => document.querySelector('#timeRoot').textContent.includes('Godkänd'));
  await page.locator('#timeRoot summary').filter({ hasText: '2025-11-06' }).first().click();
  const approve = page.locator('#timeRoot form[data-action=approve]:visible').first();
  await approve.locator('[name=reason]').fill('Verifierat');
  await approve.locator('button').click();
  await press('Inställningar');
  await press('Löneunderlag');
  await page.locator('#timeRoot [type=month]').fill('2025-11');
  await page.locator('#timeRoot summary').filter({ hasText: 'Godkännande' }).click();
  await press('Godkänn och lås hela månaden');
  await page.locator('#timeRoot .a8-note').filter({ hasText: 'Låst v1' }).waitFor();
  for (const label of ['PDF', 'Excel']) {
    const download = page.waitForEvent('download');
    await press(label);
    const f = await download;
    const bytes = await readFile(await f.path());
    assert.equal(bytes.subarray(0, 2).toString(), label === 'PDF' ? '%P' : 'PK');
  }
  await press('Statistik');
  await shot('admin');
  await page.locator('[data-admin-view=goals]').click();
  await page.getByText('Skapa mål', { exact: true }).click();
  const form = page.locator('form[data-action=goal]').first();
  await form.locator('[name=name]').fill('Kvalitetsuppföljning');
  await form.locator('[name=target]').fill('90');
  await form.locator('[name=state]').selectOption('Aktivt');
  await form.locator('button').click();
  await page.getByText('Kvalitetsuppföljning', { exact: true }).waitFor();
  const first = page.locator('#goalsRoot article').filter({ hasText: 'Kvalitetsuppföljning' });
  await first.getByText('Följ upp', { exact: true }).click();
  await first.locator('[name=value]').fill('82');
  await first.locator('[name=note]').fill('Testobservation');
  await first.locator('[data-action=observe] button').click();
  await first.locator('progress').waitFor();
  await shot('mal');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('mal-mobil');
} catch (e) {
  console.error(e.message, (await page.locator('body').innerText()).slice(0, 1100));
  process.exitCode = 1;
} finally {
  await browser.close();
  await c.db.close();
}
