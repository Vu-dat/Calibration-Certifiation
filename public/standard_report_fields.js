'use strict';

const standardReportFields = (() => {
  // Section 15 rows transcribed from the equipment Word templates, in source order.
  const referenceStandards = [
    [["Crocking meter","Manual Crocking Meter","EQ-000002","Máy thử bền màu ma sát","Máy Crocking Meter"], []],
    [["Auto Crocking Meter","EQ-000003","Máy thử bền màu ma sát - Tự động","Máy thử bền màu ma sát tự động"], []],
    [["Random Tumble Pilling Tester - 4","EQ-000010","Thiết bị thử nghiệm xù lông ASTM D3512","Random Tumble Pilling Tester"], [
      ["Digital Calipers","LAB-CALIPER.01","","",""],
      ["Tachometer","LAB-TACHO.01","","",""],
      ["Pressure Meter","LAB-PRESSURE.01","","",""],
      ["Stopwatch","LAB-TIME-01","","",""]
    ]],
    [["ICI Pilling and Snagging Tester","EQ-000006","Thiết bị thử nghiệm xù lồng và xước móc"], [
      ["Tachometer","LAB-TACHO.01","","",""]
    ]],
    [["Snagging box","EQ-000009","Hộp thử nghiệm xù lông","ICI Pilling Box"], [
      ["Calipers","LAB-CALIPER.01","","",""]
    ]],
    [["BS 8479 Snagging Test Box","EQ-000015","Hộp thử nghiệm xước móc BS 8479"], [
      ["Calipers","LAB-CALIPER.01","","",""],
      ["Angle meter","LAB-ANGLE.01","","",""]
    ]],
    [["Tensile Strength Tester","EQ-000011","Thiết bị thử độ bền kéo đứt"], [
      ["Loadcell & Indicator","LAB-FORCE.01","","QUATEST III","2026-10-31"],
      ["Linear Scale","LAB-LINEAR.01","","QUATEST III","2026-09-08"],
      ["Stopwatch","LAB-TIMER.01","","QUATEST III","2026-09-08"]
    ]],
    [["Tearing Tester","EQ-000016","Thiết bị thử độ bền xé rách","Tearing Strength Tester"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","","QUATEST III","2026-09-08"]
    ]],
    [["Pneumatic Bursting Strength Tester","EQ-000017","Máy thử độ bền đánh thủng – Dạng khí nén"], [
      ["Pressure meter","LAB-PRESSURE.01","","",""],
      ["Stopwatch","LAB-TIMER.02","","",""],
      ["Calipers","LAB-CALIPES.01","","",""],
      ["Distension Gage","LAB-DIS.01","","",""]
    ]],
    [["Hydraulic Bursting Strength Tester","EQ-000018","Máy thử độ bền đánh thủng – Dạng thuỷ lực"], [
      ["Pressure meter","LAB-PRESSURE.01","","",""],
      ["Stopwatch","LAB-TIMER.02","","",""],
      ["Calipers","LAB-CALIPES.01","","",""],
      ["Distension Gage","LAB-DIS.01","","",""]
    ]],
    [["Mullen C Bursting Strength Tester","EQ-000019","Máy thử độ bền đánh thủng – Mullen C"], [
      ["Pressure meter","LAB-PRESSURE.01","","",""]
    ]],
    [["Hydrostatic Test Head","EQ-000020","Máy thử nghiệm độ chống thấm nước của vải","Hydrostatic Head Tester"], [
      ["Pressure meter","LAB-PRESSURE.01","","",""],
      ["Stopwatch","LAB-TIMER.02","","",""],
      ["Calipers","LAB-CALIPES.01","","",""]
    ]],
    [["Wascator","EQ-000021","Máy giặt tiêu chuân ISO 6330 - Wascator"], [
      ["Digital Tachometer","LAB-TACHO.01","","",""],
      ["Digital Thermometer","LAB-THERMO.01","","",""],
      ["Timer","LAB-TIME.01","","",""],
      ["Water Flow Meter","LAB-WATERFLOW.01","","",""]
    ]],
    [["AATCC Washing Machine","EQ-000022","Máy giặt tiêu chuẩn AATCC"], [
      ["Digital Tachometer","LAB-TACHO.01","","",""],
      ["Digital Thermometer","LAB-THERMO.01","","",""],
      ["Timer","LAB-TIME.01","","",""],
      ["Water Flow Meter","LAB-WATERFLOW.01","","",""]
    ]],
    [["Color Fastness to wash tester","EQ-000023","Thiết bị thử nghiệm độ bền màu giặt","Color fastness to wash tester"], [
      ["Digital Tachometer","LAB-TACHO.03","KT3-01161BDE5/2","QUATEST 3","2026-09-09"],
      ["Digital Thermometer","LAB-THERMO.03","KT3-02187BNH5/2","QUATEST 3","2026-09-10"],
      ["Stopwatch","LAB-TIME.01","KT3-01161BDE5/1","QUATEST 3","2027-02-06"]
    ]],
    [["Miele Washing Machine PWM 906","EQ-000024","Máy giặt lồng ngang Miele PWM 906","Front-load washing machine Miele PWM 906"], [
      ["Digital Tachometer","LAB-TACHO.03","KT3-01161BDE5/2","QUATEST 3","2026-09-09"],
      ["Digital Thermometer","LAB-THERMO.03","KT3-02187BNH5/2","QUATEST 3","2026-09-10"],
      ["Stopwatch","LAB-TIME.01","KT3-01161BDE5/1","QUATEST 3","2027-02-06"],
      ["Water Flow Meter","LAB-WATERFLOW.01","","",""]
    ]],
    [["ISO 6330 Tumble Dryer","EQ-000025","Máy sấy thử nghiệm tiêu chuẩn ISO 6330","ISO 6330 Precision Tumble Dryer"], [
      ["Digital Thermometer","LAB-THERMO.01","KT3-02187BNH5/2","QUATEST 3","2026-09-10"],
      ["Stopwatch","LAB-TIME.01","KT3-01161BDE5/1","QUATEST 3","2027-02-06"]
    ]],
    [["AATCC Tumble Dryer","EQ-000026","Máy sấy thử nghiệm tiêu chuẩn AATCC"], [
      ["Digital Thermometer","LAB-THERMO.01","KT3-02187BNH5/2","QUATEST 3","2026-09-10"],
      ["Stopwatch","LAB-TIME.01","KT3-01161BDE5/1","QUATEST 3","2027-02-06"],
      ["Tachometer","LAB-TACHO.01","","",""]
    ]],
    [["JIS Rubbing Tester","EQ-000005","Thiết bị thử nghiệm bền màu ma sát - JIS L08011"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","","QUATEST III","2026-09-08"],
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"]
    ]],
    [["Rotary Crocking Meter","EQ-000007","Máy thử bền màu ma sát xoay tròn","Rotary crocking meter"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","","QUATEST III","2026-09-08"]
    ]],
    [["Oven","EQ-000027","Tủ sấy"], [
      ["Temperature Logger","LAB-THERMO.07","","",""]
    ]],
    [["Temp_hump chamber","EQ-000028","Tủ kiểm soát nhiệt - độ độ ẩm","Temperature and humidity chamber"], [
      ["Temperature Logger","LAB-THERMO.07","","",""],
      ["Temp-Humidity 9CH","LAB-9HSENSORS.01","","",""]
    ]],
    [["Perspirometer with weight","EQ-000029","Thiết bị thử nghiệm bền màu mồ hôi (kèm quả cân)"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"]
    ]],
    [["Perspirometer - without weight","EQ-000030","Thiết bị thử nghiệm bền màu mồ hôi (không kèm quả cân)","Perspirometer without weight"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"]
    ]],
    [["Weight for Perspirometer","EQ-000031","Tải trọng cho thiết bị thử nghiệm bền màu mồ hôi","Weight for perspirometer"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"]
    ]],
    [["Loading weight","EQ-000032","Tải trọng"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"]
    ]],
    [["pH meter","EQ-000033","Máy đo pH"], [
      ["Standard pH Solution","LAB-PH.01","","",""]
    ]],
    [["Veslic Rubbing Tester","EQ-000004","Máy đo độ bền chà xát Veslic","Veslic Rub Fastness Tester"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","","QUATEST III","2026-09-08"],
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"]
    ]],
    [["Balance","EQ-000037","Cân điện tử","Electronic Balance"], [
      ["F1 Standard Weight Set","LAB-WEIGHTSET.01","","",""]
    ]],
    [["Scorch and Submilation Tester","EQ-000034","Thiết bị thử nghiệm bền màu cháy xém và thăng hoa","Scorch and Sublimation Tester"], [
      ["Digital Thermometer","LAB-THERMO.01","","",""],
      ["Timer","LAB-TIME.01","","",""]
    ]],
    [["Heat press","EQ-000035","Máy ép nhiệt","Heat press machine"], [
      ["Digital Thermometer","LAB-THERMO.01","","",""],
      ["Timer","LAB-TIME.01","","",""]
    ]],
    [["Fusion machine","EQ-000036","Máy ép keo"], [
      ["Digital Thermometer","LAB-THERMO.01","","",""],
      ["Tachometer","LAB-TACHO.01","","",""]
    ]],
    [["Fabric Inspection Machine","EQ-000038","Máy kiểm vải"], [
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"],
      ["Lightmeter","LAB-LIGHT.01","","",""]
    ]],
    [["Length Counter","EQ-000039","Đồng hồ đo chiều dài vải","Length counter"], [
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"]
    ]],
    [["Fabric Relaxing Machine","EQ-000040","Máy xả vải","Fabric relaxing machine"], [
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"]
    ]],
    [["Lightbox","EQ-000041","Tủ đèn so màu"], [
      ["Lightmeter","LAB-LIGHT.01","","QUATEST III","2026-09-08"]
    ]],
    [["Ruler","EQ-000042","Thước thẳng"], [
      ["Ruler Calibration Kit","LAB-LENGTH.02","","",""]
    ]],
    [["Calipers","EQ-000043","Thước kẹp điện tử","Digital Calipers"], [
      ["Gauge block grade 0","LAB-GBLOCK.01","KT3-01293BDD5/7","QUATEST III","2026-12-31"],
      ["Venier micrometer","LAB-PANME.01","KT3-01293BDD5/2","QUATEST III","2026-12-08"],
      ["Pin gauge set","LAB-PINSET.01","TSG-0-554094","TECHMASTER","2026-12-08"]
    ]],
    [["Sample Cutter","EQ-000044","Dao cắt mẫu định lượng GSM"], [
      ["Digital Calipers","LAB-CALIPER.01","KT3-01293BDD5/1","QUATEST III","2027-09-08"]
    ]],
    [["Leather Softness Tester","EQ-000045","Máy thử độ mềm của da","Leather softness tester"], [
      ["Digital Balance","LAB-BALANCE.01","170630023","TECHMASTER","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","KT3-01293BDD5/1","QUATEST III","2027-09-08"],
      ["Gauge Block","LAB-BLOCK.01","KT3-01293BDD5/7","QUATEST III","2027-09-08"]
    ]],
    [["Shrinkage Template and Scale","EQ-000046","Bảng đánh dấu mẫu và thước đo độ co","Shrinkage template and scale"], [
      ["Digital Calipers","LAB-CALIPER.01","KT3-01293BDD5/1","QUATEST III","2027-09-08"]
    ]],
    [["Martindale - 3","EQ-000012","Martindale"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","","QUATEST III","2026-09-08"],
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"]
    ]],
    [["Martindale - 6","EQ-000013","Martindale"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","","QUATEST III","2026-09-08"],
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"]
    ]],
    [["Martindale - 9","EQ-000014","Martindale"], [
      ["Digital Balance","LAB-BALANCE.01","","QUATEST III","2026-10-31"],
      ["Digital Calipers","LAB-CALIPER.01","","QUATEST III","2026-09-08"],
      ["Tachometer","LAB-TACHO.01","","QUATEST III","2026-09-08"]
    ]],
    [["Random Tumble Pilling Tester - 2","EQ-000008","Thiết bị thử nghiệm xù lông ASTM D3512","Random Tumble Pilling Tester"], [
      ["Digital Calipers","LAB-CALIPER.01","","",""],
      ["Tachometer","LAB-TACHO.01","","",""],
      ["Pressure Meter","LAB-PRESSURE.01","","",""],
      ["Stopwatch","LAB-TIME-01","","",""]
    ]]
  ];
  const normalizeName = value => String(value || '').trim().toLowerCase();
  const referenceByName = new Map(referenceStandards.flatMap(([names, rows]) =>
    names.map(name => [normalizeName(name), rows])));
  const referenceRows = names => names.map(name => referenceByName.get(normalizeName(name))).find(Boolean);
  const normalizeCode = value => String(value || '').trim().toUpperCase()
    .replace(/^LAB-TIME[.-](\d+)$/, 'LAB-TIMER.$1')
    .replace(/^LAB-CALIPES\./, 'LAB-CALIPER.');

  function standardDueDate(val) {
    const date = String(val || '').trim().split('T')[0];
    return /^(?:1900|0000)(?:[-./]|$)|(?:^|[-./])(?:1900|0000)$/.test(date) ? '' : date;
  }

  function displayStandardDueDate(val) {
    return standardDueDate(val).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3.$2.$1');
  }

  function clockStandardEntry(row = {}, fallbackId = '') {
    return {
      name: row.NAME || row.name || '',
      id: String(row.ID || row.id || row.EQUIPMENT_ID || fallbackId).trim(),
      certNo: row.GCN || row.gcn || row.STD_CERT_NO || row.certNo || '',
      trace: String(row.LINK || row.link || row.lienKet || '').trim().replace(/^QUATEST 3$/i, 'QUATEST III'),
      due: standardDueDate(row.VALIDITY || row.validity || row.NEXT_DUE || row.next_due)
    };
  }

  function crockingStandardIds(names) {
    names = names
      .map(name => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd')
        .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
    if (names.some(name => /\bjis\b/.test(name))) return [];
    const auto = names.some(name => /^(?:auto crocking meter|may thu ben mau ma sat tu dong)$/.test(name));
    const manualOrRotary = names.some(name => /^(?:(?:manual |rotary )?crocking meter|may crocking meter|may thu ben mau ma sat(?: xoay tron)?)$/.test(name));
    if (!auto && !manualOrRotary) return [];
    const ids = ['LAB-BALANCE.01', 'LAB-CALIPER.01'];
    if (auto) ids.push('LAB-TACHO.01');
    return ids;
  }

  function resolveStandards({ names, templateIds = [], saved = [], catalog = [], instrumentIds = [] }) {
    const source = referenceRows(names);
    if (source) {
      return source.map(([name, id, certNo, trace, due]) => {
        const row = saved.find(item => normalizeCode(item.EQ_CODE || item.eq_code || item.id) === normalizeCode(id));
        return {
          name, id,
          certNo: certNo || standardCertificateNumber(row?.STD_CERT_NO || row?.std_cert_no || row?.certNo, ...instrumentIds),
          trace: trace || String(row?.LINK || row?.link || row?.trace || '').trim(),
          due: due || standardDueDate(row?.VALIDITY || row?.validity || row?.due)
        };
      });
    }

    const findClock = id => {
      const code = String(id).trim().toUpperCase();
      return code && catalog.find(row => [row.ID, row.id, row.EQUIPMENT_ID, row.KEY_FIELD, row.key_field]
        .some(value => String(value || '').trim().toUpperCase() === code));
    };
    const previous = saved.map(row => {
      const id = String(row.EQ_CODE || row.eq_code || row.id || '').trim();
      const clock = findClock(id);
      const live = clockStandardEntry(clock, id);
      let savedCert = String(row.STD_CERT_NO || row.std_cert_no || row.certNo || '').trim();
      const savedTrace = String(row.LINK || row.link || row.trace || '').trim();
      const manufacturer = String(clock?.MANUFACTURER || clock?.manufacturer || '').trim();
      const due = standardDueDate(row.VALIDITY || row.validity || row.due);
      const legacyBalance = id.toUpperCase() === 'LAB-BALANCE.01' && due === '2026-10-31' && live.trace === 'QUATEST III';
      if (legacyBalance && savedCert === '170630023') savedCert = '';
      return {
        name: row.EQ_NAME || row.eq_name || row.name || live.name,
        id,
        certNo: standardCertificateNumber(savedCert, ...instrumentIds) || live.certNo,
        trace: (savedTrace && !(legacyBalance && /^TECHMASTER$/i.test(savedTrace)) && savedTrace.toLowerCase() !== manufacturer.toLowerCase() &&
          !/^(?:mitutoyo|labex|thb|tenmars)$/i.test(savedTrace) ? savedTrace.replace(/^QUATEST 3$/i, 'QUATEST III') : '') || live.trace,
        due: due || live.due
      };
    });

    const ids = templateIds.length ? [] : crockingStandardIds(names);
    if (ids.length) {
      return ids.map(id => {
        const alternate = id === ids[0] ? id : id.replace(/01$/, '02');
        const row = previous.find(item => [id, alternate].includes(String(item.id).toUpperCase()));
        const configuredId = templateIds.find(value => [id, alternate].includes(String(value).toUpperCase()));
        const primary = clockStandardEntry(findClock(configuredId || id), configuredId || id);
        const backupId = String(configuredId).toUpperCase() === alternate ? id : alternate;
        const backup = clockStandardEntry(findClock(backupId), backupId);
        const selectedId = row?.id || (primary.due || !backup.due ? primary.id : backup.id);
        const live = clockStandardEntry(findClock(selectedId), selectedId);
        return row ? { ...row, name: live.name || row.name } : live;
      });
    }

    if (previous.length) return previous.slice(0, 5);
    return templateIds.slice(0, 5).map(id => clockStandardEntry(findClock(id), id));
  }

  function standardCertificateNumber(value, ...instrumentIds) {
    const number = String(value || '').trim();
    return instrumentIds.some(id => String(id || '').trim().toLowerCase() === number.toLowerCase()) ? '' : number;
  }

  async function resolveStoredStandards(cert, saved, loadClock, equipmentName = '', certificateNumber = '', configured = '') {
    const names = [equipmentName, cert.INSTRUMENT_NAME_EN, cert.INSTRUMENT_NAME, cert.EQUIPMENT_ID];
    let templateIds;
    try {
      templateIds = Array.isArray(configured) ? configured : JSON.parse(configured || '[]');
    } catch {
      templateIds = String(configured).split(/[\s,;]+/).filter(Boolean);
    }
    if (!Array.isArray(templateIds)) templateIds = [];
    const source = referenceRows(names);
    if (!source && !templateIds.length && !crockingStandardIds(names).length) return saved;
    return resolveStandards({
      names, saved, templateIds, catalog: source ? [] : await loadClock(),
      instrumentIds: [cert.CERT_NO, cert.EQUIPMENT_ID, certificateNumber]
    }).map(row => ({
      CERT_NO: cert.CERT_NO,
      EQ_CODE: row.id,
      EQ_NAME: row.name,
      STD_CERT_NO: row.certNo,
      LINK: row.trace,
      VALIDITY: row.due
    }));
  }

  return {
    standardDueDate, displayStandardDueDate, standardCertificateNumber, clockStandardEntry, resolveStandards, resolveStoredStandards
  };
})();

if (typeof module !== 'undefined') module.exports = standardReportFields;
