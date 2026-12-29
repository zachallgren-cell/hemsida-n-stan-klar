import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers/adm08-db.mjs';
import { adminId, staffId, otherId } from './helpers/planning-db.mjs';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const reason = 'Kontrollerat mot arbetsorder',
  month = '2025-02-01';
const at = (day, h) =>
  '2025-02-' + String(day).padStart(2, '0') + 'T' + String(h).padStart(2, '0') + ':00:00+01:00';
test('ADM-08 · PostgreSQL efter tidigare bokningar, ADM-02 och ADM-07', async (t) => {
  const c = await setup(),
    { db, call } = c;
  const admin = (op, p) => call('admin', op, { reason, ...p });
  const staff = (op, p) => call('staff', op, p);
  const add = (person, day, start, end, category = 1) =>
    admin('correct', { person, kind: 'pass', started: at(day, start), ended: at(day, end), category });
  const span = (job, member, start, end) =>
    admin('span', { job, member, started: at(5, start), ended: at(5, end) });
  const rows = async () => (await admin()).rows;
  try {
    await t.test('Behörigheter, omstart, dubbla anrop och flera raster', async () => {
      await assert.rejects(c.as(adminId, 'aal1', () => c.rpc('adm08', ['read', {}])));
      await assert.rejects(c.other(() => db.query('select * from adm08.rate')));
      await assert.rejects(staff('rate', { person: otherId, wage: 999 }));
      const key = crypto.randomUUID();
      await staff('in', { key });
      await staff('in', { key });
      await assert.rejects(staff('in'));
      await staff('break');
      await assert.rejects(staff('break'));
      await assert.rejects(staff('out'));
      await staff('resume');
      await staff('break');
      await staff('resume');
      assert.equal((await staff()).rows[0].details.length, 2);
      await staff('out');
      assert.equal((await staff()).rows[0].issue, 'Utan schema');
      assert.equal((await call('other')).rows, null);
    });
    await t.test('Timlön med datum, rättelse, granskning och överlapp', async () => {
      for (const person of [staffId, otherId]) {
        await admin('employee', {
          person,
          number: person.slice(-2),
          hired: '2024-01-01',
          owner: false,
          team: 'Öst',
        });
        await admin('rate', { person, valid: month, wage: 150, category: 0, holiday: 10, fee: 20, extra: 5 });
        await add(person, 5, 8, 16);
      }
      await admin('rate', {
        person: staffId,
        valid: '2025-02-15',
        wage: 170,
        category: 0,
        holiday: 10,
        fee: 20,
        extra: 5,
      });
      await staff('request', { kind: 'pass', started: at(20, 8), ended: at(20, 10), reason });
      const q = (await admin()).requests[0];
      await admin('accept', { id: q.id });
      await assert.rejects(admin('accept', { id: q.id }));
      await assert.rejects(add(staffId, 20, 9, 11), /Överlapp/);
      const r = (await staff()).rows;
      assert.ok(r.every((x) => x.person === staffId));
      assert.equal(r.find((x) => x.day === '2025-02-20').gross, 340);
      assert.equal(r.find((x) => x.day === '2025-02-05').cost, undefined);
      assert.equal((await rows()).find((x) => x.day === '2025-02-05' && x.person === staffId).cost, 1624);
    });
    await t.test('Tre jobb, två hela dagar, tredje person deltid, delägarkostnad', async () => {
      await admin('profile', { name: 'Delägare' });
      await admin('employee', { person: adminId, owner: true });
      for (const category of [1, 2])
        await admin('rate', { person: adminId, valid: month, category, wage: 220 });
      await add(adminId, 5, 8, 11);
      await admin('manual', { category: 2, started: at(5, 11), ended: at(5, 13) });
      let first;
      for (const [a, b] of [
        [8, 11],
        [11, 13],
        [13, 15],
      ]) {
        const job = await c.job();
        first ??= job;
        for (const member of [null, staffId, otherId]) await span(job, member, a, b);
      }
      await span(first, adminId, 9, 10);
      const data = await admin();
      assert.equal(data.errors, null);
      const alloc = data.allocation;
      assert.equal(alloc.length, 7);
      assert.equal(alloc.find((x) => x.person === adminId).overhead, 7200);
      for (const person of [staffId, otherId]) {
        let list = alloc.filter((x) => x.person === person);
        assert.equal(
          list.reduce((s, x) => s + x.clean + x.overhead, 0),
          28800,
        );
        assert.deepEqual(
          list.map((x) => x.overhead),
          [1200, 1200, 1200],
        );
      }
      assert.equal(data.rows.find((r) => r.category === 2).owner_cost, 440);
      const shift = data.rows.find((r) => r.day === '2025-02-05' && r.person === staffId).id;
      await admin('correct', {
        person: staffId,
        kind: 'rast',
        shift,
        started: at(5, 9),
        ended: at(5, 10),
        paid: true,
      });
      assert.equal((await rows()).find((r) => r.id === shift).clean, 21600);
      await assert.rejects(
        admin('correct', { person: staffId, kind: 'rast', shift, started: at(5, 9), ended: at(5, 11) }),
      );
    });
    await t.test('Lås, rättelse, versioner och export', async () => {
      await assert.rejects(admin('lock', { month }));
      for (const r of await rows()) if (r.day.startsWith('2025-02')) await admin('approve', { shift: r.id });
      await admin('lock', { month });
      const p = await admin('payroll', { month });
      assert.equal(p.version, 1);
      assert.equal(p.rows.length, 3);
      assert.ok(p.rows.every((r) => !r.owner));
      await assert.rejects(staff('payroll', { month }));
      await assert.rejects(add(otherId, 21, 8, 10), /Låst/);
      await admin('reopen', { month });
      await add(otherId, 21, 8, 10);
      await admin('approve', { shift: (await rows()).find((x) => x.day === '2025-02-21').id });
      await admin('lock', { month });
      assert.equal((await admin('payroll', { month })).version, 2);
      assert.deepEqual(await admin('payroll', { month, version: 1 }), p);
      const ctx = {
        TextEncoder,
        TextDecoder,
        Uint8Array,
        ArrayBuffer,
        atob,
        btoa,
        console,
        navigator: { userAgent: 'test' },
        setTimeout,
        clearTimeout,
      };
      ctx.window = ctx.self = ctx;
      for (const file of ['vendor/fflate.min.js', 'vendor/jspdf.umd.min.js', 'adm08-export.js'])
        vm.runInNewContext(await readFile(new URL('../' + file, import.meta.url), 'utf8'), ctx);
      const exp = ctx.BergaExport;
      for (const person of ['', staffId]) {
        const data = exp.sheets(p, person);
        assert.equal(data[0][1].length, person ? 2 : 3);
        assert.equal(Buffer.from(exp.pdf(data)).subarray(0, 4).toString(), '%PDF');
        const zip = ctx.fflate.unzipSync(exp.xlsx(data));
        assert.ok(zip['xl/worksheets/s4.xml']);
      }
    });
    await t.test('Mål, null, noll i nämnare och ekonomisk sekretess', async () => {
      const x = {
        name: 'Test',
        metric: 'productive',
        unit: '%',
        target: 75,
        op: '>=',
        category: 'Personal',
        starts: month,
        ends: '2025-02-28',
        visible: true,
        state: 'Aktivt',
      };
      await admin('goal', x);
      const g = (await staff('goals')).list[0];
      assert.ok(g.series.at(-1).value > 0);
      assert.equal(g.history, undefined);
      await admin('goal', { ...x, name: 'Saknas', starts: '2024-01-01', ends: '2024-03-01' });
      assert.equal((await staff('goals')).list[0].series, null);
      await admin('manual', { category: 2, started: '2025-04-22T12:00', ended: '2025-04-22T13:00' });
      await admin('goal', {
        ...x,
        name: 'Ingen operativ tid',
        person: adminId,
        starts: '2025-04-22',
        ends: '2025-04-22',
      });
      assert.equal(
        (await admin('goals')).list.find((r) => r.name === 'Ingen operativ tid').series[0].value,
        null,
      );
      await assert.rejects(admin('goal', { ...x, name: 'Kostnad', metric: 'cost' }));
      await admin('goal', { ...x, name: 'Manuell', metric: 'manual' });
      const id = (await admin('goals')).list.find((r) => r.name === 'Manuell').id;
      await admin('observe', { goal: id, value: 0, day: month, note: 'Mätning' });
      assert.equal((await staff('goals')).list.find((r) => r.name === 'Manuell').series[0].value, 0);
    });
    await t.test('Arbetsledare, tilldelning, påminnelse och paus', async () => {
      const job = await c.job(0, '10:00', 120, 2);
      await c.admin(() => c.rpc('admin_assign_staff_job', [job, staffId]));
      await c.admin(() => c.rpc('admin_assign_staff_job', [job, otherId]));
      await assert.rejects(staff('start', { job }));
      await db.query("update staff_profiles set role='supervisor' where user_id=$1", [staffId]);
      await db.query("update staff_jobs set scheduled_start=now()-interval '15 minutes' where id=$1", [job]);
      await db.exec('select adm08.notify();select adm08.notify()');
      assert.equal((await call('other')).notices.length, 1);
      await call('other', 'in');
      assert.equal((await call('other')).notices, null);
      await staff('in');
      await assert.rejects(staff('start', { job: await c.job() }));
      await staff('start', { job });
      await staff('leave', { job, member: otherId });
      await staff('join', { job, member: otherId });
      await staff('pause', { job });
      await staff('continue', { job });
      const watch = await staff('watch', { job });
      assert.equal(watch.state, 'running');
      assert.equal(watch.revenue, undefined);
      await staff('stop', { job });
      await staff('out');
      await call('other', 'out');
      assert.equal((await call('other')).rows[0].status, 'Automatiskt godkänd');
      assert.ok((await admin()).roster.some((r) => r.job === job));
      await c.staff(() => c.rpc('staff_stop_job_time', [job, 'completed']));
    });
    await t.test('Sommartid och vintertid, öppet över midnatt', async () => {
      for (const [day, next, h] of [
        ['2025-03-30', '2025-03-31', 23],
        ['2025-10-26', '2025-10-27', 25],
      ]) {
        await admin('correct', {
          person: otherId,
          kind: 'pass',
          started: day + 'T00:00',
          ended: next + 'T00:00',
        });
        assert.equal((await rows()).find((r) => r.day === day).paid_seconds, 3600 * h);
      }
      await db.query(
        "insert into adm08.shift(person,category,started) values($1,1,now()-interval '2 days')",
        [adminId],
      );
      assert.equal((await rows()).find((r) => !r.ended).issue, 'Saknad utstämpling');
    });
  } finally {
    await db.close();
  }
});

