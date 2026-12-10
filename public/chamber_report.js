'use strict';

const chamberReport = (() => {
  const prefix = 'Temp_hump:';
  const fields = ['setting', 'indication', 'position', 'reference', 'correction',
    'gradient', 'fluctuation', 'uncertainty', 'tolerance', 'conclusion'];
  const matches = name => /^(temp_hump chamber|temperature and humidity chamber|buồng nhiệt ẩm|eq-000028)$/i
    .test(String(name || '').trim());

  function headers(kind) {
    const unit = kind === 'humidity' ? '%RH' : '°C';
    return [
      ['Điểm đặt', 'Setting point', unit], ['Giá trị chỉ thị', 'Indication Value', unit],
      ['Vị trí đo', 'Measuring Pos.'], ['Giá trị chuẩn', 'Reference Value', unit],
      ['Số hiệu chính', 'Correction', unit], ['Độ đồng đều', 'Gradient', unit],
      ['Độ ổn định', 'Fluctuation', unit], ['Độ KĐBĐ', 'Uncertainty', unit],
      ['Dung sai', 'Tolerance', unit], ['Sự phù hợp', 'Conformity']
    ];
  }

  function newTable(kind, setting = '') {
    return { kind, setting, rows: Array.from({ length: 9 }, (_, index) => ({ position: String(index + 1) })) };
  }

  // Results transcribed from 33. Temp_hump chamber.docx, in sensor order 1–9.
  const sampleGroups = {
    temperature: [
      ['30.0', '30.0', '1.0', '0.4', '0.4', '1.0', '± 3', '31.6 31.5 31.2 31.2 31.0 30.8 30.2 30.5 31.2'],
      ['50.0', '50.0', '0.0', '0.2', '0.4', '1.0', '± 3', '50.0 50.1 50.1 50.1 49.6 50.0 50.0 50.2 50.1'],
      ['70.0', '70.0', '-0.4', '0.3', '0.5', '1.0', '± 3', '69.6 69.6 69.7 69.8 69.2 69.9 69.6 69.6 69.9'],
      ['90.0', '90.0', '-0.4', '0.3', '0.5', '1.0', '± 3', '89.6 89.6 89.7 89.8 89.2 89.9 89.6 89.6 89.9']
    ],
    humidity: [
      ['50.0', '49.7', '-0.9', '1.0', '0.9', '3.0', '± 5', '49.6 49.2 48.5 49.1 49.5 47.7 48.2 49.1 49.0'],
      ['70.0', '70.0', '-1.0', '1.2', '0.8', '3.0', '± 5', '68.8 69.2 68.8 68.7 69.5 67.5 69.4 70.0 69.2'],
      ['90.0', '90.1', '-0.8', '1.4', '1.3', '3.8', '± 5', '89.0 89.2 90.2 88.9 89.9 87.4 90.0 89.6 89.7']
    ]
  };

  function fillSampleGroup(group) {
    if (group.table && group.table.id !== group.kind) return group;
    const setting = String(group.setting ?? '').trim().replace(',', '.');
    if (!/^\d+(?:\.\d+)?$/.test(setting)) return group;
    const sample = sampleGroups[group.kind].find(row => Number(row[0]) === Number(setting));
    if (!sample) return group;
    const [, indication, correction, gradient, fluctuation, uncertainty, tolerance, references] = sample;
    const filled = { ...group };
    for (const [field, value] of Object.entries({ indication, correction, gradient, fluctuation, uncertainty, tolerance, conclusion: 'A' })) {
      if (!String(filled[field] ?? '').trim()) filled[field] = value;
    }
    const sensorValues = references.split(' ');
    filled.rows = group.rows.map(row => ({
      ...row,
      reference: String(row.reference ?? '').trim() ? row.reference : sensorValues[Number(row.position) - 1] ?? ''
    }));
    return filled;
  }

  function groups(points, withDefaults = false) {
    const grouped = new Map();
    let stored = false;
    for (const row of points) {
      const param = row.param ?? row.PARAMETER_NAME ?? '';
      const point = row.point ?? row.CAL_POINT ?? '';
      const reference = row.refValue ?? row.REFERENCE_VALUE ?? '';
      const refEq = row.refEq ?? row.STANDARD_EQUIPMENT ?? row.REF_EQUIPMENT ?? '';
      if (param.startsWith(prefix)) {
        stored = true;
        const [, kind] = param.split(':');
        if (kind !== 'temperature' && kind !== 'humidity') continue;
        let metadata;
        try { metadata = JSON.parse(point); } catch { continue; }
        if (!metadata || typeof metadata !== 'object') continue;
        if (!grouped.has(param)) grouped.set(param, { ...metadata.summary, kind, rows: [] });
        grouped.get(param).rows.push({ position: String(metadata.position ?? ''), reference, refEq });
        continue;
      }
      const match = /\(([\d.,+-]+)\s*(°C|%\s*RH)\)/i.exec(param);
      if (!match) continue;
      const kind = /RH/i.test(match[2]) ? 'humidity' : 'temperature';
      if (!grouped.has(param)) grouped.set(param, {
        kind, setting: match[1], indication: row.found ?? row.AS_FOUND_VALUE,
        uncertainty: row.unc ?? row.UNCERTAINTY, tolerance: row.tol ?? row.TOLERANCE,
        conclusion: row.conf ?? row.CONFORMITY, rows: []
      });
      grouped.get(param).rows.push({ position: String(point).match(/\d+\s*$/)?.[0].trim() || '', reference, refEq });
    }
    const result = [...grouped.values()];
    if (!stored && withDefaults) {
      for (const [kind, rows] of Object.entries(sampleGroups)) {
        if (!result.some(group => group.kind === kind)) {
          result.push(...rows.map(([setting]) => newTable(kind, setting)));
        }
      }
    }
    return withDefaults ? result.map(fillSampleGroup) : result;
  }

  function points(groups) {
    // Keep chamber metadata in the existing text field so saved reports can be reopened.
    if (!groups.length) return [{ param: prefix + 'empty', point: '[]' }];
    return groups.flatMap(({ kind, rows, ...summary }, index) => rows.map(row => ({
      param: prefix + kind + ':' + (index + 1),
      point: JSON.stringify({ position: row.position, summary }),
      found: summary.indication, refValue: row.reference, unc: summary.uncertainty,
      tol: summary.tolerance, conf: summary.conclusion, refEq: row.refEq
    })));
  }

  function sections(source) {
    const result = new Map();
    for (const group of source) {
      const { kind, table, ...point } = group;
      const key = table?.id ?? kind;
      if (!result.has(key)) result.set(key, {
        kind, id: key,
        vi: table?.vi ?? (kind === 'humidity' ? 'Độ ẩm' : 'Nhiệt độ'),
        en: table?.en ?? (kind === 'humidity' ? 'Humidity' : 'Temperature'),
        groups: []
      });
      result.get(key).groups.push(point);
    }
    return [...result.values()];
  }

  function pointsForSections(sections) {
    return points(sections.flatMap(({ kind, id, vi, en, groups }) => groups.map(group => ({
      ...group, kind, table: { id, vi, en }
    }))));
  }

  const tableNumber = index => '16.' + (index + 1);
  const widths = [875, 1066, 1117, 1152, 1127, 996, 1186, 1207, 1067, 1176];
  const diagram = {
    file: 'oven_sensor_position.png', width: 212.2, height: 168.75,
    vi: 'Bố trí các cảm biến trong tủ nhiệt (x₁ = x₂ = x₃ = 50 mm)',
    en: 'Sensor Position'
  };

  function printValue(field, value) {
    const text = String(value ?? '').trim();
    if (['position', 'tolerance', 'conclusion'].includes(field) || !/^[+-]?\d+(?:[.,]\d+)?$/.test(text)) return text;
    return /[.,]/.test(text) ? text.replace(',', '.') : text + '.0';
  }

  function tables(points) {
    return sections(groups(points)).map(({ kind, vi, en, groups }, index) => ({
        heading: tableNumber(index) + ' ' + vi + ' / ' + en + ':',
        headers: headers(kind).map(([vi, en, unit]) => [vi, en, unit && '(' + unit + ')']),
        widths,
        weights: widths.map(width => width * 100 / 10969),
        heights: [1200, 298],
        headerFill: 'F2F2F2',
        fontSize: 9,
        headingFontSize: index ? 10 : 11,
        headingGaps: [0],
        groupColumn: 0,
        groupColumns: [1, 4, 5, 6, 7, 8, 9],
        groupKeys: groups.flatMap((group, index) => group.rows.map(() => String(index))),
        rows: groups.flatMap(group => group.rows.map(row => fields.map(field =>
          printValue(field, field === 'position' || field === 'reference' ? row[field] : group[field]))))
    }));
  }

  function pages(points, paginate) {
    const results = tables(points).flatMap((table, index) =>
      paginate([table], 0, index ? 158 : 173).map((page, pageIndex) => ({
        ...page, showResultsTitle: index === 0 && pageIndex === 0, resultsTitleY: 158
      })));
    return [...results, { tables: [], end: 382, showResultsTitle: false, diagram }];
  }

  return { matches, fields, headers, newTable, groups, points, sections, pointsForSections, tableNumber, tables, pages, diagram };
})();

if (typeof module !== 'undefined') module.exports = chamberReport;
