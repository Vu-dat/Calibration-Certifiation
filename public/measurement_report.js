'use strict';

const measurementReport = (() => {
  const resultFigureGap = 8; // Extra space when a figure follows a result grid.
  const martindaleHeadingGap = 8; // 160 twips after a heading in the Word samples.
  const martindaleNoteGap = 6; // Inherited 120 twips after the load note.
  const extraResultTableGap = 24;
  const tableHeadingGap = 3; // Points between a result-table heading and its grid.
  const martindale9 = {
    resultsTitleGap: 12,
    name: 'Martindale - 9',
    nameVi: 'Thiết bị thử nghiệm mài mòn và xù lồng Martindale – 9 vị trí',
    nameEn: 'Martindale – 9 heads',
    specRange: 'Khối lượng tải trọng/ Load: (150~2500) g\nKích thước/ Dimension: (24~121) mm\nĐường kính/ Diameter: 127 mm\nTốc độ/ Speed: 47.5 rpm'
  };
  const isMartindale9 = name => /\bMartindale\s*[-–—]\s*9\b/i.test(name || '');
  function randomTumbleName(...identifiers) {
    for (const value of identifiers) {
      const match = /^Random Tumble Pilling(?: Tester)?(?:\s*[-–—]\s*|\s+)([24])$/i.exec(String(value ?? '').trim());
      if (match) return `Random Tumble Pilling Tester - ${match[1]}`;
      if (value === 'EQ-000008') return 'Random Tumble Pilling Tester - 2';
      if (value === 'EQ-000010') return 'Random Tumble Pilling Tester - 4';
    }
    return '';
  }
  const decimalComma = value => String(value ?? '').replace(/(\d)\.(?=\d)/g, '$1,');
  function nextCalibrationDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(String(value ?? '').trim());
    if (!match) return '';
    const [year, month, day] = match.slice(1).map(Number);
    if (year <= 1900 || year >= 9999 || month < 1 || month > 12) return '';
    const daysInMonth = y => new Date(Date.UTC(y, month, 0)).getUTCDate();
    if (day < 1 || day > daysInMonth(year)) return '';
    return `${year + 1}-${match[2]}-${String(Math.min(day, daysInMonth(year + 1))).padStart(2, '0')}`;
  }
  function isIciPillingAndSnaggingTester(...identifiers) {
    return identifiers.some(value =>
      /^(?:EQ-000006|ICI Pilling and Snagging Tester)$/i.test(String(value ?? '').trim()));
  }

  function isBs8479SnaggingTestBox(...identifiers) {
    return identifiers.some(value =>
      /^(?:EQ-000015|BS 8479 Snagging Test Box|Hộp thử nghiệm xước móc BS 8479)$/i.test(String(value ?? '').trim().normalize('NFC')));
  }

  function hasSnagpodDiagrams(...identifiers) {
    const names = identifiers.map(value => String(value ?? '').trim());
    return !isIciPillingAndSnaggingTester(...names)
      && !names.some(name => /^(?:EQ-000009|Snagging Box|ICI Pilling Box)$/i.test(name))
      && names.some(name => /snagpod|snagging|^EQ-000015$/i.test(name));
  }

  function hideSnaggingCalibrationPoints(points, ...identifiers) {
    return isIciPillingAndSnaggingTester(...identifiers) && points.length > 0 && points.every(point =>
      /^[\s\-‐‑‒–—−]*$/.test(String(read(point).point)));
  }
  const lissajousLabel = 'Kích thước hình Lissajous/ Lissajous figure';
  const jis = {
    name: 'JIS Rubbing Tester',
    nameVi: 'Thiết bị thử nghiệm bền màu ma sát - JIS L08011',
    standardIds: ['LAB-BALANCE.01', 'LAB-CALIPER.01', 'LAB-TACHO.01'],
    hammer: {
      PARAMETER_NAME: 'Kích thước của búa chà sát (Dài × Rộng × Bán kính) / Dimension of Friction hammer (L × W × R) (mm)',
      CAL_POINT: '1',
      REFERENCE_VALUE: '20x20x45',
      UNCERTAINTY: '0,02',
      TOLERANCE: '--',
      CONFORMITY: 'D',
      STANDARD_EQUIPMENT: 'LAB-CALIPER.01'
    }
  };

  function withJisHammer(points) {
    return points.some(point => /kích thước.*búa|dimension.*hammer/i.test(read(point).param))
      ? points : [...points, jis.hammer];
  }

  const isMieleWasher = name => /^(?:EQ-000024)$|miele.*(?:washing machine|pwm\s*906)|(?:washing machine|máy giặt lồng ngang).*miele/i.test(String(name || '').trim());
  function mieleWasherName(name, ...identity) {
    return [name, ...identity].some(isMieleWasher)
      ? String(name || '').replace(/\s*\bPWM\s*906\b/gi, '').trim()
      : name; 
  }

  function mieleWasherReference(param, point, value) {
    const label = String(param || '').normalize('NFC');
    const program = ['coloured items', 'minimum iron', 'delicates'].indexOf(String(point || '').trim().toLowerCase());
    if (program < 0) return value;
    const current = String(value ?? '').trim();
    if (/spin time|thời gian vắt/i.test(label)) return !current || /^(?:5|300)$/.test(current) ? '300 (5 min)' : value;
    const washing = /washing time|thời gian giặt/i.test(label);
    if (!washing && !/total time|tổng thời gian/i.test(label)) return value;
    const seconds = [3540, 2700, 2100][program];
    const legacy = washing ? [59, 43, 30][program] : seconds;
    return !current || current === String(legacy) || current === String(seconds)
      ? seconds + ' (' + seconds / 60 + ' min)' : value;
  }

  function withMieleWasherReferences(points, ...identity) {
    if (!identity.some(isMieleWasher)) return points;
    return points.map(point => {
      const row = read(point);
      const reference = mieleWasherReference(row.param, row.point, row.refValue);
      return reference === row.refValue ? point : { ...point, REFERENCE_VALUE: reference, refValue: reference };
    });
  }

  const washCupTemplates = [
    { name: '12x12', cups550: 12, cups1200: 12 },
    { name: '10x10', cups550: 10, cups1200: 10 },
    { name: '4x4', cups550: 4, cups1200: 4 },
    ...[8, 12, 20, 24].map(cups550 => ({ name: String(cups550), cups550, cups1200: 0 }))
  ];
  const isColorFastnessWasher = name => /^(?:Color Fastness to wash tester|EQ-000023|Thiết bị thử nghiệm độ bền màu giặt)$/i.test(String(name || '').trim());

  function washCupVolume(parameter) {
    const label = String(parameter || '').normalize('NFC');
    if (!/dung tích cốc|thể tích cốc|vessel capacity|cup volume/i.test(label)) return null;
    const value = /\b(550|1200)\b/.exec(label)?.[1];
    return value ? Number(value) : null;
  }

  function washCupKey(row) {
    const volume = washCupVolume(row.paramName);
    const number = /\d+/.exec(row.calPoint)?.[0];
    return volume && number ? volume + ':' + Number(number) : '';
  }

  function applyWashCupTemplate(rows, template) {
    const cupRows = rows.filter(row => washCupVolume(row.paramName));
    const previous = new Map(cupRows.map(row => [washCupKey(row), row]));
    const cups = [550, 1200].flatMap(volume => {
      const count = volume === 550 ? template.cups550 : template.cups1200;
      const offset = volume === 550 ? 0 : template.cups550;
      const paramName = cupRows.find(row => washCupVolume(row.paramName) === volume)?.paramName ||
        (volume === 550 ? 'Dung tích cốc (*) / Vessel Capacity 550 (ml)' : 'Thể tích cốc 1200 ml (*) / Cup Volume 1200 ml (ml)');
      return Array.from({ length: count }, (_, index) => {
        const number = offset + index + 1;
        return previous.get(volume + ':' + number) || {
          paramName, calPoint: 'No ' + number, refValue: String(volume),
          v1: '', v2: '', v3: '', avg: '', uncertainty: '', tolerance: '', conformity: '', refEq: ''
        };
      });
    });
    let written = false;
    const result = rows.flatMap(row => {
      if (!washCupVolume(row.paramName)) return [row];
      if (written) return [];
      written = true;
      return cups;
    });
    return written ? result : [...result, ...cups];
  }

  const isPhMeter = name => /^(?:pH meter|EQ-000033|Máy đo pH)$/i.test(String(name || '').trim());

  function phMeterResultsProfile(names, points) {
    if (!names.some(isPhMeter)) return null;
    const parameters = [...new Set(points.map(point => read(point).param).filter(Boolean))];
    if (!parameters.length) return null;
    return { tables: [{
      parameters, groupBy: 'param', headerFill: 'F2F2F2', heights: [950, 450],
      cellPadding: { vertical: 3, horizontal: 4 },
      columns: [
        { field: 'param', label: ['Thông số', 'Parameter'], width: 17 },
        { field: 'found', label: ['Giá trị hiển thị', 'Indication Value'], width: 19 },
        { field: 'refValue', label: ['Giá trị chuẩn', 'Standard Value'], width: 19 },
        { field: 'unc', label: ['Độ KĐBĐ', 'Uncertainty'], width: 16 },
        { field: 'tol', label: ['Dung sai', 'Tolerance'], width: 15 },
        { field: 'conf', label: ['Sự phù hợp', 'Conformity'], width: 14 }
      ]
    }] };
  }

  const isWascator = value => /wascator|^eq-000021$/i.test(String(value ?? '').trim());
  function withWascatorPoints(points, ...names) {
    if (!names.some(isWascator)) return points;
    return points.map(point => {
      const row = read(point);
      if (!/washing speed|tốc độ giặt|\/\s*time\b|^thời gian/i.test(row.param.normalize('NFC')) ||
          String(row.point).trim() || !row.refValue) return point;
      return { ...point, CAL_POINT: row.refValue, point: row.refValue };
    });
  }

  function normalizeBilingualRange(range) {
    return String(range || '').replace(
      /(Kích thước đầu ma sát|Độ cao phồng|Tốc độ tăng áp|Mực nước|Tốc độ gia nhiệt)(?:[^\S\r\n]*:[^\S\r\n]*|[^\S\r\n]+)(Finger Dimension|Distension|Pressure Gradient|Water Level|Heating rate)(?=[^\S\r\n]*(?::|$))/gim,
      '$1 / $2'
    );
  }

  function keepCelsiusWithValue(value) {
    return String(value ?? '').replace(/([\d)\]])[^\S\r\n]+[°º˚][^\S\r\n]*C\b/g, '$1\u00a0°C');
  }

  function isCelsiusMeasurement(value) {
    return /^\(?[+−-]?[\d.,]+(?:[ \t]*[~–−÷-][ \t]*[+−-]?[\d.,]+)?\)?[^\S\r\n]*[°º˚][ \t]*C(?:\/[a-z]+)?$/i
      .test(String(value ?? '').trim());
  }

  function splitRangeLabel(label) {
    const slash = label.indexOf('/');
    if (slash <= 0) return [label];
    return [label.slice(0, slash).trim() + ' / ', label.slice(slash + 1).trim()];
  }

  function randomTumbleSpecLines(label, hasValue) {
    const [vi, en] = splitRangeLabel(label);
    if (!en) return null;
    const name = vi.replace(/\s*\/\s*$/, '');
    const colon = hasValue ? ':' : '';
    if (/^(?:Chamber length|Air pressure)$/i.test(en)) {
      const translation = /^Air pressure$/i.test(en) ? 'AIR PRESSURE' : en;
      return [[{ text: name + colon }], [{ text: translation, italics: true }]];
    }
    const words = /^Timer$/i.test(en) ? name.match(/^(.+)\s+(\S+)$/) : null;
    const translatedLine = [{ text: (words ? words[2] : name) + '/' }, { text: en, italics: true }, { text: colon }];
    return words ? [[{ text: words[1] }], translatedLine] : [translatedLine];
  }

  function isEnglishLabel(text) {
    const label = String(text ?? '').trim().normalize('NFC').replace(/°[CF]\b/g, '');
    if (/^\(?(?:mm|cm|kg|rpm|cpm|kPa|m\/s|mm\/s)\)?$/i.test(label)) return false;
    return /[A-Za-z]{2}/.test(label) && !/[\p{L}\p{M}]/u.test(label.replace(/[\x00-\x7f]/g, ''));
  }

  const crossheadSpeed = /\bCrosshead\s*(?:\\\s*)?\bspeed\b/gi;
  const formatLabelCase = line => line.replace(/\bAir pressure\b/gi, 'AIR PRESSURE')
    .replace(crossheadSpeed, 'Crosshead speed');

  function splitLabelTranslation(line) {
    line = formatLabelCase(line);
    // `Tên (C) / English name / (Unit)`: keep the unit apart from the English name.
    const parts = line.split(/\s*\/\s*/);
    if (parts.length === 3) {
      const [vi, en, unit] = parts.map(part => part.trim());
      if (vi && en && /^\([^()]+\)$/.test(unit) && !isEnglishLabel(vi) && isEnglishLabel(en)) return [vi, en, unit];
    }
    for (const match of line.matchAll(/\/\s*(?=[A-Za-z]{2})/g)) {
      const first = line.slice(0, match.index).trim();
      if (first.lastIndexOf('(') > first.lastIndexOf(')')) continue;
      const second = line.slice(match.index + match[0].length).trim();
      if (first && !isEnglishLabel(first) && isEnglishLabel(second)) return [first, second];
    }
    const marked = line.match(/^(.+\([MC*]\))\s+(.+)$/i);
    if (marked && !isEnglishLabel(marked[1]) && isEnglishLabel(marked[2])) return marked.slice(1);
    // Older templates join these translations to the Vietnamese name with a space.
    const legacy = line.match(/^(.+?)\s+((?:Spin speed of roller|Diameter of Test room|Depth of Test room|Timer|Air pressure|Crosshead speed|Crosshead\s+Displacement|Number of pins on pin bar|Pull force)\b.*)$/i);
    if (legacy && !isEnglishLabel(legacy[1])) {
      const [translation, note] = legacy[2].split(/\s+(?=Loadcell:)/i, 2);
      if (isEnglishLabel(translation)) return [legacy[1], translation, ...(note ? [note] : [])];
    }
    return [line];
  }

  function labelRuns(line) {
    line = formatLabelCase(line.trim());
    if (/^(?:Loadcell(?:\s+\d+\b|:)|S\/N:)/i.test(line)) return [{ text: line }];
    const [first, translation] = splitLabelTranslation(line);
    if (translation) {
      const start = line.indexOf(translation, first.length);
      const tail = line.slice(start + translation.length);
      const unit = /^(Crosshead speed)(\s+\(mm\/min\))$/i.exec(translation);
      return [
        { text: line.slice(0, start) },
        ...(unit ? [{ text: unit[1], italics: true }, { text: unit[2] }] : [{ text: translation, italics: true }]),
        ...(tail ? [{ text: tail }] : [])
      ];
    }
    const unit = /^(Crosshead speed)(\s+\(mm\/min\))$/i.exec(first);
    if (unit) return [{ text: unit[1], italics: true }, { text: unit[2] }];
    return [{ text: first, italics: isEnglishLabel(first) }];
  }

  function hasSpecResolution(values) {
    const lines = Array.isArray(values) ? values : String(values ?? '').split(/[\r\n;]+/);
    return lines.some(line => /[^\s\-‐‑‒–—−]/.test(String(line ?? '')));
  }

  // Table headings, grids, minimum heights and figure extents from the three Martindale DOCX forms.
  const martindaleLayout = [
    {"heading": ["Tốc độ quay của trục/ Rotational speed of drive units:"], "widths": [1885, 1849, 1628, 2004, 1315, 1557], "heights": [890, 432]},
    {"heading": ["Kích thước Lissajous 60.5mm/ Dimension of 60.5mm lissajous figure:"], "widths": [1885, 1849, 1648, 1984, 1315, 1557], "heights": [890, 432], "images": [[["martindale_1.jpeg", 5406, 5014], ["martindale_2.jpeg", 5250, 5230]], [["martindale_3.jpeg", 5280, 5460], ["martindale_4.jpeg", 5140, 5365]]]},
    {"heading": ["Kích thước Lissajous 24mm/ Dimension of 24mm lissajous figure:"], "widths": [1885, 1849, 1506, 1985, 1315, 1557], "heights": [890, 432], "images": [[["martindale_5.png", 4473, 5230]]]},
    {"heading": ["Khối lượng và đường kính quả nặng hỗ trợ lắp mẫu lên bàn ma sát/ Mass and diameter of pressing weight:"], "widths": [1885, 1849, 1506, 2021, 1315, 1557], "heights": [728, 638, 432]},
    {"heading": ["Khối lượng tổng tải đặt lên mẫu – loại 12 kPa/ Mass of total load apply on specimen – Type 12 kPa:", "(* Tổng tải đặt lên mẫu bao gồm quả nặng và cụm chen giữ mẫu/ total load apply on specimen sample holder assembly and loading piece)"], "widths": [1555, 1842, 1701, 2163, 1315, 1557], "heights": [890, 432]},
    {"heading": ["Khối lượng tổng tải đặt lên mẫu – loại 9 kPa/ Mass of total load apply on specimen – Type 9 kPa:", "(* Tổng tải đặt lên mẫu bao gồm quả nặng và cụm chen giữ mẫu/ total load apply on specimen sample holder assembly and loading piece)"], "widths": [1555, 1842, 1701, 2163, 1315, 1557], "heights": [890, 432]},
    {"heading": ["Khối lượng chén giữ mẫu đặt lên mẫu thử xù lông / Mass of sample holder apply on Pilling specimen:"], "widths": [1555, 1843, 1701, 2126, 1315, 1557], "heights": [890, 432]},
    {"heading": ["Khối lượng quả nặng đặt lên mẫu thử xù lông / Mass of loading weight apply on Pilling specimen:"], "widths": [1555, 1843, 1701, 2021, 1315, 1557], "heights": [890, 432]},
    {"heading": ["Đường kính bàn ma sát/ Diameter of abrasion table:"], "widths": [1555, 1843, 1701, 1985, 1315, 1661], "heights": [890, 432]},
    {"heading": ["Đường kính vòng kẹp/ Diameter of clamping ring:"], "widths": [1555, 1843, 1701, 1985, 1315, 1661], "heights": [890, 432]},
    {"heading": ["Kích thước lồi chén giữ mẫu / Sample Holder Insert Protrusion:"], "widths": [1696, 1849, 1695, 2021, 1315, 1625], "heights": [890, 432]},
    {"heading": ["Độ song song giữa bề mặt bàn đặt mẫu và bề mặt chén giữ mẫu:", "Parallelism between abrading table and specimen holder insert surface"], "widths": [1696, 1843, 1701, 1985, 1661], "heights": [890, 432]},
    {"heading": ["Độ song song giữa bề mặt bàn đặt mẫu và tấm dẫn động:", "Parallelism between abrading table and top plate"], "widths": [1696, 1843, 1701, 1985, 1661], "heights": [890, 432]},
  ];

  const fields = ['param', 'point', 'stage', 'found', 'refValue', 'unc', 'tol', 'conf'];
  const number = value => {
    const input = String(value ?? '').trim().replace(',', '.');
    return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(input) ? Number(input) : NaN;
  };
  const precision = values => Math.min(12, Math.max(1, ...values.map(value => String(value).split(/[.,]/)[1]?.length || 0)));
  const decimal = (value, digits) => Number(value.toFixed(digits)).toFixed(digits).replace('.', ',');
  function averageReadings(value) {
    const text = String(value ?? '');
    if (!text.includes('/')) return text;
    const parts = text.split('/').map(part => part.trim()).filter(Boolean);
    const values = parts.map(number);
    if (!values.length || !values.every(Number.isFinite)) return text;
    return decimal(values.reduce((sum, value) => sum + value, 0) / values.length, precision(parts));
  }

  function averageReportPoints(points) {
    return points.map(point => {
      const found = averageReadings(point.AS_FOUND_VALUE);
      return found === point.AS_FOUND_VALUE || point.AS_FOUND_VALUE == null ? point : { ...point, AS_FOUND_VALUE: found };
    });
  }

  function isHeatingRateLabel(label) {
    const [vi, en] = splitRangeLabel(label);
    return /^tốc độ gia nhiệt\s*\//i.test(vi.normalize('NFC')) && /^heating rate$/i.test(en || '');
  }

  function difference(row, direction = 1) {
    const result = number(row.refValue) - number(row.found);
    return Number.isFinite(result) ? decimal(direction * result, precision([row.refValue, row.found])) : '';
  }
  const formulas = new Map([
    ['difference', difference],
    ['hydraulicPressureError', row => difference(row, -1).replace(',', '.')],
    ['indicationMinusReference', row => difference(row, -1)]
  ]);

  function profile(value) {
    try {
      const config = typeof value === 'string' ? JSON.parse(value) : value;
      if (!config?.tables?.length || !Array.isArray(config.tables)) return null;
      return config.tables.every(table =>
        Array.isArray(table.parameters) && table.parameters.length && table.parameters.every(parameter => typeof parameter === 'string') &&
        Array.isArray(table.columns) && table.columns.length && table.columns.every(column => column &&
          (fields.includes(column.field) || formulas.has(column.formula)) &&
          Array.isArray(column.label) && column.label.length === 2 && column.label.every(label => typeof label === 'string') &&
          Number.isFinite(column.width) && column.width > 0) &&
        (!table.defaults || Array.isArray(table.defaults)) &&
        (!table.unit || (typeof table.unit.default === 'string' && typeof table.unit.label === 'string')) &&
        (!table.groupBy || (fields.includes(table.groupBy) && table.columns.some(column => column.field === table.groupBy)))
      ) ? config : null;
    } catch {
      return null;
    }
  }

  function singleRange(config) {
    return config?.calipers || config?.tables?.some(table => table.scale);
  }

  function normalizeSpecRange(config, value) {
    if (singleRange(config)) {
      return String(value ?? '').replace(/^[ \t]*(?:Phạm vi đo|Dải đo)(?:\s*\/\s*(?:Measurement range|Range))?\s*:\s*/gim, '');
    }
    const [label, ...aliases] = config?.blankSpecLabels || [];
    if (!label) return value;
    return String(value || '').split('\n').map(line => {
      const colon = line.indexOf(':');
      const title = (colon < 0 ? line : line.slice(0, colon)).trim();
      const contents = colon < 0 ? '' : line.slice(colon + 1).trim();
      return [label, ...aliases].includes(title) && (!contents || config.legacySpecValues?.includes(contents))
        ? label + ':' : line;
    }).join('\n');
  }

  function read(row) {
    return {
      param: String(row.param ?? row.PARAMETER_NAME ?? row.parameterName ?? ''),
      point: row.point ?? row.CAL_POINT ?? row.calPoint ?? '',
      found: String(row.foundAvg || row.found || row.AS_FOUND_VALUE || row.asFoundValue || ''),
      refValue: row.refValue ?? row.REFERENCE_VALUE ?? row.referenceValue ?? '',
      unc: row.unc ?? row.UNCERTAINTY ?? row.uncertainty ?? '',
      tol: row.tol ?? row.TOLERANCE ?? row.tolerance ?? '',
      conf: row.conf ?? row.CONFORMITY ?? row.conformity ?? '',
      refEq: row.refEq ?? row.STANDARD_EQUIPMENT ?? row.REF_EQUIPMENT ?? ''
    };
  }

  const martindaleReference = value => String(value).replace(/\s+/g, '').replace(/,/g, '.').replace(/×/g, 'x').toLowerCase();

  function martindaleLissajousIndex(parameter, reference) {
    if (!/stroke length|lissajous/i.test(parameter)) return -1;
    const referenceIndex = ['60.5x60.5', '24x24'].indexOf(reference);
    return referenceIndex < 0 ? -1 : referenceIndex + 1;
  }

  function templateParameterName(equipmentName, point) {
    const { param, refValue } = read(point);
    if (!/^Martindale\s*[-–—]\s*[369]$/i.test(equipmentName || '')) return param;
    if ([1, 2].some(index => martindaleLayout[index].heading[0].normalize('NFC') === param.normalize('NFC'))) return lissajousLabel;
    if (!/\/\s*stroke length\s*\(mm\)\s*$/i.test(param)) return param;
    const index = martindaleLissajousIndex(param, martindaleReference(refValue));
    return index > 0 ? lissajousLabel : param;
  }

  function martindaleTables(names, points, editor = false) {
    if (!names.some(name => /\bmartindale\b/i.test(name || ''))) return null;
    const topLeft = names.some(isMartindale9);
    const readings = martindaleLayout.map(() => []);
    const strokeReferences = ['121', '127', '1.05'];
    const loadReferences = ['795', '595', '155', '260'];
    const unclassified = [];
    let previousParallelPoint = 0;
    let parallelTable = 11;
    for (const point of points) {
      const row = read(point);
      const reference = martindaleReference(row.refValue);
      // The editor saves the section name so a changed reference cannot move a reading.
      let index = martindaleLayout.findIndex(table => table.heading.join(' ').normalize('NFC') === row.param.normalize('NFC'));
      if (index < 0) index = martindaleLissajousIndex(row.param, reference);
      if (index < 0) {
        if (/rotation speed/i.test(row.param)) index = 0;
        else if (/\/\s*(mass|diameter)\s*\(/i.test(row.param)) index = 3;
        else if (/\/\s*load\s*\(/i.test(row.param) && loadReferences.includes(reference)) index = 4 + loadReferences.indexOf(reference);
        else if (/stroke length|lissajous/i.test(row.param) && strokeReferences.includes(reference)) index = 8 + strokeReferences.indexOf(reference);
        else if (/stroke length|parallelism/i.test(row.param) && reference === '≤0.05') {
          // Older records use station numbering to distinguish the two parallelism checks.
          const station = Number(row.point);
          if (/top plate/i.test(row.param) || (previousParallelPoint && station === 1)) parallelTable = 12;
          index = parallelTable;
          previousParallelPoint = station;
        }
      }
      const found = index === 1 || index === 2 ? (point.found || point.AS_FOUND_VALUE || point.asFoundValue || row.found) : row.found;
      const measurements = [found, row.unc, row.refValue, row.tol];
      const [displayFound, unc, refValue, tol] = topLeft ? measurements.map(decimalComma) : measurements;
      const values = [String(row.point), displayFound, unc, refValue, tol, row.conf];
      if (index < 0) {
        unclassified.push(editor ? { ...row, found: displayFound, unc, refValue, tol } : [row.param, ...values]);
        continue;
      }
      if (index === 3) values[0] = /diameter/i.test(row.param) ? 'Đường kính/ Diameter\n(mm)' : 'Khối lượng/ Mass\n(g)';
      if (index >= 11) values.splice(4, 1);
      readings[index].push(editor ? {
        ...row, found: displayFound, unc, refValue, tol, label: values[0], param: index === 3 ? row.param : martindaleLayout[index].heading.join(' ')
      } : values);
    }
    const tables = martindaleLayout.map(({ heading, widths, heights, images }, index) => {
      const unit = index === 0 ? '(rpm)' : index === 3 ? '' : index >= 4 && index <= 7 ? '(g)' : '(mm)';
      const pointHeader = index === 0 ? ['Vị trí trục quay', 'Drive unit position'] : index === 3 ? ['Thông số', 'Parameters'] : ['Số TT', 'No.'];
      const headers = [pointHeader, ['Giá trị đo được', 'As Found Value', unit], ['Độ KĐBĐ', 'Uncertainty', unit], ['Giá trị tham chiếu', 'Referance Value', unit]];
      if (index < 11) headers.push(['Dung sai', 'Tolerance', unit]);
      headers.push(['Sự phù hợp', 'Conformity']);
      const width = widths.reduce((sum, value) => sum + value, 0);
      const title = index === 1 || index === 2 ? lissajousLabel : heading.join('\n');
      const displayHeading = topLeft ? `16.${index + 1} ${decimalComma(title)}` : title;
      return { topLeft, heading: displayHeading, headingGaps: heading.map(line => line.startsWith('(*') ? martindaleNoteGap : martindaleHeadingGap), headers, widths, weights: widths.map(value => value * 100 / width),
        heights, images, rows: readings[index], groupColumn: -1 };
    });
    if (unclassified.length) tables.push({
      topLeft,
      headers: [['Thông số', 'Parameter'], ['Điểm đo', 'Point'], ...tables[3].headers.slice(1)],
      weights: [28, 8, 13, 13, 14, 12, 12], rows: unclassified, groupColumn: -1
    });
    if (!editor) return tables;
    const columns = ['point', 'found', 'unc', 'refValue', 'tol', 'conf'];
    return tables.map((table, index) => {
      const fields = index === 3 ? ['label', ...columns.slice(1)] : index === 11 || index === 12
        ? columns.filter(field => field !== 'tol') : index === 13 ? ['param', ...columns] : columns;
      return { ...table, columns: table.headers.map(([vi, en, unit], col) => ({
        field: fields[col], label: [vi, en], unit, width: table.weights[col]
      })) };
    });
  }

  function parameter(table, unit) {
    return table.unit ? `${table.parameters[0]} (${unit || table.unit.default})` : table.parameters[0];
  }

  // Tách phần ghi chú dạng 'Loadcell: ... S/N: ...' nằm ở CUỐI chuỗi param (dữ liệu cũ) ra khỏi param
  // và gộp vào point. Giá trị placeholder '(thông số này người làm nhập vào)' bị bỏ.
  function splitAnnotationSuffix(param, labels) {
    if (!labels || !labels.length) return null;
    const raw = String(param || '');
    // Tim vi tri dau tien cua bat ky nhan 'Loadcell:'/'S/N:' (co the nam giua 1 dong).
    let idx = -1;
    for (const label of labels) {
      const at = raw.toLowerCase().indexOf(label.toLowerCase() + ':');
      if (at >= 0 && (idx < 0 || at < idx)) idx = at;
    }
    if (idx < 0) return null;
    const head = raw.slice(0, idx).trim();
    const tail = raw.slice(idx);
    const cleaned = {};
    for (const label of labels) {
      const at = tail.toLowerCase().indexOf(label.toLowerCase() + ':');
      if (at < 0) continue;
      let start = at + label.length + 1;
      let end = tail.length;
      for (const next of labels) {
        if (next === label) continue;
        const p = tail.toLowerCase().indexOf(next.toLowerCase() + ':', start);
        if (p >= 0 && p < end) end = p;
      }
      const v = tail.slice(start, end).trim();
      // Bo placeholder va chuoi rong
      const isPlaceholder = v.length > 0 && v[0] === '(' && /người làm nhập/i.test(v);
      cleaned[label] = isPlaceholder ? '' : v;
    }
    // Kể cả khi tất cả chỉ là placeholder: vẫn trả về param sạch + point rỗng (không vứt dòng cũ).
    if (!Object.keys(cleaned).some(k => cleaned[k] !== '')) return { param: head, point: '' };
    const point = labels.map(l => cleaned[l] ? l + ': ' + cleaned[l] : '').filter(Boolean).join('\n');
    return { param: head, point };
  }

  const pullForce = 'Kiểm tra lực kéo Pull force';
  const tearingParameters = [
    'Khoảng cách giữ hai ngàm kẹp (C) / Jaw seperation (mm)',
    'Chiều dài cắt mẫu ban đầu (C) / Precut Length (mm)',
    'Kích thước ngàm kẹp (C) / Jaw face dimension (mm)',
    'Tải trọng hiệu chuẩn (C) / Re-check Weight (g)',
    'Kết quả hiệu chuẩn lực xé (*) / Tearing force calibration (N)'
  ];
  const tearingColumns = [
    { field: 'found', label: ['Giá trị đo được', 'As Found Value'], width: 1985 },
    { field: 'unc', label: ['Độ KĐBĐ', 'Uncertainty'], width: 1344 },
    { field: 'refValue', label: ['Giá trị tham chiếu', 'Referance Value'], width: 1916 },
    { field: 'tol', label: ['Dung sai', 'Tolerance'], width: 1386 },
    { field: 'conf', label: ['Sự phù hợp', 'Conformity'], width: 1421 }
  ];
  const tearingProfile = {
    tearing: true,
    tables: [0, 2, 3, 4].map(index => {
      const parameters = index ? [tearingParameters[index]] : tearingParameters.slice(0, 2);
      const points = index === 2
        ? ['Ngàm tĩnh(Static Clamps)', 'Ngàm động(Moving Clamps)'].flatMap(clamp =>
            ['Width', 'Height'].map(dimension => clamp + ' - ' + dimension))
        : ['A', 'B', 'C', 'D', 'E'];
      return {
        parameters,
        heading: index ? parameters[0] : undefined,
        columns: [{ field: index ? 'point' : 'param', label: ['Thông số', 'Parameter'], width: 2263 }, ...tearingColumns],
        tearingSlots: index ? points.map(point => ({ param: parameters[0], point })) : parameters.map(param => ({ param, point: '' }))
      };
    })
  };
  const isTearingTester = name => /^tearing (?:strength )?tester$/i.test(String(name || '').trim());
  const isMullenTester = name => /^Mullen C Bursting Strength Tester$/i.test(String(name || '').trim());
  const mullenSectionNumber = param => Number(/^16\.(\d+)\s+/.exec(param)?.[1]) || 0;
  const isMullenPressure = param => mullenSectionNumber(param) < 3 && /\bPressure Gauge\b/i.test(param || '');
  const isMullenFoil = param => mullenSectionNumber(param) < 3 && /màn nhôm|al{1,2}uminum foil check/i.test(param || '');
  const mullenPressureSuffix = /\s*\((kPa|psi|bar|kgf\/cm²|mmH2O|mbar)\)\s*$/i;
  const pressureError = row => difference(row, -1);

  function mullenResultsProfile(names, points) {
    if (!names.some(isMullenTester)) return null;
    const parameters = [...new Set(points.map(point => read(point).param).filter(Boolean))];
    const pressure = parameters.filter(isMullenPressure);
    if (!parameters.length) return null;
    const observed = { field: 'found', label: ['Giá trị hiển thị', 'Indication Value'], width: 2077 };
    const uncertainty = { field: 'unc', label: ['Độ KĐBĐ', 'Uncertainty'], width: 1387 };
    const tolerance = { field: 'tol', label: ['Dung sai', 'Tolerance'], width: 1387 };
    const conclusion = { field: 'conf', label: ['Kết luận', 'Conclusion'], width: 1494 };
    const tables = pressure.map(param => {
      const unit = mullenPressureSuffix.exec(param)?.[1] || 'psi';
      return {
        heading: param, parameters: [param], averageLegacyReadings: true, legacyReference: 'point',
        columns: [
          { field: 'refValue', label: ['Giá trị chuẩn', 'Standard Value'], width: 1887 },
          observed,
          { formula: 'indicationMinusReference', label: ['Sai số', 'Error'], width: 1367 },
          uncertainty, tolerance, conclusion
        ].map(column => column.field === 'conf' ? column : { ...column, unit })
      };
    });
    const foil = parameters.filter(isMullenFoil);
    if (foil.length) tables.push({
      parameters: foil, mullenFoil: true, averageLegacyReadings: true, legacyReference: 'point',
      heading: '16.2 Kiểm tra màn nhôm / Alluminum foil check (*):',
      columns: [
        { field: 'refValue', label: ['Giá trị chuẩn', 'Standard Value'], width: 1887 },
        observed,
        { formula: 'indicationMinusReference', label: ['Sai số', 'Error'], width: 1367 },
        tolerance, conclusion
      ].map(column => column.field === 'conf' ? column : { ...column, unit: 'Psi' })
    });
    const sections = parameters.filter(param => mullenSectionNumber(param) >= 3)
      .sort((a, b) => mullenSectionNumber(a) - mullenSectionNumber(b));
    for (const param of sections) {
      tables.push({
        parameters: [param], heading: param, mullenCustom: true, averageLegacyReadings: true,
        columns: [
          { field: 'point', label: ['Thông số / Điểm đo', 'Parameter / Point'], width: 22 },
          { field: 'refValue', label: ['Giá trị chuẩn', 'Standard Value'], width: 13 },
          { ...observed, width: 15 },
          { formula: 'indicationMinusReference', label: ['Sai số', 'Error'], width: 12 },
          { ...uncertainty, width: 13 }, { ...tolerance, width: 13 }, { ...conclusion, width: 12 }
        ]
      });
    }
    const other = parameters.filter(param => !isMullenPressure(param) && !isMullenFoil(param) && !sections.includes(param));
    if (other.length) tables.push({
      parameters: other, averageLegacyReadings: true, groupBy: 'param',
      columns: [
        { field: 'param', label: ['Thông số', 'Parameter'], width: 26 },
        { field: 'point', label: ['Điểm HC', 'Cal. Point'], width: 10 },
        { ...observed, label: ['Giá trị đo được', 'As Found Value'], width: 14 },
        { ...uncertainty, width: 12 },
        { field: 'refValue', label: ['Giá trị tham chiếu', 'Reference Value'], width: 14 },
        { ...tolerance, width: 12 }, { ...conclusion, width: 12 }
      ]
    });
    return { tables };
  }

  const hydraulicName = 'Hydraulic Bursting Strength Tester';
  const hydraulicDiameter = 'Đường kính vòng kẹp mẫu/ Dome and clamping ring diameter (M)';
  const hydraulicPointPattern = /^(Vòm kẹp mẫu trên|Vòng kẹp mẫu dưới)(?:\s*\/\s*(?:Dome|Clamping Ring))?\s*(?:-\s*|$)/i;
  const isHydrostaticTester = name => /^(?:Hydrostatic (?:Test Head|Head Tester)|EQ-000020)$/i.test(String(name || '').trim());

  function normalizeReferenceStandard(reference, ...names) {
    const value = String(reference ?? '');
    if (!names.some(isHydrostaticTester)) return value;
    const parts = value.split(/[,;\r\n]+/).map(part => part.trim()).filter(Boolean);
    return parts.join(', ');
  }
  const isHydraulicTester = name => /^(?:Hydraulic Bursting Strength Tester|EQ-000018)$/i.test(String(name || '').trim());

  const hydraulicDiameterLabels = ['Vòm kẹp mẫu trên/ Dome', 'Vòng kẹp mẫu dưới/ Clamping Ring'];

  function hydraulicDiameterLabel(point) {
    const match = hydraulicPointPattern.exec(String(point || ''));
    return match ? hydraulicDiameterLabels[/^vòm/i.test(match[1]) ? 0 : 1] : '';
  }

  function newHydraulicPoint(point) {
    const prefix = hydraulicPointPattern.exec(String(point || ''))?.[1];
    return prefix ? prefix + ' - ' : '';
  }

  const hydraulicConclusion = { field: 'conf', label: ['Kết luận', 'Conslution'] };
  const hydraulicFound = { field: 'found', label: ['Giá trị đo được', 'As Found Value'] };
  const hydraulicUncertainty = { field: 'unc', label: ['Độ KĐBĐ', 'Uncertainty'] };
  const hydraulicTolerance = { field: 'tol', label: ['Dung sai', 'Tolerance'] };
  const hydraulicReference = { field: 'refValue', label: ['Giá trị chuẩn', 'Standard Value'] };

  function hydraulicGrid(heading, parameter, unit, widths, standard, reversed = false) {
    const reference = reversed ? 'found' : 'refValue';
    const indication = reversed ? 'refValue' : 'found';
    const columns = [
      { field: reference, label: hydraulicReference.label },
      { field: indication, label: ['Giá trị hiển thị', 'Indication Value'] },
      { formula: reversed ? 'difference' : 'hydraulicPressureError', label: ['Sai số', 'Error'] },
      hydraulicUncertainty, hydraulicTolerance, hydraulicConclusion
    ];
    return {
      heading, parameters: [parameter + ' (' + unit + ')'], standard, hydraulicGrid: true, referenceField: reference,
      widths, heights: [unit === 'kPa' ? 998 : 962, 432],
      averageLegacyReadings: true, legacyReference: 'point',
      columns: columns.map((column, index) => ({
        ...column, width: widths[index], unit: index === 5 ? undefined : unit
      }))
    };
  }

  const hydraulicProfile = {
    hydraulic: true,
    tables: [
      hydraulicGrid('16.1 Áp suất/ Pressure (M):', 'Áp suất/ Pressure (M)', 'kPa',
        [1887, 2077, 1367, 1387, 1387, 1494], 'LAB-PRESSURE.01'),
      hydraulicGrid('16.2 Thời gian / Time (C):', 'Thời gian / Time (C)', 's',
        [1967, 1972, 1408, 1317, 1411, 1505], 'LAB-TIMER.02', true),
      hydraulicGrid('16.3 Chiều cao phồng/ Distension (C):', 'Chiều cao phồng/ Distension (C)', 'mm',
        [1977, 1983, 1417, 1317, 1425, 1545], 'LAB-DIS.01', true),
      {
        heading: '16.4 ' + hydraulicDiameter + ':', parameters: [hydraulicDiameter + ' (mm)'],
        standard: 'LAB-CALIPER.01', hydraulicGrid: true, hydraulicDiameter: true,
        widths: [1712, 1827, 1713, 1973, 1425, 1549], heights: [962, 432],
        averageLegacyReadings: true,
        columns: [
          { field: 'point', label: ['', ''], width: 1712 },
          { ...hydraulicFound, label: [...hydraulicFound.label].reverse(), unit: '(mm)', width: 1827 },
          { ...hydraulicUncertainty, label: [...hydraulicUncertainty.label].reverse(), unit: '(mm)', width: 1713 },
          { field: 'refValue', label: ['Target', 'Giá trị tham chiếu'], unit: '(mm)', width: 1973 },
          { ...hydraulicTolerance, label: [...hydraulicTolerance.label].reverse(), unit: '(mm)', width: 1425 },
          { ...hydraulicConclusion, width: 1549 }
        ]
      }
    ]
  };

  function hydraulicParameter(value) {
    return value.normalize('NFC').replace(/\s*([/()])\s*/g, '$1').toLowerCase();
  }

  const hydrostaticHiddenTable = 'Hydrostatic: hidden table';
  const hydrostaticCustomTable = 'Hydrostatic: custom table: ';
  const hydrostaticHiddenColumn = 'Hydrostatic: hidden column';
  const hydrostaticSection = 'Hydrostatic: section: ';
  const isHydrostaticLayoutPoint = point => [hydrostaticHiddenTable, hydrostaticHiddenColumn].includes(read(point).param);
  const hydrostaticColumnKey = (table, column) => JSON.stringify([table.parameters[0], column.field || column.formula]);

  function hydrostaticSectionName(point) {
    const value = String(point || '').replace(hydraulicPointPattern, '');
    return value.startsWith(hydrostaticSection) ? value.slice(hydrostaticSection.length) : null;
  }

  const sectionRow = text => Object.assign([text], { section: true });

  function configureHydrostaticTables(config, points) {
    if (!config?.hydrostatic) return config;
    const base = config.baseTables || config.tables;
    const records = points.map(read);
    const hidden = new Set(records.filter(row => row.param === hydrostaticHiddenTable).map(row => row.point));
    const hiddenColumns = new Set(records.filter(row => row.param === hydrostaticHiddenColumn).map(row => row.point));
    const names = [...new Set(records.map(row => row.param).filter(name => name.startsWith(hydrostaticCustomTable)))];
    const columns = [
      { field: 'point', label: ['Thông số / Điểm đo', 'Parameter / Point'], width: 22 },
      { ...hydraulicFound, width: 18 },
      { ...hydraulicReference, width: 17 },
      { ...hydraulicUncertainty, width: 15 },
      { ...hydraulicTolerance, width: 14 },
      { ...hydraulicConclusion, width: 14 }
    ];
    return { ...config, baseTables: base, tables: [
      ...base.filter(table => !hidden.has(table.parameters[0])),
      ...names.map((name, index) => ({
        heading: '16.' + (base.length + index + 1) + ' ' + name.slice(hydrostaticCustomTable.length),
        parameters: [name], columns, hydrostaticCustom: true
      }))
    ].map(table => {
      const visible = table.columns.map(column => !hiddenColumns.has(hydrostaticColumnKey(table, column)));
      return { ...table, visibleColumns: visible.some(Boolean) ? visible : visible.map(() => true) };
    }) };
  }

  const shrinkageTableName = 'Shrinkage: table name';
  const shrinkageHiddenTable = 'Shrinkage: hidden table';
  const shrinkageCustomTable = 'Shrinkage: custom table: ';
  const isShrinkageLayoutPoint = point => [shrinkageTableName, shrinkageHiddenTable].includes(read(point).param);

  function configureShrinkageTables(config, points) {
    if (!config?.shrinkage && !config?.lengthCounter && !config?.fabricInspection && !config?.calipers) return config;
    const baseTables = config.baseTables || config.tables;
    const records = points.map(read);
    const hidden = new Set(records.filter(row => row.param === shrinkageHiddenTable).map(row => row.point));
    const names = new Map(records.filter(row => row.param === shrinkageTableName).map(row => [row.point, row.refValue]));
    const columns = [
      { field: 'point', label: ['Điểm đo', 'Cal. Point'], width: 18 },
      { ...hydraulicFound, width: 18 }, { ...hydraulicReference, width: 17 },
      { ...hydraulicUncertainty, width: 16 }, { ...hydraulicTolerance, width: 16 }, { ...hydraulicConclusion, width: 15 }
    ];
    const custom = [...names].filter(([id]) => id.startsWith(shrinkageCustomTable)).map(([id]) => ({
      ...(config.calipers ? { columns: baseTables[0].columns, defaults: [{}] }
        : baseTables[0].lengthCount ? { ...baseTables[0], defaults: [] } : { columns }),
      parameters: [id], heading: names.get(id), shrinkageCustom: true
    }));
    const tables = [...baseTables, ...custom].filter(table => !hidden.has(table.parameters[0])).map((table, index) => {
      const title = names.get(table.parameters[0]) || (config.calipers ? table.heading.replace(/^16\.\d+\.?\s*/, '') : table.heading);
      return { ...table, title, heading: `16.${index + 1} ${title}` };
    });
    return { ...config, baseTables, tables };
  }

  function shrinkageConclusion(row, table) {
    if (table.fabricLighting || table.lengthCount) return fabricInspectionConclusion(row, table);
    const quantity = value => /^([+-]?\d+(?:[.,]\d+)?)\s*(mm|inch|in|%)?$/i.exec(String(value ?? '').trim());
    const measured = quantity(row.found);
    const reference = quantity(table.shrinkageDistance ? row.point : row.refValue);
    if (!measured || !reference) return '';
    let actual = number(measured[1]);
    const nominal = number(reference[1]);
    if (table.shrinkageDistance && measured[2] && reference[2]) {
      const inInches = unit => /^in/i.test(unit);
      if (inInches(measured[2]) !== inInches(reference[2])) actual *= inInches(measured[2]) ? 25.4 : 1 / 25.4;
    }
    const uncertainty = String(row.unc ?? '').replace(/%$/, '').trim();
    const tolerance = String(row.tol ?? '').replace(/%$/, '').trim();
    if (table.shrinkageDistance && (/%/.test(row.tol) || /%/.test(row.unc))) {
      if (!nominal) return '';
      const interval = 100 / Math.abs(nominal);
      const error = (actual - nominal) * interval;
      const unc = /%/.test(row.unc) ? uncertainty : number(uncertainty) * interval;
      const limit = /%/.test(row.tol) ? tolerance : '± ' + number(tolerance.replace(/^±\s*/, '')) * interval;
      return calibrationConformity(error, unc, 0, limit);
    }
    return calibrationConformity(actual, uncertainty, nominal, tolerance);
  }

  function withHydraulicExtraParameters(config, points) {
    if (!config?.hydraulic) return config;
    const base = config.tables.filter(table => !table.hydraulicExtra);
    const known = new Set(base.flatMap(table => table.parameters.map(hydraulicParameter)));
    const extras = [...new Set(points.map(point => read(point).param).filter(name => name && !known.has(hydraulicParameter(name))))];
    return { ...config, tables: [...base, ...extras.map((param, index) => ({
      parameters: [param], heading: '16.' + (index + 5) + ' ' + param, hydraulicExtra: true,
      columns: [
        { field: 'point', label: ['Điểm hiệu chuẩn', 'Cal. Point'], width: 15 },
        { ...hydraulicFound, width: 18 },
        { ...hydraulicReference, width: 18 },
        { ...hydraulicUncertainty, width: 17 },
        { ...hydraulicTolerance, width: 17 },
        { ...hydraulicConclusion, width: 15 }
      ]
    }))] };
  }

  function hydraulicDiameterRows(rows) {
    const groups = new Map();
    for (const row of rows) {
      const prefix = hydraulicPointPattern.exec(row[0]);
      const label = hydraulicDiameterLabel(row[0]);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(prefix ? [row[0].slice(prefix[0].length), ...row.slice(1)] : row);
    }
    const groupOrder = groups.get('')?.some(row => hydrostaticSectionName(row[0]) !== null)
      ? ['', ...hydraulicDiameterLabels] : [...hydraulicDiameterLabels, ''];
    return groupOrder.flatMap(label => {
      const entries = groups.get(label);
      return entries ? (label ? [sectionRow(label), ...entries] : entries) : [];
    });
  }

  const forceUnits = ['N', 'kg', 'lb'];
  const isTensileTable = table => table.annotations?.parameter === pullForce + ' (N)';
  const forceUnit = param => {
    const unit = /\(\s*(N|kg|lb)\s*\)\s*$/i.exec(param)?.[1];
    return forceUnits.find(value => value.toLowerCase() === unit?.toLowerCase());
  };
  const isPullForce = param => /^kiểm tra lực kéo(?:\s*[\/:–-]?\s*pull force)?(?:\s*\(\s*(?:n|kg|lb)\s*\))?$/i
    .test(String(param).normalize('NFC').trim().replace(/\s+/g, ' '));
  const forceGroup = point => /^Loadcell #(\d+)(?:\r?\n|$)/.exec(String(point))?.[1] || '1';

  function annotationValues(table, row) {
    return Object.fromEntries(table.annotations.labels.flatMap(label => {
      const prefix = label.toLowerCase() + ':';
      const line = String(row.point || '').split(/\r?\n/).find(text => text.trim().toLowerCase().startsWith(prefix));
      const value = line?.trim().slice(prefix.length).trim();
      return value ? [[label, value]] : [];
    }));
  }

  function readTables(config, points) {
    const records = points.map(point => {
      const row = read(point);
      // Legacy caliper records may only have a nominal point. Never restore a cleared reference.
      if (config.calipers && (point.refValue ?? point.REFERENCE_VALUE ?? point.referenceValue) == null) {
        row.refValue = row.point;
      }
      return row;
    });
    return config.tables.map(table => {
      const removeUnit = name => table.unit ? name.replace(/\s*\([^()]+\)\s*$/, '') : name;
      const normalize = name => (table.hydraulicGrid || table.resultGrid) ? hydraulicParameter(name) : removeUnit(table.tearingSlots ? name.replace(/\/\s*(?=\([a-z]+\)\s*$)/i, '') : name)
        .normalize('NFC').replace(crossheadSpeed, 'Crosshead speed')
        .replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ').trim().toLowerCase();
      const accepted = table.parameters.map(normalize);
      const rows = records.flatMap(row => {
        let param = row.param;
        let point = row.point;
        if (table.legacyPointPrefix) {
          const split = param.lastIndexOf(table.legacyPointPrefix);
          if (split >= 0 && accepted.includes(normalize(param.slice(split + table.legacyPointPrefix.length)))) {
            point = param.slice(0, split).trim();
            param = param.slice(split + table.legacyPointPrefix.length);
          }
        }
        if (table.annotations) {
          // Dữ liệu cũ có thể gộp 'Loadcell: ... S/N: ...' vào CUỐI param.
          // Tách ra thành point (giữ param sạch) và bỏ giá trị placeholder.
          const split = splitAnnotationSuffix(param, table.annotations.labels);
          if (split) {
            param = split.param;
            point = [point, split.point].filter(Boolean).join('\n');
          }
        }
        if (isTensileTable(table) && isPullForce(param)) {
          param = pullForce + ' (' + (forceUnit(param) || 'N') + ')';
        } else if (!accepted.includes(normalize(param))) return [];
        const found = averageReadings(row.found);
        return [{ ...row, param: param.replace(crossheadSpeed, 'Crosshead speed'), point,
          found: table.fabricLighting ? '' : found,
          refValue: table.fabricLighting ? found || row.refValue : config.calipers ? row.refValue : row.refValue || row[table.legacyReference] || '' }];
      });
      const savedUnit = rows[0]?.param.match(/\(([^()]+)\)\s*$/)?.[1];
      const unit = table.unit?.options
        ? table.unit.options.find(value => value.toLowerCase() === savedUnit?.trim().toLowerCase()) || table.unit.default
        : table.unit ? savedUnit || table.unit.default : '';
      if (table.tearingSlots) {
        const remaining = [...rows];
        const matched = new Map();
        const ordered = table.tearingSlots.map(slot => {
          const index = remaining.findIndex(row => normalize(row.param) === normalize(slot.param) &&
            (!slot.point || normalize(String(row.point)) === normalize(slot.point)));
          if (index < 0) return slot;
          const [source] = remaining.splice(index, 1);
          const record = { ...source, ...slot };
          matched.set(source, record);
          return record;
        });
        if (matched.size === ordered.length) {
          const saved = rows.map(row => matched.get(row) || row);
          return { ...table, unitValue: unit, rows: saved, customOrder: ordered.some((row,i) => row !== saved[i]) };
        }
        return { ...table, unitValue: unit, rows: [...ordered, ...remaining] };
      }
      const tableRows = table.aatccTime ? rows.map(row => {
        const [program, ...stages] = String(row.point).split(/\s+[-–—]\s+/);
        return { ...row, point: program, stage: stages.join(' - ') };
      }) : rows;
      const prepared = prepareRows(table, tableRows);
      const resultRows = config.calipers ? prepared.map(row => ({ ...row, conf: scaleConclusion(row) }))
        : config.lightbox ? prepared.filter(row => row.point).map(row => ({ ...row, conf: lightboxConclusion(row) }))
        : config.shrinkage || config.lengthCounter || config.fabricInspection ? prepared.map(row => ({ ...row, conf: shrinkageConclusion(row, table) })) : prepared;
      return { ...table, rows: resultRows, unitValue: unit };
    });
  }

  function prepareRows(table, rows, selected) {
    if (table.sharedChoice) {
      const { field, options } = table.sharedChoice;
      const choice = selected || rows.find(row => options.includes(row[field]))?.[field] || '';
      rows = rows.map(row => ({ ...row, [field]: choice, conf: selected && row[field] !== choice ? '' : row.conf }));
    }
    if (table.derivedReading) {
      const { parameter, source, formula } = table.derivedReading;
      const sourceRow = rows.find(row => row.param === source);
      if (sourceRow && formula === 'areaFromDiameterMm') {
        const diameter = number(sourceRow.found);
        const area = diameter > 0 ? decimal(Math.PI * (diameter / 20) ** 2, 3) : '';
        rows = rows.map(row => row.param === parameter ? { ...row, found: area } : row);
      }
    }
    if (table.scale) {
      rows = rows.map(row => ({
        ...row, tol: row.tol === 'Tra bảng dưới' ? '' : row.tol,
        conf: scaleConclusion(row)
      }));
    }
    return rows;
  }

  function filterBySpecRange(config, points, specRange) {
    const limit = config?.rangeLimit;
    if (!limit) return points;
    const match = /\b0\s*[~–—-]\s*(\d+)\s*\)?\s*mm/i.exec(String(specRange || ''));
    const max = limit.options.includes(Number(match?.[1])) ? Number(match[1]) : limit.default;
    return points.filter(point => {
      const row = read(point);
      if (config.calipers && (isShrinkageLayoutPoint(point) || row.param.startsWith(shrinkageCustomTable))) return true;
      const position = number(row.point || row.refValue);
      return !Number.isFinite(position) || position <= max;
    });
  }

  function scaleRows(table, rows, max) {
    const requested = Number(max);
    if (!table.scale?.options.includes(requested)) return rows;
    const tolerance = table.scale.tolerances.find(([min, limit]) => requested >= min && requested <= limit)?.[2] || '';
    const previous = new Map(rows.filter(row => Number.isFinite(number(row.found))).map(row => [number(row.found), row]));
    return Array.from({ length: table.scale.divisions }, (_, index) => {
      const found = String(requested * (index + 1) / table.scale.divisions);
      const saved = previous.get(Number(found));
      const row = { ...table.defaults?.[index], ...saved, param: table.parameters[0], point: found, found, tol: tolerance };
      return { ...row, conf: scaleConclusion(row) };
    });
  }

  function lightboxSourceName(catalog, value) {
    const name = String(value ?? '').trim().replace(/\s+/g, ' ');
    return Object.keys(catalog.entries).find(entry => entry.toLowerCase() === name.toLowerCase())
      || catalog.aliases?.[name.toUpperCase()] || name;
  }

  function lightboxSelectedSources(config, points) {
    return [...new Set(readTables(config, points).flatMap(table => table.rows
      .map(row => lightboxSourceName(config.catalog, row.point)).filter(Boolean)))];
  }

  function restoreLightboxPoints(config, points, savedSources) {
    const rows = readTables(config, points).flatMap(table => table.rows);
    const explicit = Array.isArray(savedSources)
      ? savedSources
      : rows.filter(row => row.found.trim()).map(row => row.point);
    const sources = [...new Set(explicit.map(source => lightboxSourceName(config.catalog, source)).filter(Boolean))];
    return catalogRows(config, sources, rows);
  }

  const lightboxSpecParameters = ['+ Nhiệt độ màu', 'Color temperature', '+ Độ rọi', 'Illuminance'];

  function lightboxSpecSourceLines(range) {
    return String(range ?? '').replace(/^[^:]*:\s*/, '').split(',').map(source => source.trim()).filter(Boolean);
  }

  function lightboxSpecification(config, points) {
    const sources = lightboxSelectedSources(config, points);
    return config.catalog.specLabel + ':' + (sources.length ? ' ' + sources.join(', ') : '');
  }

  function lightboxSourceSuggestions(catalog, input, selected = []) {
    const normalize = name => String(name ?? '').trim().toLowerCase().replace(/\s+/g, '');
    const query = normalize(input);
    if (!query) return [];
    const added = new Set(selected.map(normalize));
    const matches = new Map();
    for (const [alias, name] of Object.entries(catalog.aliases || {})) {
      const key = normalize(alias);
      if (!added.has(normalize(name)) && key.includes(query)) matches.set(name, key.startsWith(query) ? 0 : 1);
    }
    for (const name of Object.keys(catalog.entries)) {
      const key = normalize(name);
      if (added.has(key) || !key.includes(query)) continue;
      const rank = key === query ? -1 : key.startsWith(query) ? 0 : 1;
      matches.set(name, Math.min(matches.get(name) ?? rank, rank));
    }
    return [...matches].sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))
      .slice(0, 6).map(([name]) => name);
  }

  function calibrationConformity(measured, uncertainty, nominal, tolerance) {
    const rule = String(tolerance ?? '').trim();
    const found = number(measured);
    if (rule === '--') return Number.isFinite(found) ? 'D' : '';
    const minimum = /^(?:≥|>=)/.test(rule);
    const limit = number(rule.replace(/^(?:≥|>=|±|\+\s*\/\s*-|\+\s*-)/, '').trim());
    const unc = Math.abs(number(uncertainty));
    const reference = number(nominal);
    if (![found, limit, unc].every(Number.isFinite) || !minimum && !Number.isFinite(reference)) return '';
    const margin = minimum ? found - limit : Math.abs(limit) - Math.abs(reference - found);
    const rounding = Number.EPSILON * 4 * Math.max(Math.abs(found), Math.abs(limit), unc, minimum ? 0 : Math.abs(reference));
    if (margin - unc >= -rounding) return 'A';
    return margin + unc < -rounding ? 'B' : 'C';
  }

  function fabricInspectionConclusion(row, table) {
    const stripUnit = value => String(value ?? '').trim()
      .replace(/\s*(?:%|lux|K|yard|yd|m)\s*$/i, '').trim();
    const tolerance = stripUnit(row.tol);
    const uncertainty = stripUnit(row.unc);
    if (table.fabricLighting) {
      const source = table.lightingCatalog ? lightboxSourceName(table.lightingCatalog, row.point) : '';
      const nominal = table.lightingCatalog?.entries[source]?.[0];
      const measured = row.found || row.refValue;
      return calibrationConformity(stripUnit(measured), uncertainty, nominal, tolerance);
    }
    const reference = stripUnit(row.refValue);
    return calibrationConformity(stripUnit(row.found),
      Math.abs(number(reference)) * number(uncertainty) / 100, reference, tolerance);
  }

  function scaleConclusion(row) {
    if (!Number.isFinite(number(String(row.tol ?? '').replace(/^(?:±|\+\s*\/\s*-|\+\s*-)/, '')))) return '';
    return calibrationConformity(row.found, row.unc, row.refValue, row.tol);
  }

  function lightboxConclusion(row) {
    return calibrationConformity(row.found, row.unc, row.refValue, row.tol);
  }

  function catalogRows(config, sources, points) {
    const { catalog } = config;
    return readTables(config, points).flatMap(table => {
      if (table.catalogColumn === undefined) return table.rows;
      const previous = new Map(table.rows.map(row => [lightboxSourceName(catalog, row.point), row]));
      return sources.map(source => {
        const saved = previous.get(source);
        const entry = catalog.entries[source]?.[table.catalogColumn] || '';
        const threshold = /^≥\s*(.+)$/.exec(entry)?.[1];
        return {
          ...saved, param: table.parameters[0], point: source,
          refValue: saved?.refValue ?? (threshold || entry || ''),
          unc: saved?.unc ?? table.defaultUncertainty ?? '',
          tol: saved?.tol ?? (table.sharedChoice ? table.rows[0]?.tol || '' : threshold ? entry : '')
        };
      });
    });
  }

  function annotationText(table, row) {
    if (row.param !== table.annotations?.parameter && !(isTensileTable(table) && isPullForce(row.param))) return '';
    return Object.entries(annotationValues(table, row)).map(([label, value]) => label + ': ' + value).join('\n');
  }

  function defaultRows(table, group) {
    return (table.defaults || []).map(row => ({
      ...row, param: row.param || parameter(table, table.unitValue),
      ...(group === undefined ? {} : { [table.groupBy]: group })
    }));
  }

  function columnValue(column, row, formatted) {
    if (column.formula) return formulas.get(column.formula)?.(row) || '';
    const value = String(row[column.field] ?? '');
    if (column.valueLabels && Object.hasOwn(column.valueLabels, value)) return column.valueLabels[value];
    if (formatted && column.format === 'decimal') return /^[-+]?\d+$/.test(value) ? value + ',0' : value.replace('.', ',');
    if (formatted && column.format === 'decimalComma') return decimalComma(value);
    if (formatted && column.format === 'bilingual') return splitLabelTranslation(value).join('\n');
    if (formatted && column.format === 'bilingual-unit') {
      return splitLabelTranslation(value.replace(/\s*(\([^()]+\))$/, ' / $1')).join('\n');
    }
    return value;
  }

  function headers(table) {
    return table.columns.map(column => [...column.label, column.unit === '$unit' ? table.unitValue : column.unit]);
  }

  function tables(config, points) {
    return readTables(configureShrinkageTables(configureHydrostaticTables(withHydraulicExtraParameters(config, points), points), points), points).map(table => {
      const tensile = isTensileTable(table);
      const loadcells = new Map();
      if (tensile) {
        for (const row of table.rows.filter(row => isPullForce(row.param))) {
          const key = forceGroup(row.point);
          loadcells.set(key, { ...annotationValues(table, row), ...loadcells.get(key) });
        }
      }
      // Column proportions and minimum row heights from the Word sample.
      const widths = tensile ? [2087, 1736, 1691, 1085, 1391, 1382, 1427] : table.columns.map(column => column.width);
      const width = widths.reduce((sum, columnWidth) => sum + columnWidth, 0);
      const result = {
        heading: table.heading,
        ...(table.startOnNewPage ? { startOnNewPage: true } : {}),
        ...((config.shrinkage || config.lightbox) ? { extraTableGap: extraResultTableGap } : {}),
        ...(table.fontSize ? { fontSize: table.fontSize } : {}),
        ...(table.scale ? { fontSize: 10, heights: [1000, 720] } : {}),
        ...(config.calipers ? { fontSize: 10, headingFontSize: 10, heights: [860, 432], wordTableGap: 18 } : {}),
        ...(table.boldLastColumn ? { boldLastColumn: true } : {}),
        ...(table.leftAlignedLabels ? { leftAlignedLabels: true } : {}),
        ...(table.cellPadding ? { cellPadding: table.cellPadding, headerFill: table.headerFill, heights: table.heights } : {}),
        ...(table.aatccTime ? { mergedProgramHeader: true } : {}),
        headers: headers(table),
        ...((table.hydraulicGrid || table.resultGrid) ? { widths: table.widths, heights: table.heights, fontSize: 10, pressureTesterGrid: true } : {}),
        labelColumns: table.columns.flatMap((column, index) => column.field === 'param' ? [index] : []),
        pointColumn: table.columns.findIndex(column => column.field === 'point'),
        weights: widths.map(columnWidth => columnWidth * 100 / width),
        ...(tensile ? { heights: [869, 351], compactLabels: true } : {}),
        groupColumn: table.columns.findIndex(column => table.groupBy && column.field === table.groupBy),
        rows: table.rows.map(row => table.columns.map(column => {
          const value = columnValue(column, row, true);
          if (tensile && column.field === 'param' && isPullForce(row.param)) {
            const key = forceGroup(row.point);
            const notes = loadcells.get(key);
            const lines = table.annotations.labels.map(label => notes[label] ? label + ': ' + notes[label] : label + ':');
            return [value, ...(loadcells.size > 1 ? ['Loadcell ' + key] : []), ...lines].join('\n');
          }
          const note = column.field === 'param' ? annotationText(table, row) : '';
          return note ? value + '\n' + note : value;
        }))
      };
      if (table.hydraulicDiameter) {
        result.diameterTable = true;
        result.rows = hydraulicDiameterRows(result.rows);
      }
      if (config.hydrostatic) {
        result.rows = result.rows.flatMap((row, index) => {
          const point = table.hydraulicDiameter ? row[0] : table.rows[index].point;
          const title = hydrostaticSectionName(point);
          return title === null ? [row] : title ? [sectionRow(title)] : [];
        });
      }
      if (table.visibleColumns?.includes(false)) {
        const visible = column => table.visibleColumns[column];
        const visibleWeights = result.weights.filter((_, index) => visible(index));
        const total = visibleWeights.reduce((sum, weight) => sum + weight, 0);
        result.headers = result.headers.filter((_, index) => visible(index));
        result.weights = visibleWeights.map(weight => weight * 100 / total);
        if (result.widths) result.widths = result.widths.filter((_, index) => visible(index));
        result.pointColumn = table.columns.filter((_, index) => visible(index)).findIndex(column => column.field === 'point');
        result.rows = result.rows.map(row => row.section ? row : row.filter((_, index) => visible(index)));
      }
      result.sectionRows = result.rows.some(row => row.section);
      return result;
    });
  }

  function cellSpan(table, row, column) {
    const group = table.groupColumn;
    const key = index => table.groupKeys?.[index] ?? table.rows[index]?.[group];
    const value = key(row);
    if (group < 0 || (column !== group && !table.groupColumns?.includes(column)) || !value) return 1;
    if (row > 0 && key(row - 1) === value) return 0;
    let end = row + 1;
    while (end < table.rows.length && key(end) === value) end++;
    return end - row;
  }

  function pages(config, points, notesHeight) {
    const resultTables = tables(config, points);
    if (!config.hydrostatic) return pagesFromTables(resultTables, notesHeight);
    const ring = resultTables.findIndex(table => table.diameterTable);
    const pages = ring > 0
      ? [...pagesFromTables(resultTables.slice(0, ring), 0), ...pagesFromTables(resultTables.slice(ring), notesHeight, 146.1)]
      : pagesFromTables(resultTables, notesHeight);
    return pages.map((page, index) => ({ ...page, showResultsTitle: index === 0 }));
  }

  function martindalePages(tables, notesHeight, equipmentName) {
    // Keep complete tables together at the page breaks nearest the Word samples.
    const pageStarts = equipmentName === 'Martindale - 9' ? [2, 3, 5, 7, 9, 11] : equipmentName === 'Martindale - 6' ? [4, 6, 11] : [];
    const titleGap = isMartindale9(equipmentName) ? martindale9.resultsTitleGap : 0;
    const pages = [{ tables: [], end: 160.3 + titleGap, showResultsTitle: true }];
    const nextPage = () => pages.push({ tables: [], end: 146.1, showResultsTitle: false });
    for (const [index, table] of tables.entries()) {
      const rows = table.rows.length ? table.rows : [Array(table.headers.length).fill('')];
      const headingHeight = table.heading ? (table.heading.includes('\n') ? 40 : 17) + table.headingGaps.reduce((sum, gap) => sum + gap, 0) : 0;
      const headerHeight = (table.heights?.[0] || 890) / 20;
      const rowHeights = rows.map((_, index) => (table.heights?.[index + 1] || table.heights?.[1] || 432) / 20);
      const rowsHeight = rowHeights.reduce((sum, height) => sum + height, 0);
      if (headingHeight + headerHeight + rowsHeight > 635) return pagesFromTables(tables, notesHeight);
      const sectionGap = table.topLeft ? 12 : 5;
      if (pageStarts.includes(index) || pages.at(-1).end + headingHeight + headerHeight + rowsHeight + sectionGap > 800) nextPage();
      const page = pages.at(-1);
      const headingY = page.end + (page.tables.length ? sectionGap : 0);
      const headerY = headingY + headingHeight;
      page.tables.push({ ...table, headingY, headerY, headerHeight, rowHeights, rows, images: undefined });
      page.end = headerY + headerHeight + rowsHeight;
      for (const line of table.images || []) {
        const figureHeight = Math.max(...line.map(image => image[2] / 20)) + 3;
        const gap = pages.at(-1).tables.at(-1)?.headers ? resultFigureGap : 0;
        const fits = pages.at(-1).end + gap + figureHeight <= 800;
        if (!fits) nextPage();
        const figurePage = pages.at(-1);
        const imageGap = fits ? gap : 0;
        figurePage.tables.push({ images: [line], imageY: figurePage.end + imageGap, imageGap });
        figurePage.end += imageGap + figureHeight;
      }
    }
    if (equipmentName === 'Martindale - 6' || pages.at(-1).end + 8 + notesHeight > 805) nextPage();
    return pages;
  }

  function pagesFromTables(resultTables, notesHeight, startY = 160.3) {
    const titleGap = resultTables[0]?.topLeft ? martindale9.resultsTitleGap : 0;
    const result = [{ tables: [], end: startY + titleGap }];
    for (const table of resultTables) {
      if (table.startOnNewPage && result.at(-1).tables.length) result.push({ tables: [], end: startY });
      const rows = table.rows.length ? table.rows : [Array(table.headers.length).fill('')];
      const headerHeight = table.heights ? table.heights[0] / 20 : 43;
      const rowHeight = table.heights ? table.heights[1] / 20 : 32;
      const rowHeights = rows.map(() => rowHeight);
      if (table.compactLabels) {
        for (const [index, row] of rows.entries()) {
          const col = table.groupColumn;
          const span = cellSpan(table, index, col);
          if (!span) continue;
          const lineCount = String(row[col] || '').split('\n').flatMap(splitLabelTranslation).length;
          rowHeights.fill(Math.max(rowHeight, lineCount * 12 / span), index, index + span);
        }
      }
      const totalHeight = rowHeights.reduce((sum, height) => sum + height, 0);
      const headingLines = table.heading?.split('\n') || [];
      const headingHeight = headingLines.reduce((height, line) => height + (table.heights && line.startsWith('(*') ? 22 : 16), 0) +
        (table.headingGaps?.reduce((sum, gap) => sum + gap, 0) ?? (headingLines.length ? tableHeadingGap : 0));
      let index = 0;
      while (index < rows.length) {
        const page = result.at(-1);
        const extraBeforeHeading = page.tables.length ? table.extraTableGap || 0 : 0;
        const headingY = page.end + (page.tables.length ? 12 : 0) + extraBeforeHeading;
        const headerY = headingY + headingHeight;
        let end = index;
        let available = 790 - headerY - headerHeight;
        while (end < rows.length && rowHeights[end] <= available) {
          available -= rowHeights[end++];
        }
        const fitsOnFreshPage = totalHeight <= 790 - startY - headingHeight - headerHeight;
        if (end === index || (table.heights && page.tables.length && fitsOnFreshPage && end < rows.length)) {
          result.push({ tables: [], end: startY });
          continue;
        }
        const capacityEnd = end;
        while (end > index && end < rows.length && cellSpan(table, end, table.groupColumn) === 0) end--;
        if (rows[end - 1]?.section && end > index + 1) end--;
        if (index === end && page.tables.length) {
          result.push({ tables: [], end: startY });
          continue;
        }
        const chunk = rows.slice(index, end > index ? end : capacityEnd);
        const chunkHeights = rowHeights.slice(index, index + chunk.length);
        page.end = headerY + headerHeight + chunkHeights.reduce((sum, height) => sum + height, 0);
        page.tables.push({ ...table, rows: chunk, groupKeys: table.groupKeys?.slice(index, index + chunk.length),
          headerY, headingY, headingHeight, extraBeforeHeading, headerHeight, rowHeight, rowHeights: chunkHeights, images: undefined });
        index += chunk.length;
      }
      for (const line of table.images || []) {
        const imageHeight = Math.max(...line.map(image => image[2] / 20)) + 4;
        const gap = result.at(-1).tables.at(-1)?.headers ? resultFigureGap : 0;
        const fits = result.at(-1).end + gap + imageHeight <= 790;
        if (!fits) result.push({ tables: [], end: 160.3 });
        const page = result.at(-1);
        const imageGap = fits ? gap : 0;
        page.tables.push({ images: [line], imageY: page.end + imageGap, imageGap });
        page.end += imageGap + imageHeight;
      }
    }
    if (result.at(-1).end + 8 + notesHeight > 810) result.push({ tables: [], end: 152.3 });
    return result;
  }

  function ovenPositions(table) {
    const order = table.positionOrder;
    return Array.isArray(order) && order.length === 9 && new Set(order).size === 9 &&
      order.every(pos => Number.isInteger(pos) && pos >= 0 && pos < 9)
      ? order : Array.from({ length: 9 }, (_, pos) => pos);
  }

  function ovenGroups(oven, points) {
    const records = points.map(read);
    return oven.tables.map((table, index) => {
      const rows = Array.from({ length: 9 }, (_, position) => records[index * 9 + position] || {});
      const positions = ovenPositions(table);
      const references = rows.map((row, position) => {
        const average = number(table.avg?.[positions[position]]);
        return Number.isFinite(average) ? average : number(row.refValue);
      });
      const indication = number(table.setPoint);
      const correction = references.every(Number.isFinite) && Number.isFinite(indication)
        ? references.reduce((sum, value) => sum + value, 0) / 9 - indication : NaN;
      return { table, rows, references, indication, correction, positions };
    });
  }

  // Oven cells use a dot decimal separator with one decimal for temperature values.
  function ovenNumber(value) {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? (Math.round(value * 10) / 10).toFixed(1) : '';
    }
    const text = String(value ?? '').trim();
    if (!text) return '';
    const plain = text.replace(/\s+/g, '');
    if (!/^[-+]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(plain)) return text;
    return (Math.round(number(plain) * 10) / 10).toFixed(1);
  }

  // Free text cells (tolerance, uncertainty, conclusion) keep their digits, comma to dot.
  const ovenText = value => String(value ?? '').trim().replace(/(\d),(\d)/g, '$1.$2');

  function ovenTable(oven, points) {
    const groups = ovenGroups(oven, points);
    return {
      headers: [
        ['Điểm đặt', 'Setting point', '(°C)'],
        ['Giá trị chỉ thị', 'Indication Value', '(°C)'],
        ['Vị trí đo', 'Measuring Pos.'],
        ['Giá trị chuẩn', 'Reference Value', '(°C)'],
        ['Số hiệu chính', 'Correction', '(°C)'],
        ['Độ đồng đều', 'Gradient', '(°C)'],
        ['Độ ổn định', 'Fluctuation', '(°C)'],
        ['Độ KĐBĐ', 'Uncertainty', '(°C)'],
        ['Dung sai', 'Tolerance', '(°C)'],
        ['Sự phù hợp', 'Conformity']
      ],
      weights: [9, 10, 7, 11, 11, 10, 10, 11, 11, 10],
      // Header height fits the three label lines; body rows match the printed form.
      heights: [1100, 298],
      headerFill: 'F2F2F2',
      boldLastColumn: true,
      groupColumn: 0,
      // Every shared column is merged over the nine measuring positions of one set point.
      groupColumns: [1, 4, 5, 6, 7, 8, 9],
      groupKeys: groups.flatMap((_, index) => Array.from({ length: 9 }, () => String(index))),
      rows: groups.flatMap(group => group.rows.map((row, index) => [
        ovenNumber(group.table.setPoint), ovenNumber(group.indication), String(group.positions[index] + 1),
        ovenNumber(group.references[index]), ovenNumber(group.correction),
        ovenNumber(group.table.gradient), ovenNumber(group.table.fluctuation),
        ovenText(row.unc), ovenText(row.tol), ovenText(row.conf)
      ]))
    };
  }

  function isBalanceInstrument(...names) {
    return names.some(name => /^(?:eq-000037|(?:(?:electronic|digital|analytical|precision) )?balance|can(?: dien tu| phan tich| ky thuat)?)$/i
      .test(String(name || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')));
  }

  const balanceCertificateDefaults = {
    INSTRUMENT_NAME: 'Cân phân tích',
    INSTRUMENT_NAME_EN: 'Analytical Balance',
    MANUFACTURER: 'Labtex',
    MODEL: 'LBT M6',
    SERIAL_NUMBER: 'TM092026',
    EQUIPMENT_ID: 'QV0388113',
    PROCEDURE: 'LAB-M-02:2023',
    REF_STANDARD: '--',
    TEMP_ENV: '[22 ± 1] °C',
    HUMI_ENV: '[65 ± 1] %RH'
  };

  function applyBalanceCertificateDefaults(cert, ...names) {
    if (!isBalanceInstrument(...names, cert.EQUIPMENT_ID, cert.INSTRUMENT_NAME, cert.INSTRUMENT_NAME_EN)) return cert;
    const result = { ...cert };
    const legacy = {
      INSTRUMENT_NAME: 'Cân điện tử', INSTRUMENT_NAME_EN: 'Electronic Balance',
      EQUIPMENT_ID: 'EQ-000037', REF_STANDARD: 'OIML R76'
    };
    for (const [field, fallback] of Object.entries(balanceCertificateDefaults)) {
      const value = String(result[field] ?? '').trim();
      const values = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      if (!value || /^(null|undefined|[-–—]+)$/i.test(value) ||
          values.every(line => line.toLowerCase() === legacy[field]?.toLowerCase())) {
        result[field] = fallback;
      }
    }
    const matchesSample = /^LBT\s+M6$/i.test(String(result.MODEL).trim()) &&
      [result.SERIAL_NUMBER, result.EQUIPMENT_ID].some(value => /^(?:TM092026|QV0388113)$/i.test(String(value).trim()));
    if (matchesSample && /^Shinko$/i.test(String(result.MANUFACTURER).trim())) {
      result.MANUFACTURER = balanceCertificateDefaults.MANUFACTURER;
    }
    return result;
  }

  function balanceRangeValue(label, value) {
    return /^phạm vi đo(?:\s*\/\s*range)?$/i.test(label.trim()) && value
      ? value.replace(/\s+/g, '\u00a0') : '';
  }

  function uniqueBalanceSpecLines(lines) {
    const seen = new Set();
    return lines.map(line => {
      const key = line.trim().toLowerCase();
      if (seen.has(key)) return '';
      seen.add(key);
      return line;
    });
  }

  function balanceDecimals(division) {
    return String(division ?? '').match(/[.,](\d+)/)?.[1].length ?? 0;
  }

  function balanceNumber(value) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const number = Number(text.replace(',', '.'));
    return Number.isFinite(number) ? number : null;
  }

  function formatBalanceNumber(value, decimals) {
    const number = balanceNumber(value);
    if (number === null) return '';
    const factor = 10 ** decimals;
    return (Math.round(number * factor) / factor).toFixed(decimals);
  }

  function balanceIndicationHeaders(unit) {
    return [
      ['Mức cân', 'Load'], ['Giá trị hiển thị', 'Indication value'],
      ['Độ KĐBĐ', 'Uncertainty'], ['Số hiệu chính', 'Correction'],
      ['Dung sai', 'Tolerance'], ['Kết luận', 'Conclusion']
    ].map(([vi, en], index) => [vi, en, index < 5 ? `(${unit})` : '']);
  }

  function balanceIndicationRows(balance) {
    const decimals = balanceDecimals(balance.division);
    return (balance.indication || []).map((item, index) => {
      const load = balanceNumber(item.load);
      const indicated = balanceNumber(item.indicated);
      const correction = balanceNumber(item.correction) ??
        (load !== null && indicated !== null ? load - indicated : null);
      return [
        item.load ?? '',
        formatBalanceNumber(indicated, decimals),
        item.uncertainty ?? balance.uncertainties?.[index] ?? '',
        formatBalanceNumber(correction, decimals),
        item.tolerance ?? balance.tolerances?.[index] ?? '',
        item.conformity ?? ''
      ];
    });
  }

  function balanceReportLoad(value) {
    return String(value ?? '').trim().match(/^[+-]?\d+(?:[.,]\d+)?/)?.[0] ?? '';
  }

  const isF1WeightSetName = name => /^F1\s+Standard\s+Weight\s+Set$/i.test(String(name ?? '').trim());

  function isScorchTester(...names) {
    return names.some(name => /^(?:EQ-000034|Scorch and Sub(?:limation|milation) Tester)$/i.test(String(name ?? '').trim()));
  }

  function isHeatPress(...names) {
    return names.some(name => /^(?:EQ-000035|Heat press(?: machine)?|Máy ép nhiệt)$/i.test(String(name ?? '').trim()));
  }

  return { ovenPositions, singleRange, scaleConclusion, extraResultTableGap, fabricInspectionConclusion, shrinkageTableName, shrinkageHiddenTable, shrinkageCustomTable, isShrinkageLayoutPoint, configureShrinkageTables, shrinkageConclusion, lightboxSpecParameters, lightboxSpecSourceLines, restoreLightboxPoints, lightboxSelectedSources, lightboxSpecification, lightboxSourceSuggestions, lightboxSourceName, lightboxConclusion, isHeatPress, isScorchTester, isF1WeightSetName, applyBalanceCertificateDefaults, balanceDecimals, balanceNumber, formatBalanceNumber, balanceIndicationHeaders, balanceIndicationRows, balanceReportLoad, isBalanceInstrument, balanceRangeValue, uniqueBalanceSpecLines, isPhMeter, phMeterResultsProfile, washCupTemplates, isColorFastnessWasher, washCupVolume, washCupKey, applyWashCupTemplate, averageReadings, averageReportPoints, isHeatingRateLabel, isMieleWasher, mieleWasherName, mieleWasherReference, withMieleWasherReferences, isWascator, withWascatorPoints, hydrostaticHiddenColumn, hydrostaticSection, hydrostaticSectionName, hydrostaticColumnKey, configureHydrostaticTables, isHydrostaticLayoutPoint, hydrostaticHiddenTable, hydrostaticCustomTable, isHydrostaticTester, normalizeReferenceStandard, hydraulicName, hydraulicProfile, isHydraulicTester, hydraulicDiameterLabel, newHydraulicPoint, withHydraulicExtraParameters, mullenResultsProfile, isMullenTester, isMullenPressure, isMullenFoil, pressureError, tearingProfile, isTearingTester, pullForce, forceUnits, forceGroup, forceUnit, isPullForce, isTensileTable, randomTumbleName, randomTumbleSpecLines, nextCalibrationDate, isIciPillingAndSnaggingTester, isBs8479SnaggingTestBox, hasSnagpodDiagrams, hideSnaggingCalibrationPoints, martindale9, isMartindale9, lissajousLabel, templateParameterName, jis, withJisHammer, normalizeBilingualRange, keepCelsiusWithValue, isCelsiusMeasurement, splitRangeLabel, isEnglishLabel, splitLabelTranslation, labelRuns, hasSpecResolution, profile, normalizeSpecRange, parameter, readTables, prepareRows, scaleRows, catalogRows, annotationText, defaultRows, columnValue, headers, tables, martindaleTables, martindalePages, pages, pagesFromTables, cellSpan, ovenGroups, ovenTable, ovenNumber, filterBySpecRange, tableHeadingGap };
})();

if (typeof module !== 'undefined') module.exports = measurementReport;