test('ADM-08 · parallella RPC-anrop med samma och olika anropsnycklar', async () => {
  const c = await setup();
  try {
    // Queue independent SQL statements concurrently. PGlite has one backend.
    const send = (key) => c.rpc('adm08', ['in', { key }]);
    await c.db.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: staffId, aal: 'aal1' }),
    ]);
    await c.db.exec('set role authenticated');
    const key = crypto.randomUUID();
    const results = await Promise.allSettled([send(key), send(key), send(crypto.randomUUID())]);
    assert.equal(results.filter((x) => x.status === 'fulfilled').length, 2);
    const data = await c.rpc('adm08', ['read', {}]);
    assert.equal(data.rows.length, 1);
    await assert.rejects(
      c.rpc('adm08', ['out', { key: crypto.randomUUID(), expected: crypto.randomUUID() }]),
      /ändrats/,
    );
  } finally {
    await c.db.close();
  }
});

test('ADM-08 · 30 och 60 minuter, ändrat schema, öppna pass och inaktuella påminnelser', async () => {
  const c = await setup();
  try {
    const job = await c.job();
    await c.admin(() => c.rpc('admin_assign_staff_job', [job, staffId]));
    await c.db.query("update staff_jobs set scheduled_start=now()-interval '181 minutes' where id=$1", [job]);
    await c.db.query(
      "insert into adm08.shift(person,category,started) values($1,1,now()-interval '181 minutes')",
      [staffId],
    );
    assert.equal((await c.call('staff')).notices[0].kind, 'clock_out');
    assert.equal((await c.call('admin')).notices[0].kind, 'clock_lead');
    await c.db.query("update staff_jobs set scheduled_start=now()-interval '10 minutes' where id=$1", [job]);
    assert.equal((await c.call('staff')).notices, null);
    assert.equal((await c.call('admin')).notices, null);
    await c.call('staff', 'out');
    assert.equal((await c.call('staff')).notices, null);
  } finally {
    await c.db.close();
  }
});

