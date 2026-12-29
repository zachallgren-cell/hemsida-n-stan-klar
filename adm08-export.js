(() => {
  const round = (n) => (n == null ? 'Saknas' : Math.round(n * 100) / 100);
  const dt = (t) => (t ? new Date(t).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' }) : 'Pågår');
  const hours = (s) => round(s / 3600);
  function sheets(p, id) {
    const rows = (p.rows || []).filter((r) => !r.owner && (!id || r.person === id));
    const summary = [...new Set(rows.map((r) => r.person))].map((person) => {
      const a = rows.filter((r) => r.person === person),
        x = a[0];
      const sum = (k) => (a.some((r) => r[k] == null) ? null : a.reduce((s, r) => s + r[k], 0));
      return [
        x.display_name,
        x.number,
        x.fortnox,
        new Set(a.map((r) => r.day)).size,
        hours(sum('paid_seconds')),
        hours(sum('rest_seconds')),
        [...new Set(a.map((r) => round(r.wage)))].join(' / '),
        ...['gross', 'vacation', 'employer_fee', 'other_cost', 'cost'].map((k) => round(sum(k))),
        a.filter((r) => r.issue).length,
        p.version ? 'Låst v' + p.version : 'Preliminärt',
        p.month,
        x.person,
      ];
    });
    const shifts = [...new Map(rows.map((r) => [r.id, r])).values()];
    return [
      [
        'Sammanställning',
        [
          [
            'Namn',
            'Nr',
            'Fortnox',
            'Dagar',
            'Timmar',
            'Rast h',
            'Kr/h',
            'Brutto',
            'Semester',
            'Avgift',
            'Övrigt',
            'Kostnad',
            'Fel',
            'Status',
            'Period',
            'Personal-ID',
          ],
          ...summary,
        ],
      ],
      [
        'Pass',
        [
          [
            'Namn',
            'Dag',
            'In',
            'Ut',
            'Kategori',
            'Betald h',
            'Puts h',
            'Kr/h',
            'Brutto',
            'Semester',
            'Avgift',
            'Övrigt',
            'Kostnad',
            'Status',
            'Avvikelse',
            'Pass-ID',
            'Personal-ID',
          ],
          ...rows.map((r) => [
            r.display_name,
            r.day,
            dt(r.started),
            dt(r.ended),
            r.label,
            hours(r.paid_seconds),
            hours(r.clean),
            ...[r.wage, r.gross, r.vacation, r.employer_fee, r.other_cost, r.cost].map(round),
            r.status,
            r.issue,
            r.id,
            r.person,
          ]),
        ],
      ],
      [
        'Raster',
        [
          ['Namn', 'Från', 'Till', 'Betald', 'Pass-ID'],
          ...shifts.flatMap((r) =>
            (r.details || []).map((b) => [
              r.display_name,
              dt(b.started),
              dt(b.ended),
              b.paid ? 'Ja' : 'Nej',
              r.id,
            ]),
          ),
        ],
      ],
      [
        'Rättelser',
        [
          ['Tid', 'Händelse', 'Motivering', 'Utförd av', 'Före', 'Efter'],
          ...(p.corrections || [])
            .filter(
              (a) =>
                !id ||
                shifts.some((r) =>
                  [a.current_value, a.prior].some((v) => v && (v.person === id || v.shift_id === r.id)),
                ),
            )
            .map((a) => [
              dt(a.at_time),
              {
                correct: 'Rättad',
                accept: 'Godkänd',
                reject: 'Avslagen',
                request: 'Begärd',
                approve: 'Granskad',
                remove: 'Borttagen',
              }[a.action],
              a.reason,
              a.actor,
              JSON.stringify(a.prior),
              JSON.stringify(a.current_value),
            ]),
        ],
      ],
    ];
  }
  const xml = (s) =>
    String(s ?? '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  function xlsx(data) {
    const files = {},
      add = (name, s) => (files[name] = fflate.strToU8('<?xml version="1.0" encoding="UTF-8"?>' + s));
    const ns = 'http://schemas.openxmlformats.org/',
      sheet = ns + 'spreadsheetml/2006/main',
      rel = ns + 'officeDocument/2006/relationships',
      mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    const map = (fn) => data.map(([name], i) => fn(i + 1, name)).join('');
    add(
      '[Content_Types].xml',
      `<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/>${map((i) => `<Override PartName="/xl/worksheets/s${i}.xml" ContentType="${mime}worksheet+xml"/>`)}</Types>`,
    );
    const links = (s) => `<Relationships xmlns="${ns}package/2006/relationships">${s}</Relationships>`;
    add(
      '_rels/.rels',
      links(`<Relationship Id="r1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/>`),
    );
    add(
      'xl/workbook.xml',
      `<workbook xmlns="${sheet}" xmlns:r="${rel}"><sheets>${map((i, n) => `<sheet name="${n}" sheetId="${i}" r:id="r${i}"/>`)}</sheets></workbook>`,
    );
    add(
      'xl/_rels/workbook.xml.rels',
      links(map((i) => `<Relationship Id="r${i}" Type="${rel}/worksheet" Target="worksheets/s${i}.xml"/>`)),
    );
    data.forEach(([, rows], i) =>
      add(
        `xl/worksheets/s${i + 1}.xml`,
        `<worksheet xmlns="${sheet}"><cols><col min="1" max="16" width="22" customWidth="1"/></cols><sheetData>${rows.map((a) => '<row>' + a.map((v) => (typeof v === 'number' ? `<c><v>${v}</v></c>` : `<c t="inlineStr"><is><t>${xml(v)}</t></is></c>`)).join('') + '</row>').join('')}</sheetData></worksheet>`,
      ),
    );
    return fflate.zipSync(files);
  }
  function pdf(data) {
    const doc = new jspdf.jsPDF();
    data[0][1].slice(1).forEach((a, i) => {
      const header = () => {
        doc.setFillColor(12, 53, 75).rect(0, 0, 210, 35, 'F');
        doc.setFont('helvetica', 'bold').setTextColor(255).setFontSize(18).text('Berga Fönsterputs', 16, 16);
        doc.setFontSize(10).text('LÖNEUNDERLAG   /   ' + a[14].slice(0, 7) + '   /   ' + a[13], 16, 26);
        doc.setTextColor(12, 53, 75).setFontSize(15).text(String(a[0]).slice(0, 50), 16, 49);
        doc.setFontSize(10).text('Nr ' + (a[1] || '–'), 192, 49, { align: 'right' });
      };
      if (i) doc.addPage();
      header();
      doc.setFillColor(231, 245, 249).roundedRect(16, 56, 178, 40, 3, 3, 'F');
      for (let n = 3; n < 13; n++) {
        const x = 21 + ((n - 3) % 5) * 34,
          y = n < 8 ? 66 : 84;
        doc.setFont('helvetica', 'normal').setFontSize(9).text(data[0][1][0][n], x, y);
        doc.setFont('helvetica', 'bold').text(String(a[n]), x, y + 6, { maxWidth: 33 });
      }
      let y = 108;
      const line = (values) => {
        values.forEach((v, n) => doc.text(String(v), [16, 48, 76, 105, 135, 163][n], y));
        y += 8;
      };
      const titles = () => line(['Datum', 'In', 'Ut', 'Betald h', 'Puts h', 'Brutto kr']);
      titles();
      data[1][1]
        .slice(1)
        .filter((r) => r[0] === a[0] && r[16] === a[15])
        .forEach((r) => {
          if (y > 278) {
            doc.addPage();
            header();
            y = 62;
            titles();
          }
          doc.setFont('helvetica', 'normal');
          line([r[1], r[2].slice(11), r[3].slice(11) || '–', r[5], r[6], r[8]]);
        });
    });
    return doc.output('arraybuffer');
  }
  function download(p, id, kind) {
    const data = sheets(p, id),
      bytes = kind === 'pdf' ? pdf(data) : xlsx(data);
    const a = document.createElement('a');
    a.download = 'Berga-lon-' + p.month.slice(0, 7) + '-v' + (p.version || 0) + '.' + kind;
    a.href = URL.createObjectURL(
      new Blob([bytes], {
        type:
          kind === 'pdf'
            ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  window.BergaExport = { sheets, xlsx, pdf, download };
})();
