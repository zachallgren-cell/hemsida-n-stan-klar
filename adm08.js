(() => {
  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[x],
    );
  const date = (v, time = false) =>
    v
      ? new Intl.DateTimeFormat('sv-SE', {
          timeZone: 'Europe/Stockholm',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          ...(time ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : {}),
        }).format(new Date(v))
      : '';
  const plus = (day, n) => new Date(Date.parse(day + 'T12:00Z') + n * 86400000).toISOString().slice(0, 10);
  const week = (d) => plus(d, -((new Date(d).getUTCDay() + 6) % 7));
  const fmt = (n) =>
    n == null ? 'Underlag saknas' : Number(n).toLocaleString('sv-SE', { maximumFractionDigits: 2 });
  const hours = (s) => (s == null ? '–' : fmt(s / 3600) + ' h'),
    money = (n) => (n == null ? 'Preliminärt · underlag saknas' : fmt(n) + ' kr');
  const sum = (list, k) => list.reduce((v, r) => v + Number(typeof k === 'function' ? k(r) : (r[k] ?? 0)), 0);
  const full = (list, k) => (list.some((r) => r[k] == null) ? null : sum(list, k));
  const ratio = (n, d) => (!d || n == null ? null : n / d);
  const percent = (n, d) => (d ? fmt((100 * n) / d) + ' %' : 'Underlag saknas');
  const unique = (a) => [...new Set(a.filter(Boolean))];
  const duration = (s) =>
    [Math.floor(s / 3600), Math.floor(s / 60) % 60, Math.floor(s) % 60]
      .map((x) => String(x).padStart(2, '0'))
      .join(':');
  const hidden = (key, val) => (val == null ? '' : `<input type="hidden" name="${key}" value="${esc(val)}">`);
  const field = (key, label, value = '', type = 'text', optional = false) =>
    `<label>${label}<input name="${key}" type="${type}" value="${esc(value)}" ${optional ? '' : 'required'} ${type === 'number' ? 'step="any"' : type === 'datetime-local' ? 'step="0.001"' : ''}></label>`;
  const select = (key, label, options, value = '') =>
    `<label>${label}<select name="${key}">${options
      .map((o) => {
        const [v, l] = Array.isArray(o) ? o : [o, o];
        return `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`;
      })
      .join('')}</select></label>`;
  const yes = [
    [false, 'Nej'],
    [true, 'Ja'],
  ];
  const button = (op, label, id = '', secondary = false) =>
    `<button type="button" class="${secondary ? 'soft' : ''}" data-op="${op}" data-id="${esc(id)}">${esc(label)}</button>`;
  const form = (op, body, label = 'Spara') =>
    `<form data-action="${op}">${body}<button>${label}</button></form>`;
  const why = () => field('reason', 'Motivering');
  const local = (t) =>
    t ? date(t, true).replace(' ', 'T') + '.' + String(new Date(t).getMilliseconds()).padStart(3, '0') : '';
  const times = (r = {}) =>
    hidden('originalStart', r.started) +
    hidden('originalEnd', r.ended) +
    field('started', 'Start · svensk tid', local(r.started), 'datetime-local') +
    field('ended', 'Slut', local(r.ended), 'datetime-local');
  const panel = (title, body, open = false) =>
    `<details ${open ? 'open' : ''}><summary>${esc(title)}</summary>${body}</details>`;
  const grid = (pairs) =>
    `<div class="a8-grid">${pairs.map(([label, val]) => `<div><small>${esc(label)}</small><b>${esc(val)}</b></div>`).join('')}</div>`;
  const note = (s) => `<p class="a8-note">${esc(s)}</p>`;
  const table = (heads, rows) =>
    `<div class="a8-scroll"><table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((a) => `<tr>${a.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  const status = (r) => (r.locked ? 'Låst i löneperiod' : r.status);
  const audits = (list) =>
    list
      .map((x) =>
        panel(
          date(x.at_time, true) + ' · ' + x.reason + (x.actor ? ' · ' + x.actor : ''),
          `<pre>${esc(JSON.stringify({ Före: x.prior, Efter: x.current_value }, null, 2))}</pre>`,
        ),
      )
      .join('') || 'Ingen historik';
  const labels = {
    clock_in: 'Kom ihåg att stämpla in',
    clock_out: 'Kom ihåg att stämpla ut',
    clock_lead: 'Saknad utstämpling',
  };
  function mount(root, client, mode, job) {
    if (!root) return;
    root.classList.add('a8');
    let d = {},
      g = {},
      pay = {},
      offset = 0,
      busy = false,
      closed = false,
      tab = 'Översikt',
      filters = {},
      month = '',
      version = '',
      person = '',
      employee = '',
      nowDay = '',
      timer,
      refreshTimer,
      stopwatch,
      loaded = false;
    const rpc = async (op, p = {}) => {
      const { data, error } = await client.rpc('adm08', {
        op,
        p: mode === 'personal' || mode === 'watch' ? { ...p, portal: 'personal' } : p,
      });
      if (error) throw error;
      return data;
    };
    const now = () => Date.now() + offset;
    const names = () => d.people.map((e) => [e.person, e.name]);
    const name = (id) => d.people.find((x) => x.person === id)?.name || '–';
    const categories = () => d.categories.map((c) => [c.id, c.label]);
    const jobs = () =>
      d.jobs.map((j) => [
        j.id,
        [date(j.scheduled_start), j.customer_name, j.service].filter(Boolean).join(' · '),
      ]);
    const jobName = (id) => jobs().find((x) => x[0] === id)?.[1] || '–';
    const notices = () =>
      d.notices.map((n) => note(labels[n.kind] + ' · ' + n.name + ' · ' + date(n.time, true))).join('');
    const requests = (admin) =>
      d.requests
        .filter((q) => admin || q.person === d.me)
        .map((q) =>
          panel(
            (admin ? name(q.person) + ' · ' : '') +
              (q.decision || 'Rättelse begärd') +
              ' · ' +
              q.proposal.kind +
              ' · ' +
              q.reason,
            `<p>${esc(date(q.proposal.started, true))} – ${esc(date(q.proposal.ended, true))}</p>${esc(q.reply)}` +
              (admin && !q.decision
                ? form(
                    'decision',
                    hidden('id', q.id) +
                      select('decision', 'Beslut', [
                        ['accept', 'Godkänn'],
                        ['reject', 'Avslå'],
                      ]) +
                      why(),
                    'Registrera beslut',
                  )
                : ''),
          ),
        )
        .join('');
    function edit(r, admin) {
      const cmd = admin ? 'correct' : 'request',
        sid = hidden('shift', r.id),
        who = hidden('person', r.person);
      const change = (x, rest) =>
        form(
          cmd,
          sid +
            who +
            hidden('kind', rest ? 'rast' : 'pass') +
            hidden('rest', rest ? x.id : null) +
            times(x) +
            (rest
              ? admin
                ? select('paid', 'Betald', yes, x.paid ?? false)
                : ''
              : select('category', 'Kategori', categories(), r.category)) +
            why(),
          admin ? 'Spara rättelse' : 'Begär rättelse',
        );
      return (
        (r.details || [])
          .map((b) =>
            panel(
              `Rast ${date(b.started, true)} – ${date(b.ended, true) || 'pågår'} · ${b.paid ? 'betald' : 'obetald'}`,
              change(b, true) +
                (admin && b.ended
                  ? form('remove', hidden('rest', b.id) + why(), 'Ta bort felaktig rast')
                  : ''),
            ),
          )
          .join('') +
        panel('Rätta pass', change(r, false)) +
        panel('Lägg till rast', change({}, true))
      );
    }
    function manual(admin = false) {
      return panel(
        admin ? 'Registrera saknat pass' : d.owner ? 'Registrera tid manuellt' : 'Begär saknat pass',
        form(
          admin ? 'correct' : d.owner ? 'manual' : 'request',
          hidden('kind', 'pass') +
            (admin ? select('person', 'Person', names()) : '') +
            times() +
            select('category', 'Kategori', categories()) +
            why(),
          admin || d.owner ? 'Registrera' : 'Skicka begäran',
        ),
      );
    }
    function personal() {
      const rows = d.rows.filter((x) => x.person === d.me),
        active = rows.find((x) => !x.ended),
        rest = active?.details?.find((x) => !x.ended);
      const today = rows.filter((x) => x.day === nowDay),
        period = rows.filter((x) => x.day.startsWith(nowDay.slice(0, 7)));
      const ticking = active && (!rest || rest.paid);
      const base = sum(today, 'paid_seconds'),
        br = sum(today, 'rest_seconds');
      const live = (id, s) => {
        let el = root.querySelector('#' + id);
        if (el) el.textContent = duration(s);
      };
      stopwatch = () => {
        const delta = Math.max(0, (now() - Date.parse(d.now)) / 1000);
        live('paidTime', base + (ticking ? delta : 0));
        live('breakTime', br + (rest ? delta : 0));
      };
      return (
        `<h2>Min arbetstid</h2>${notices()}<div class="a8-live"><b>${rest ? 'På rast' : active ? 'Instämplad · ' + esc(active.label) : 'Ej instämplad'}</b><strong id="paidTime">${duration(base)}</strong><span>Betald tid idag · Rast <b id="breakTime">${duration(br)}</b></span></div><div class="a8-actions">${rest ? button('resume', 'Avsluta rast') : active ? button('break', d.settings.paid ? 'Starta betald rast' : 'Starta rast') + (d.settings.paid ? button('lunch', 'Lunch · obetald') : '') + button('out', 'Stämpla ut', '', true) : form('in', select('category', 'Arbetskategori', categories()), 'Stämpla in')}</div>` +
        grid([
          ['Idag', hours(base)],
          [
            'Denna vecka',
            hours(
              sum(
                rows.filter((x) => x.day >= week(nowDay)),
                'paid_seconds',
              ),
            ),
          ],
          ['Denna månad', hours(sum(period, 'paid_seconds'))],
          ...(d.owner
            ? []
            : [
                ['Beräknad bruttolön idag', money(full(today, 'gross'))],
                ['Beräknad bruttolön i månaden', money(full(period, 'gross'))],
              ]),
        ]) +
        (active?.issue ? note(active.issue) : '') +
        manual() +
        panel(
          'Mina pass och rättelser',
          requests(false) +
            rows
              .map((r) =>
                panel(
                  `${date(r.started, true)} · ${hours(r.paid_seconds)} · ${status(r)}`,
                  esc(r.issue) + edit(r, false),
                ),
              )
              .join(''),
        ) +
        (g.list?.length ? panel('Mål', goals(false)) : '')
      );
    }
    function watch() {
      if (!d) return '';
      let run = d.state === 'running',
        paused = d.state === 'paused';
      stopwatch = () => {
        const s = d.clock + (run ? Math.max(0, now() - Date.parse(d.now)) / 1000 : 0);
        root.querySelector('strong').textContent = duration(s);
        root.querySelector('output').textContent = d.plan ? hours(Math.max(0, d.plan * 60 - s)) : '–';
      };
      return (
        `<h3>Putsning</h3><div class="a8-live"><strong></strong><span>Planerat ${d.plan ?? '–'} min · Kvar <output></output></span><span>Produktiv andel ${percent(d.clean, d.paid)} · preliminär</span></div><div class="a8-actions">${d.state === 'done' ? 'Avslutad' : !d.state ? button('start', 'Starta putsning') : (paused ? button('continue', 'Återuppta putsning') : button('pause', 'Pausa putsning')) + button('stop', 'Avsluta putsning', '', true)}</div>` +
        (d.people || [])
          .map(
            (x) =>
              `<p>${esc(x.name)} ${!d.state || d.crew.includes(x.id) ? ' · Deltar' : ''} ${run ? (d.crew.includes(x.id) ? button('leave', 'Lämna', x.id, true) : button('join', 'Anslut', x.id, true)) : ''}</p>`,
          )
          .join('')
      );
    }

    function registry() {
      const e = d.people.find((x) => x.person === employee) || d.people[0] || {};
      return (
        `<h2>Personal och lönevärden</h2>` +
        select('employee', 'Välj person', names(), e.person) +
        form(
          'employee',
          hidden('person', e.person) +
            field('number', 'Anställningsnummer', e.number, 'text', true) +
            field('fortnox', 'Fortnoxnummer', e.fortnox, 'text', true) +
            field('hired', 'Anställd från', e.hired, 'date', true) +
            field('team', 'Arbetslag', e.team, 'text', true) +
            select('owner', 'Delägare', yes, e.owner),
          'Spara personaluppgifter',
        ) +
        `<h3>${e.owner ? 'Kalkylkostnad' : 'Lön och påslag'}</h3>` +
        form(
          'rate',
          hidden('person', e.person) +
            field('valid', 'Gäller från', nowDay, 'date') +
            (e.owner ? select('category', 'Kategori', categories()) : hidden('category', 0)) +
            field('wage', 'Kr/timme', e.owner ? 220 : 150, 'number') +
            (e.owner
              ? ''
              : field('holiday', 'Semester %', '', 'number') +
                field('fee', 'Arbetsgivaravgift %', '', 'number') +
                field('extra', 'Övrigt kr/timme', '', 'number')),
          'Spara giltighetsdatum',
        ) +
        table(
          ['Från', 'Kategori', 'Kr/h', 'Semester %', 'Avgift %', 'Övrigt/h'],
          d.rates
            .filter((r) => r.person === e.person)
            .map((r) => [
              r.valid,
              d.categories.find((c) => c.id === r.category)?.label || 'Lön',
              r.wage,
              r.holiday,
              r.fee,
              r.extra,
            ]),
        ) +
        panel(
          'Trösklar och raster',
          form(
            'settings',
            field('early', 'Före start · min', d.settings.early, 'number') +
              field('late', 'Efter slut · min', d.settings.late, 'number') +
              select('paid', 'Betald standardrast', yes, d.settings.paid) +
              select(
                'lead_id',
                'Eskalera efter 60 min till',
                [
                  ['', 'Admin'],
                  ...d.people
                    .filter((e) => e.active && e.role === 'supervisor')
                    .map((e) => [e.person, e.name]),
                ],
                d.settings.lead_id,
              ),
          ),
        ) +
        panel(
          'Arbetskategorier',
          d.categories
            .map((c) =>
              form(
                'category',
                hidden('category', c.id) + field('label', c.operational ? 'Operativ' : 'Separat', c.label),
              ),
            )
            .join('') +
            form('category', field('label', 'Ny kategori') + select('operational', 'Operativ', yes), 'Skapa'),
        ) +
        panel(
          'Ändringshistorik',
          audits(d.audit.filter((a) => ['rate', 'employee', 'settings', 'category'].includes(a.entity))),
        )
      );
    }
    function filterBar() {
      const f = filters,
        all = (options) => [['', 'Alla'], ...options];
      return (
        `<div class="a8-actions">${['Dag', 'Vecka', 'Månad', 'Alla datum'].map((x) => button('range', x, x, true)).join('')}</div>` +
        panel(
          'Filter · ' + (f.from || 'Alla datum') + ' – ' + (f.to || ''),
          form(
            'filter',
            field('from', 'Från', f.from, 'date', true) +
              field('to', 'Till', f.to, 'date', true) +
              select('person', 'Person', all(names()), f.person) +
              select('team', 'Arbetslag', all(unique(d.people.map((x) => x.team))), f.team) +
              select('category', 'Kategori', all(categories()), f.category) +
              select('service', 'Tjänst', all(unique(d.jobs.map((j) => j.service))), f.service) +
              select('job', 'Kundjobb', all(jobs()), f.job) +
              select('status', 'Status', all(unique(d.rows.map(status))), f.status),
            'Visa',
          ),
        )
      );
    }
    const inRange = (day) => (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
    const matchesJob = (j) =>
      j && (!filters.job || j.id === filters.job) && (!filters.service || j.service === filters.service);
    const alloc = (r) => d.allocation.filter((x) => x.id === r.id && x.day === r.day);
    // When filtering a job, only its share of pay and overhead counts, even on multi-job days.
    function scope(r) {
      if (!filters.job && !filters.service) return r;
      const parts = alloc(r).filter((a) => matchesJob(d.jobs.find((j) => j.id === a.job)));
      const paid_seconds = sum(parts, (a) => a.clean + a.overhead);
      const slice = {
        ...r,
        paid_seconds,
        clean: sum(parts, 'clean'),
        jobs: Object.fromEntries(parts.filter((a) => a.clean > 0).map((a) => [a.job, a.clean])),
      };
      for (const k of ['gross', 'cost', 'owner_cost'])
        if (r[k] != null) slice[k] = r.paid_seconds ? (r[k] * paid_seconds) / r.paid_seconds : 0;
      return slice;
    }
    function selected(r) {
      const f = filters;
      return (
        inRange(r.day) &&
        (!f.person || r.person === f.person) &&
        (!f.category || r.category == f.category) &&
        (!f.team || r.team === f.team) &&
        (!f.status || status(r) === f.status) &&
        (!(f.job || f.service) || alloc(r).some((x) => matchesJob(d.jobs.find((j) => j.id === x.job))))
      );
    }
    function line(r) {
      let a = alloc(r);
      return panel(
        `${r.day} · ${name(r.person)} · ${hours(r.paid_seconds)} · ${r.issue || status(r)}`,
        grid([
          ['Planerat', date(r.planned, true) + ' – ' + date(r.finish, true)],
          ['Faktiskt', date(r.started, true) + ' – ' + (date(r.ended, true) || 'pågår')],
          ['Kategori', r.label],
          ['Rast', hours(r.rest_seconds)],
          ['Puts', hours(r.clean)],
          ['Övrigt', hours(r.paid_seconds - r.clean)],
          [r.owner ? 'Kalkyl' : 'Brutto', money(r.owner_cost ?? r.gross)],
          ['Status', status(r)],
        ]) +
          d.roster
            .filter((x) => x.shift_id === r.id)
            .map((x) => note('Tilldelat · ' + jobName(x.job) + ' · v' + x.version))
            .join('') +
          (a.length
            ? table(
                ['Jobb', 'Uppmätt', 'Fördelat'],
                a.map((x) => [jobName(x.job), hours(x.clean), hours(x.overhead)]),
              )
            : note(r.operational ? 'Ofördelad arbetstid' : 'Separat arbetstid')) +
          (!r.locked
            ? edit(r, true) +
              (r.ended && !r.approved ? form('approve', hidden('shift', r.id) + why(), 'Godkänn pass') : '')
            : '') +
          panel(
            'Ändringshistorik',
            audits(
              d.audit.filter((x) =>
                [x.current_value, x.prior].some(
                  (v) => v && [v.id, v.shift_id, v.proposal?.shift].includes(r.id),
                ),
              ),
            ),
          ),
      );
    }
    function spanForm(x = {}) {
      return (
        form(
          'span',
          (x.id
            ? hidden('id', x.id) + hidden('job', x.job)
            : select('job', 'Kundjobb', jobs(), filters.job)) +
            select('member', 'Intervall', [['', 'Jobbklocka'], ...names()], x.person) +
            times(x) +
            why(),
          'Spara putsintervall',
        ) + (x.id ? form('remove', hidden('id', x.id) + why(), 'Ta bort felaktigt intervall') : '')
      );
    }
    function deviations() {
      return (
        requests(true) +
        d.errors
          .map((e) =>
            note(e.issue + ' · ' + jobName(e.job) + ' · ' + name(e.person) + ' · ' + date(e.started, true)),
          )
          .join('') +
        d.rows
          .filter((r) => r.issue && !r.locked)
          .map(line)
          .join('') +
        panel('Registrera putsning eller deltagare', spanForm()) +
        d.spans
          .filter((x) => inRange(date(x.started)) && matchesJob(d.jobs.find((j) => j.id === x.job)))
          .map((x) =>
            panel(
              jobName(x.job) +
                ' · ' +
                (x.person ? name(x.person) : 'Jobbklocka') +
                ' · ' +
                date(x.started, true) +
                ' – ' +
                (date(x.ended, true) || 'pågår'),
              x.ended ? spanForm(x) : button('stop', 'Avsluta putsning', x.job),
            ),
          )
          .join('') +
        panel('Historik för putsning', audits(d.audit.filter((x) => x.entity === 'span')))
      );
    }
    function stats(rows) {
      const employees = rows.filter((r) => !r.owner),
        owners = rows.filter((r) => r.owner);
      const op = sum(
        rows.filter((r) => r.operational),
        'paid_seconds',
      );
      return grid([
        ['Betald tid', hours(sum(rows, 'paid_seconds'))],
        ['Personalkostnad', money(full(employees, 'cost'))],
        ['Bruttolön', money(full(employees, 'gross'))],
        ['Delägartid', hours(sum(owners, 'paid_seconds'))],
        ['Kalkylkostnad', money(full(owners, 'owner_cost'))],
        ['Puts · persontid', hours(sum(rows, 'clean'))],
        ['Övrig tid', hours(sum(rows, (r) => r.paid_seconds - r.clean))],
        [
          'Varav ofördelad operativ tid',
          hours(
            sum(
              rows.filter((r) => r.operational && !alloc(r).length),
              'paid_seconds',
            ),
          ),
        ],
        [
          'Varav separat tid',
          hours(
            sum(
              rows.filter((r) => !r.operational),
              'paid_seconds',
            ),
          ),
        ],
        ['Produktiv putstid', percent(sum(rows, 'clean'), op)],
        ['Avvikelser', unique(rows.filter((r) => r.issue).map((r) => r.id)).length],
        ['Deltagit i jobb', unique(rows.flatMap((r) => Object.keys(r.jobs || {}))).length],
      ]);
    }
    function economics(rows) {
      const ids = unique(rows.flatMap((r) => alloc(r).map((x) => x.job)));
      const js = d.jobs
        .filter((j) => ids.includes(j.id) && matchesJob(j))
        .map((j) => {
          const list = d.allocation.filter((a) => a.job === j.id);
          const clean = sum(list, 'clean'),
            over = sum(list, 'overhead'),
            total = clean + over;
          const portion = (k, owner) => {
            let items = list.filter((a) => a.owner === owner);
            return full(items, k) == null
              ? null
              : sum(items, (a) => (a.paid_seconds ? (a[k] * (a.clean + a.overhead)) / a.paid_seconds : 0));
          };
          const cost = portion('cost', false),
            owner = portion('owner_cost', true),
            before = cost == null || j.revenue == null ? null : j.revenue - j.direct - cost;
          return {
            ...j,
            clean,
            over,
            total,
            before,
            after: before == null || owner == null ? null : before - owner,
            flag: j.eko08,
            pre: j.preliminary,
          };
        });
      return (
        '<h3>Arbetslag · hela jobb</h3>' +
        unique(js.map((j) => j.service))
          .map((s) => {
            const group = js.filter((j) => j.service === s),
              n = group.length,
              complete = group.filter((j) => !j.pre);
            return panel(
              s + ' · ' + n + ' jobb' + (n < 15 ? ' · begränsat underlag' : ''),
              grid([
                ['Fullständiga jobb', complete.length],
                ['Snitt per jobb', hours(ratio(sum(complete, 'total'), complete.length))],
                [
                  'Intäkt exkl. moms / persontimme',
                  money(ratio(full(complete, 'revenue'), sum(complete, 'total') / 3600)),
                ],
                [
                  'Fönster / putspersontimme',
                  fmt(ratio(full(complete, 'windows'), sum(complete, 'clean') / 3600)),
                ],
              ]) +
                group
                  .map((j) =>
                    panel(
                      jobName(j.id) + (j.flag ? ' · EKO-08' : '') + (j.pre ? ' · preliminärt' : ''),
                      grid([
                        [
                          'Plan på plats',
                          hours(j.estimated_minutes == null ? null : j.estimated_minutes * 60),
                        ],
                        ['Puts · klocktid', hours(j.clock_seconds)],
                        ['Uppmätt persontid', hours(j.clean)],
                        ['Automatiskt fördelat', hours(j.over)],
                        ['Total persontid', hours(j.total)],
                        ['Plan total persontid', hours(j.planned_total)],
                        ['Före delägarkostnad', money(j.before)],
                        ['Efter delägarkostnad', money(j.after)],
                      ]),
                    ),
                  )
                  .join(''),
              true,
            );
          })
          .join('')
      );
    }
    function overview() {
      const current = d.rows.filter((r) => !r.ended && r.day === nowDay),
        period = d.rows.filter((r) => r.day.startsWith(nowDay.slice(0, 7)));
      return (
        notices() +
        grid([
          [
            'Idag',
            hours(
              sum(
                period.filter((r) => r.day === nowDay),
                'paid_seconds',
              ),
            ),
          ],
          [
            'Vecka',
            hours(
              sum(
                d.rows.filter((r) => r.day >= week(nowDay)),
                'paid_seconds',
              ),
            ),
          ],
          ['Månad', hours(sum(period, 'paid_seconds'))],
          [
            'Personalkostnad · månad',
            money(
              full(
                period.filter((x) => !x.owner),
                'cost',
              ),
            ),
          ],
          ['Väntande rättelser', d.requests.filter((x) => !x.decision).length],
          ['Avvikelser', d.errors.length + unique(d.rows.filter((r) => r.issue).map((x) => x.id)).length],
        ]) +
        '<h3>Just nu</h3>' +
        table(
          ['Person', 'Status', 'Start', 'Kundjobb'],
          current.map((r) => [
            name(r.person),
            r.details?.some((x) => !x.ended) ? 'Rast' : r.label,
            date(r.started, true),
            d.spans
              .filter((x) => x.person === r.person && !x.ended)
              .map((x) => jobName(x.job))
              .join(', '),
          ]),
        ) +
        d.jobs
          .filter((j) => ['running', 'paused'].includes(j.state))
          .map((j) =>
            panel(
              jobName(j.id) + ' · ' + (j.state === 'paused' ? 'Pausad' : 'Pågår'),
              esc(j.crew.map(name).join(', ')) + button('stop', 'Avsluta putsning', j.id),
            ),
          )
          .join('') +
        (d.people.some((x) => x.person === d.me)
          ? panel('Min arbetstid', personal())
          : panel(
              'Registrera mig som delägare',
              form('profile', field('name', 'Visningsnamn'), 'Skapa egen personalprofil'),
            ))
      );
    }
    function admin() {
      const tabs = [
        'Översikt',
        'Tidrapporter',
        'Kalender',
        'Avvikelser',
        'Statistik',
        'Löneunderlag',
        'Inställningar',
      ];
      const rows = d.rows.filter(selected).map((r) => (tab === 'Statistik' ? scope(r) : r));
      return (
        `<div class="a8-actions">${tabs.map((x) => button('tab', x, x, x !== tab)).join('')}</div>` +
        (tab === 'Översikt'
          ? overview()
          : tab === 'Inställningar'
            ? registry()
            : tab === 'Löneunderlag'
              ? payroll()
              : filterBar() +
                (tab === 'Avvikelser'
                  ? deviations()
                  : tab === 'Kalender'
                    ? `<div class="a8-calendar">${unique(rows.map((r) => r.day))
                        .sort()
                        .map((day) =>
                          panel(
                            day +
                              ' · ' +
                              hours(
                                sum(
                                  rows.filter((x) => x.day === day),
                                  'paid_seconds',
                                ),
                              ),
                            rows
                              .filter((x) => x.day === day)
                              .map(line)
                              .join(''),
                          ),
                        )
                        .join('')}</div>`
                    : tab === 'Statistik'
                      ? rows.length
                        ? stats(rows) +
                          unique(rows.map((x) => x.person))
                            .map((id) => {
                              const list = rows.filter((r) => r.person === id);
                              return panel(
                                name(id),
                                stats(list) +
                                  table(
                                    ['Kategori', 'Betald tid'],
                                    unique(list.map((x) => x.label)).map((l) => [
                                      l,
                                      hours(
                                        sum(
                                          list.filter((r) => r.label === l),
                                          'paid_seconds',
                                        ),
                                      ),
                                    ]),
                                  ),
                              );
                            })
                            .join('') +
                          economics(rows)
                        : note('Underlag saknas')
                      : manual(true) + rows.map(line).join('')))
      );
    }

    function payroll() {
      const rows = pay.rows || [],
        versions = d.periods.filter((x) => x.month === month + '-01');
      const data = window.BergaExport.sheets(pay, person);
      return (
        field('month', 'Lönemånad', month, 'month') +
        select(
          'version',
          'Version',
          [
            ['', 'Aktuell'],
            ...versions.map((x) => [
              x.version,
              'Godkänd v' + x.version + (x.reopened ? ' · ersatt/öppnad' : ''),
            ]),
          ],
          version,
        ) +
        select(
          'exportPerson',
          'Exportera',
          [
            ['', 'Samtliga'],
            ...unique(rows.map((x) => x.person)).map((id) => [
              id,
              rows.find((r) => r.person === id).display_name,
            ]),
          ],
          person,
        ) +
        note(
          pay.version
            ? 'Låst v' + pay.version + ' · ' + date(pay.approved, true)
            : month >= nowDay.slice(0, 7)
              ? 'Preliminärt · månaden är inte avslutad.'
              : pay.blocked
                ? 'Preliminärt · kontrollera avvikelser, öppna pass, anställningsdatum, nummer och lönevärden.'
                : 'Preliminärt · klart för granskning',
        ) +
        table(
          data[0][1][0].slice(0, -2),
          data[0][1].slice(1).map((row) => row.slice(0, -2)),
        ) +
        rows
          .filter((r) => !person || r.person === person)
          .map((r) =>
            panel(
              r.day + ' · ' + r.display_name + ' · ' + (r.issue || r.status),
              grid([
                ['Brutto', money(r.gross)],
                ['Semester', money(r.vacation)],
                ['Avgift', money(r.employer_fee)],
                ['Övrigt', money(r.other_cost)],
                ['Totalt', money(r.cost)],
              ]),
            ),
          )
          .join('') +
        (rows.length ? button('pdf', 'PDF') + button('xlsx', 'Excel') : '') +
        (version
          ? ''
          : pay.version
            ? panel(
                'Öppna för rättelse',
                form(
                  'reopen',
                  hidden('month', pay.month) + hidden('expected', pay.version) + why(),
                  'Öppna ny version',
                ),
              )
            : pay.blocked || month >= nowDay.slice(0, 7)
              ? ''
              : panel(
                  'Godkännande',
                  form(
                    'lock',
                    hidden('month', pay.month) + hidden('revision', pay.revision),
                    'Godkänn och lås hela månaden',
                  ),
                ))
      );
    }
    function goalForm(x = {}) {
      return form(
        'goal',
        hidden('id', x.id) +
          field('name', 'Namn', x.name) +
          field('description', 'Beskrivning', x.description, 'text', true) +
          select(
            'category',
            'Område',
            [
              'Produktivitet',
              'Kvalitet',
              'Ekonomi',
              'Försäljning',
              'Marknadsföring',
              'Personal',
              'Kundnöjdhet',
              'Företagsutveckling',
            ],
            x.category,
          ) +
          select('responsible', 'Ansvarig', [['', 'Ej utsedd'], ...names()], x.responsible) +
          select(
            'metric',
            'Nyckeltal och källa',
            g.metrics.map((m) => [m.code, m.label + (m.code === 'manual' ? '' : ' · automatisk')]),
            x.metric || 'manual',
          ) +
          select(
            'op',
            'Krav',
            [
              ['>=', 'Minst'],
              ['<=', 'Högst'],
            ],
            x.op,
          ) +
          field('target', 'Målvärde', x.target, 'number') +
          field('unit', 'Enhet', x.unit || '%') +
          field('starts', 'Start', x.starts || nowDay, 'date') +
          field('ends', 'Slut', x.ends || plus(nowDay, 90), 'date') +
          select('person', 'Individ', [['', 'Hela företaget eller lag'], ...names()], x.person) +
          select('team', 'Arbetslag', ['', ...unique(d.people.map((e) => e.team))], x.team) +
          select('service', 'Tjänst', ['', ...unique(d.jobs.map((j) => j.service))], x.service) +
          select('visible', 'Visa för berörd personal', yes, x.visible) +
          select('state', 'Status', ['Utkast', 'Aktivt', 'Pausat', 'Avslutat'], x.state),
        'Spara mål',
      );
    }
    function goals(isAdmin) {
      const list = (g.list || []).map((x) => {
          const value = x.series?.at(-1)?.value,
            hit = value != null && (x.op === '>=' ? value >= x.target : value <= x.target),
            days = Math.ceil((Date.parse(x.ends) - Date.parse(nowDay)) / 86400000);
          const pct =
            value == null
              ? null
              : hit
                ? 100
                : x.op === '>='
                  ? ratio(value * 100, x.target)
                  : ratio(x.target * 100, value);
          return { ...x, value, hit, days, pct };
        }),
        active = list.filter((x) => x.state === 'Aktivt');
      return (
        (isAdmin
          ? grid([
              ['Aktiva', active.length],
              ['Uppnådda', list.filter((x) => x.hit && ['Aktivt', 'Avslutat'].includes(x.state)).length],
              ['Risk · under målnivå', active.filter((x) => !x.hit && x.value != null).length],
            ]) + panel('Skapa mål', goalForm())
          : '') +
        list
          .map(
            (x) =>
              `<article><small>${esc(x.state)} · ${x.days < 0 ? 'Period slut' : x.days + ' dagar kvar'} ${isAdmin ? ' · ' + esc(name(x.responsible)) : ''}</small><h3>${esc(x.name)}</h3><b>${x.value == null ? 'Underlag saknas' : fmt(x.value) + ' ' + esc(x.unit)} · ${x.op === '>=' ? 'Minst' : 'Högst'} ${fmt(x.target)} ${esc(x.unit)}</b>${x.pct == null ? '' : `<progress max="100" value="${Math.max(x.pct, 0)}"></progress>${fmt(x.pct)} % · ${x.hit ? 'Uppnått' : 'Under målnivå'}`}${panel(
                'Utveckling och underlag',
                esc(x.formula) +
                  (['windows', 'revenue', 'within'].includes(x.metric) && x.series?.at(-1)?.n < 15
                    ? note('Begränsat underlag · färre än 15 jobb')
                    : '') +
                  table(
                    ['Datum', 'Utfall', 'Observationer'],
                    (x.series || []).map((y) => [y.day, fmt(y.value), y.n ?? 'Manuell']),
                  ) +
                  (isAdmin
                    ? esc(x.description) +
                      (x.metric === 'manual'
                        ? ''
                        : table(
                            ['Datum', 'Person', 'Jobb'],
                            d.rows
                              .filter((r) =>
                                !r.ended
                                  ? false
                                  : r.day >= x.starts &&
                                    r.day <= x.ends &&
                                    (!x.person || x.person === r.person) &&
                                    (!x.team || x.team === r.team) &&
                                    (!x.service ||
                                      alloc(r).some(
                                        (a) => d.jobs.find((j) => j.id === a.job)?.service === x.service,
                                      )),
                              )
                              .map((r) => [
                                r.day,
                                name(r.person),
                                alloc(r)
                                  .map((a) => jobName(a.job))
                                  .join(', '),
                              ]),
                          ))
                    : ''),
              )}${
                isAdmin
                  ? panel(
                      'Följ upp',
                      form(
                        'observe',
                        hidden('goal', x.id) +
                          field('day', 'Datum', nowDay, 'date') +
                          (x.metric === 'manual' ? field('value', 'Utfall', '', 'number', true) : '') +
                          field('note', 'Kommentar') +
                          field('followup', 'Åtgärd', '', 'text', true),
                      ) +
                        table(
                          ['Datum', 'Utfall', 'Kommentar', 'Åtgärd'],
                          (x.observations || []).map((o) => [o.day, o.value, o.note, o.followup]),
                        ),
                    ) +
                    panel('Redigera mål', goalForm(x)) +
                    panel('Ändringshistorik', audits(x.history || []))
                  : ''
              }</article>`,
          )
          .join('')
      );
    }
    function range(v) {
      filters.from =
        v === 'Dag' ? nowDay : v === 'Vecka' ? week(nowDay) : v === 'Månad' ? nowDay.slice(0, 7) + '-01' : '';
      filters.to = filters.from ? nowDay : '';
    }
    function render() {
      if (closed) return;
      stopwatch = null;
      const content =
        mode === 'watch'
          ? watch()
          : mode === 'personal'
            ? personal()
            : mode === 'goals'
              ? goals(true)
              : admin();
      root.innerHTML = content
        ? `<div role="alert"></div>${content}${button('reload', 'Uppdatera', '', true)}`
        : '';
      stopwatch?.();
    }
    async function load() {
      if (mode === 'watch') d = await rpc('watch', { job });
      else {
        d = await rpc('read');
        for (const k of [
          'roster',
          'people',
          'rows',
          'requests',
          'rates',
          'audit',
          'errors',
          'spans',
          'periods',
          'allocation',
          'jobs',
          'notices',
        ])
          d[k] ??= [];
        nowDay = date(d.now);
        if (!month) {
          month = nowDay.slice(0, 7);
          range('Månad');
        }
        if (mode === 'personal' || mode === 'goals') g = await rpc('goals');
        if (tab === 'Löneunderlag')
          pay = await rpc('payroll', { month: month + '-01', version: version || null });
      }
      offset = d ? Date.parse(d.now) - Date.now() : 0;
      loaded = true;
      render();
    }
    async function run(fn) {
      if (closed || busy) return;
      busy = true;
      root.setAttribute('aria-busy', 'true');
      try {
        await fn();
      } catch (err) {
        if (!closed) {
          if (!root.querySelector('[role=alert]'))
            root.innerHTML = '<div role="alert"></div>' + button('reload', 'Försök igen');
          const el = root.querySelector('[role=alert]');
          el.textContent =
            'Kunde inte bekräfta uppgifterna. Uppdatera innan du försöker igen. ' +
            (err.message || 'Kontrollera anslutningen.');
          el.scrollIntoView({ block: 'nearest' });
        }
      } finally {
        busy = false;
        root.removeAttribute('aria-busy');
      }
    }
    async function action(op, p) {
      if (op === 'reload') return load();
      if (op === 'tab') {
        tab = p.id;
        return load();
      }
      if (op === 'filter') {
        filters = p;
        return render();
      }
      if (op === 'range') {
        range(p.id);
        return render();
      }
      if (['pdf', 'xlsx'].includes(op)) return window.BergaExport.download(pay, person, op);
      for (const [key, old] of [
        ['started', 'originalStart'],
        ['ended', 'originalEnd'],
      ]) {
        if (p[old] && Date.parse(p[key] + 'Z') === Date.parse(local(p[old]) + 'Z')) p[key] = p[old];
        delete p[old];
      }
      if (op === 'decision') op = p.decision;
      if (op === 'lunch') {
        op = 'break';
        p.lunch = true;
      }
      if (['break', 'resume', 'out'].includes(op))
        p.expected = d.rows.find((r) => r.person === d.me && !r.ended)?.id;
      if (mode === 'watch') p = { job, member: p.id || null };
      if (op === 'stop' && mode === 'admin') p.job = p.id;
      if (op === 'goal') {
        for (const k of ['person', 'responsible']) p[k] ||= null;
        const unit = g.metrics.find((m) => m.code === p.metric)?.unit;
        if (unit) p.unit = unit;
      }
      await rpc(op, { ...p, key: crypto.randomUUID() });
      await load();
    }
    root.onclick = (e) => {
      const b = e.target.closest('button[data-op]');
      if (b) run(() => action(b.dataset.op, { id: b.dataset.id }));
    };
    root.onsubmit = (e) => {
      e.preventDefault();
      e.stopPropagation();
      run(() => action(e.target.dataset.action, Object.fromEntries(new FormData(e.target))));
    };
    root.onchange = (e) => {
      const { name: key, value } = e.target;
      if (key === 'employee') {
        employee = value;
        render();
      }
      if (key === 'exportPerson') {
        person = value;
        render();
      }
      if (key === 'month' && value) {
        month = value;
        version = person = '';
        run(load);
      }
      if (key === 'version') {
        version = value;
        person = '';
        run(load);
      }
      if (key === 'metric') {
        const m = g.metrics.find((x) => x.code === value);
        if (m.unit) e.target.form.elements.unit.value = m.unit;
      }
    };
    const auto = () => {
      if (
        !closed &&
        root.isConnected &&
        !document.hidden &&
        !root.querySelector('details[open],:focus,select[name=category] option:checked:not(:first-child)') &&
        (mode === 'personal' || mode === 'watch' || (mode === 'admin' && tab === 'Översikt'))
      )
        run(load);
    };
    timer = setInterval(() => {
      if (loaded && !closed) {
        stopwatch?.();
        if (nowDay && date(now()) !== nowDay) auto();
      }
    }, 1000);
    refreshTimer = setInterval(auto, 30000);
    window.addEventListener('online', auto);
    document.addEventListener('visibilitychange', auto);
    run(load);
    return () => {
      closed = true;
      clearInterval(timer);
      clearInterval(refreshTimer);
      window.removeEventListener('online', auto);
      document.removeEventListener('visibilitychange', auto);
      root.replaceChildren();
      root.onclick = root.onsubmit = root.onchange = null;
    };
  }
  window.BergaTime = { mount };
})();