test('ADM-08 · samma enhet, två timmar, tredje personen, EKO-08, individuell fördelning', async () => {
  const c = await setup();
  try {
    const job = await c.job(2, '10:00', 120, 2);
    await c.db.query('update staff_jobs set travel_minutes=0 where id=$1', [job]);
    await c.db.query(
      'insert into booking_work_orders(booking_id,packing_minutes) select booking_id,0 from staff_jobs where id=$1 on conflict(booking_id) do update set packing_minutes=0',
      [job],
    );
    await c.call('admin', 'profile', { name: 'TEST' });
    const save = (op, person, h) =>
      c.call('admin', op, {
        job,
        kind: 'pass',
        reason: 'TEST',
        ...(op === 'span' ? { member: person } : { person }),
        started: at(6, h),
        ended: at(6, 10),
      });
    await save('span', null, 8);
    for (const person of [staffId, otherId, adminId]) {
      const h = person === adminId ? 9 : 8;
      await save('correct', person, h);
      await save('span', person, h);
    }
    const q = async () => (await c.db.query('select * from adm08.job_actuals where id=$1', [job])).rows[0];
    const data = await q();
    assert.equal(+data.clock_seconds, 7200);
    assert.equal(+data.measured, 18000);
    assert.equal(data.eko08, true);
    for (const row of (await c.call('admin')).rows)
      await c.call('admin', 'approve', { shift: row.id, reason });
    await c.db.query(
      "update staff_jobs set window_count='50 fönster totalt',commission_base_ex_vat_ore=300000 where id=$1",
      [job],
    );
    for (const [metric, expected] of [
      ['windows', 10],
      ['within', 0],
      ['revenue', 600],
    ]) {
      await c.call('admin', 'goal', {
        name: metric,
        metric,
        unit: 'test',
        target: 99,
        op: '>=',
        category: 'Produktivitet',
        starts: month,
        ends: '2025-02-28',
        visible: false,
        state: 'Utkast',
      });
      const goal = (await c.call('admin', 'goals')).list.find((x) => x.name === metric);
      assert.equal(goal.series.at(-1).value, expected);
    }
    await c.db.query('update staff_jobs set estimated_minutes=121 where id=$1', [job]);
    assert.equal((await q()).eko08, false);
    await c.db.query('update staff_jobs set travel_minutes=null where id=$1', [job]);
    assert.equal((await q()).eko08, null);
  } finally {
    await c.db.close();
  }
});
