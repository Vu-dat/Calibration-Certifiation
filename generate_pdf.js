'use strict';
const path = require('path');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const fs = require('fs');
const { Writable } = require('stream');

const db = require('./db');
const measurementReport = require('./public/measurement_report');
const chamberReport = require('./public/chamber_report');
const { resolveEquipmentReportProfile } = require('./equipment_report_profile_defaults');
const { createTearingTable, tearingGrid } = require('./tearing_results');
const { createMullenResults } = require('./mullen_results');
const { signatureWidths, signatureClearance, signatureTopGap } = require('./signature_layout');
const { displayStandardDueDate, resolveStoredStandards } = require('./public/standard_report_fields');

async function g(query, params) {
  g._idx = 0;
  const pgQuery = query.replace(/\?/g, () => `$${++g._idx}`);
  const rows = await db.unsafe(pgQuery, params);
  return rows[0] || null;
}
async function a(query, params) {
  a._idx = 0;
  const pgQuery = query.replace(/\?/g, () => `$${++a._idx}`);
  return await db.unsafe(pgQuery, params);
}

const certNo = process.argv[2];
const downloadUrl = process.argv[3] || '';
const equipmentName = process.argv[4] || '';
const BD = process.cwd();

// ── FONTS ────────────────────────────────────────────────────────────
const fpr = [path.join(BD, 'fonts', 'arial.ttf'), 'C:/Windows/Fonts/arial.ttf'];
const fpb = [path.join(BD, 'fonts', 'arialbd.ttf'), 'C:/Windows/Fonts/arialbd.ttf'];
const fpi = [path.join(BD, 'fonts', 'ariali.ttf'), 'C:/Windows/Fonts/ariali.ttf'];
const fpbi = [path.join(BD, 'fonts', 'arialbi.ttf'), 'C:/Windows/Fonts/arialbi.ttf'];
const ftr = [path.join(BD, 'fonts', 'times.ttf'), 'C:/Windows/Fonts/times.ttf'];
const fti = [path.join(BD, 'fonts', 'timesi.ttf'), 'C:/Windows/Fonts/timesi.ttf'];

function ff(ps) { for (var i = 0; i < ps.length; i++) { try { if (fs.existsSync(ps[i])) return ps[i]; } catch(e) {} } return null; }
var FR = ff(fpr), FB = ff(fpb), FI = ff(fpi), FBI = ff(fpbi), TR = ff(ftr), TI = ff(fti);
var FNR = 'AR', FNB = 'AB', FNI = 'AI', FNBI = 'ABI', FTR = 'TR', FTI = 'TI';

// Cache TTF Font Buffers directly in RAM so PDFKit does zero disk I/O on font registration!
function rfb(p) { try { return p ? fs.readFileSync(p) : null; } catch(e) { return null; } }
var FR_BUF = rfb(FR), FB_BUF = rfb(FB), FI_BUF = rfb(FI), FBI_BUF = rfb(FBI), TR_BUF = rfb(TR), TI_BUF = rfb(TI);

function sf(doc, b, ital, font) {
  if (b === undefined) b = false;
  if (ital === undefined) ital = false;
  if (font === 'TIMES') {
    if (ital && TI) { try { doc.font(FNI); doc.font(FTI); } catch(e) { doc.font('Times-Italic'); } }
    else if (TR) { try { doc.font(FTR); } catch(e) { doc.font('Times-Roman'); } }
    return;
  }
  if (b && ital && FBI) { try { doc.font(FNBI); } catch(e) { doc.font('Helvetica-BoldOblique'); } }
  else if (ital && FI) { try { doc.font(FNI); } catch(e) { doc.font('Helvetica-Oblique'); } }
  else if (b && FB) { try { doc.font(FNB); } catch(e) { doc.font('Helvetica-Bold'); } }
  else if (FR) { try { doc.font(FNR); } catch(e) { doc.font('Helvetica'); } }
  else { doc.font(b ? 'Helvetica-Bold' : 'Helvetica'); }
}

function normalizeDegree(str) {
  if (!str) return '';
  return String(str)
    .replace(/\u00BA/g, '°')
    .replace(/\u02DA/g, '°')
    .replace(/\u00B0/g, '°');
}

function drawTextWithDegree(doc, text, x, y, options) {
  text = normalizeDegree(text);
  if (typeof text !== 'string' || !text.includes('°')) {
    if (x !== undefined && y !== undefined) {
      doc.text(text, x, y, options);
    } else {
      doc.text(text, options);
    }
    return;
  }

  const originalFont = doc._font;
  const originalFontName = originalFont ? originalFont.name : 'Helvetica';
  
  const parts = text.split('°');

  if (options && options.align === 'center' && options.width !== undefined && x !== undefined) {
    const originalSize = doc._fontSize;
    let totalW = 0;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] !== '') {
        doc.font(originalFontName).fontSize(originalSize);
        totalW += doc.widthOfString(parts[i]);
      }
      if (i < parts.length - 1) {
        let hFont = 'Helvetica';
        if (originalFontName === 'AB' || originalFontName === 'Helvetica-Bold' || originalFontName === 'ABI' || originalFontName === 'Helvetica-BoldOblique') {
          hFont = 'Helvetica-Bold';
        } else if (originalFontName === 'AI' || originalFontName === 'Helvetica-Oblique') {
          hFont = 'Helvetica-Oblique';
        }
        doc.font(hFont).fontSize(originalSize);
        totalW += doc.widthOfString('°');
      }
    }
    x = x + (options.width - totalW) / 2;
    options = { ...options };
    delete options.width;
    delete options.align;
  }
  
  for (let i = 0; i < parts.length; i++) {
    const isLast = (i === parts.length - 1);
    
    if (parts[i] !== '') {
      doc.font(originalFontName);
      if (x !== undefined && y !== undefined) {
        doc.text(parts[i], x, y, { ...options, continued: !isLast });
        x = undefined;
        y = undefined;
      } else {
        doc.text(parts[i], { ...options, continued: !isLast });
      }
    }
    
    if (!isLast) {
      let hFont = 'Helvetica';
      if (originalFontName === 'AB' || originalFontName === 'Helvetica-Bold' || originalFontName === 'ABI' || originalFontName === 'Helvetica-BoldOblique') {
        hFont = 'Helvetica-Bold';
      } else if (originalFontName === 'AI' || originalFontName === 'Helvetica-Oblique') {
        hFont = 'Helvetica-Oblique';
      }
      
      doc.font(hFont);
      const nextPartEmpty = (parts[i + 1] === '');
      if (x !== undefined && y !== undefined) {
        doc.text('°', x, y, { ...options, continued: !nextPartEmpty });
        x = undefined;
        y = undefined;
      } else {
        doc.text('°', { ...options, continued: !nextPartEmpty });
      }
    }
  }
}

function drawCell(doc, text, x, y, colWidth, rowH, align = 'center') {
  if (!text) return;
  const normalized = normalizeDegree(text);
  const originalSize = doc._fontSize || 10;
  
  let size = originalSize;
  while (size >= 5) {
    doc.fontSize(size);
    const w = doc.widthOfString(normalized);
    if (w <= colWidth) {
      break;
    }
    size -= 0.5;
  }
  
  doc.fontSize(size);
  const textHeight = doc.heightOfString(normalized, { width: colWidth, lineGap: 0 });
  const drawY = y + (rowH - textHeight) / 2;
  
  drawTextWithDegree(doc, normalized, x, drawY, { width: colWidth, align, lineGap: 0 });
  doc.fontSize(originalSize);
}

function pd(d) { if (!d || /^(1900|0000)/.test(String(d).trim())) return ''; var p = d.split('-'); return p.length === 3 ? p[2]+'/'+p[1]+'/'+p[0] : d; }

function toUpperKeys(obj) {
    if (!obj) return null;
    if (Array.isArray(obj)) {
        if (obj.length === 0) return [];
        if (typeof obj[0] === 'object' || Array.isArray(obj[0])) return obj.map(toUpperKeys);
    }
    const result = {};
    for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key) && isNaN(Number(key))) result[key.toUpperCase()] = obj[key];
    }
    return result;
}

var PW = 595.28, PH = 841.89;
var ML = 40, MR = 40, CW = PW - ML - MR;
var BCLR = '#000000';
var TC = '#008080';

var VN = {
  title1: "GIẤY CHỨNG NHẬN HIỆU CHUẨN – ĐO LƯỜNG",
  title2: "CERTIFICATE OF CALIBRATION – MEASUREMENT",
  certNo: "Số GCN/",
  certNoEn: "Certificate No: ",
  date: "Ngày cấp/",
  dateEn: "Date of issue: ",
  sec1: "1. Khách hàng: ", sec1En: "Customer ",
  sec2: "2. Tên thiết bị: ", sec2En: "Instrument ",
  sec3: "3. Nhà sản xuất: ", sec3En: "Manufacturer ",
  sec4: "4. Mã quản lý  ", sec4En: "ID ",
  sec5: "5. Kiểu: ", sec5En: "Model ",
  sec6: "6. Số sản xuất: ", sec6En: "Serial No. ",
  sec7: "7. Đặc trưng kĩ thuật", sec7En: "Specification",
  sec7Range: "Phạm vi đo:", sec7RangeEn: "Range",
  sec7Res: "Độ phân giải:", sec7ResEn: "Resolution",
  sec8: "8. Quy trình thực hiện", sec8En: "Procedure",
  sec9: "9. Tiêu chuẩn tham khảo", sec9En: "Reference Standard",
  sec11: "11. Nơi thực hiện: ", sec11En: "Place of Performance ",
  sec12: "12. Ngày thực hiện: ", sec12En: "Date of performance ",
  sec13: "13. Ngày thực hiện tiếp theo: ", sec13En: "Date of next performance ",
  sec14: "14. Điều kiện môi trường: ", sec14En: "Environment ",
  temp: "Nhiệt độ:", tempEn: "Temperature",
  humi: "Độ ẩm:", humiEn: "Humidity",
  sec15: "15. Chuẩn sử dụng /", sec15En: "Standards Used :",
  stdH: ["Tên thiết bị", "Số quản lý", "Số chứng nhận", "Liên kết chuẩn", "Hiệu lực"],
  stdHE: ["Name of Standard", "ID", "Certificate No.", "Traceable to", "Due date"],
  sigL: "PHỤ TRÁCH PHÒNG HIỆU CHUẨN", sigLEn: "HEAD OF CALIBRATION LAB.",
  sigR: "GIÁM ĐỐC", sigREn: "DIRECTOR",
  sec16: "16. Kết quả/", sec16En: "Results:",
  resH: ["Thông số", "Giá trị đo được", "ĐKĐBĐ", "Giá trị tham chiếu", "Dung sai", "Kết luận"],
  resHE: ["Parameter", "As found value", "Uncertainty", "Reference Value", "Tolerane", "Conslution"],
  note: "Ghi chú/ Note:",
  note1: "*        Đánh giá theo thông số kỹ thuật của nhà sản xuất/ Acepptance limit base on Manufactuter's specitifications.",
  note2: "*        Đánh giá theo yêu cầu kỹ thuật của khách hàng/ Acepptance limit base on Customer request.",
  sec17: "17. Thông tin khác/", sec17En: "Other information:",
  uncertTitle: "17.1 Độ không đảm bảo đo", uncertTitleEn: "/ Uncertainty:",
  uncertVN: "Độ không đảm bảo đo là độ không đảm bảo đo mở rộng được tính từ độ không đảm bảo đo chuẩn nhân với hệ số phủ k=2, phân bố chuẩn tương đương với 95% độ tin cậy/",
  uncertEN: "The reported expanded uncertainty of measurement is stated as the standard uncertainty multiplied by a coverage factor k=2, which for a normal distribution corresponds to a coverage probability of approximately 95%.",
  confTitle: "17.2. Công bố về sự phù hợp", confTitleEn: "/ Statements of conformity:",
  conf: ["+ A: Kết quả đo khi tính cả độ không đảm bảo đo nằm trong giới hạn cho phép của tiêu chuẩn đánh giá. | The measurement reported with expanded uncertainty is within tolerance of standards.",
         "+ B: Kết quả đo khi tính cả độ không đảm bảo đo hoàn toàn nằm ngoài giới hạn cho phép của tiêu chuẩn đánh giá. | The measurement reported with expanded uncertainty is out of tolerance of standards.",
         "+ C: Kết quả đo khi tính cả độ không đảm bảo đo có thể nằm ngoài giới hạn cho phép của tiêu chuẩn. Không có kết luận trong trường hợp này. | The measurement reported with expanded uncertainty may be out of tolerance of standards. There is no conclusion for this measurement.",
         "+ D: Tiêu chuẩn kỹ thuật không quy định dung sai của thông số đo. | There is no tolerance stated in technical standard and there is no conclusion for this measurement."],
  otherTitle: "17.3 Khác/", otherTitleEn: " Other:",
  otherVN: "Các thông số được đánh dấu (*) là không đạt công nhận ISO/IEC 17025",
  otherEN: "The characteristics marked with (*) are not accredited to comply with ISO/IEC 17025",
  otherVN2: "Các thông số đánh dấu (C) là kết quả hiệu chuẩn, các thông số đánh dấu (M) là kết quả đo thử nghiệm",
  otherEN2: "The characteristics marked with (C) are results of calibration, (M) are results of measurement",
  legal1: "Giấy chứng nhận này không được sao chép dưới bất kỳ hình thức nào nếu không có sự đồng ý bằng văn bản của LabMaster./",
  legal1En: " This form shall not be reproduced, without the expressed written consent of LabMaster.",
  legal2: "Phương tiện đo này không được để sử dụng định lượng hàng hóa, dịch vụ trong mua bán, thanh toán, đảm bảo an toàn, bảo vệ sức khỏe cộng đồng, bảo vệ môi trường, trong thanh tra, kiểm tra, giám định tư pháp và trong các hoạt động công vụ khác. Phương tiện đo này không được sử dụng trực tiếp để kiểm định phương tiện đo nhóm 2. ",
  legal2En: "This instrument do not used for quantifying goods, service in trading, payment, safety assurance, social heathcare, protecting the enviroment, inspection law and in other public service activities. This instrument shall not be used directly for the verification of group 2 instruments.",
  legal3: "Chứng chỉ cung cấp khả năng truy xuất nguồn gốc phép đo theo các tiêu chuẩn quốc gia được công nhận hoặc các phòng thí nghiệm tiêu chuẩn quốc gia được công nhận khác./",
  legal3En: "This certificate provides tracerbility of measurement to recognised national standards or orther national standards laboratories.",
  footer1: "www.labmaster.vn",
  footer2: "Textile – Footwear – Leather - Children product Safety Tester",
  page: "Trang/Page: "
};

// ── LAYOUT CONSTANTS (measured from reference) ────────────────────────
var LBL_X = 27.0;      // label left edge
var VAL_X = 133.6;     // value left edge
var R_LBL_X = 360.4;   // right column label
var CONTENT_R = 585.0; // right content edge

// ── DRAWING HELPERS ──────────────────────────────────────────────────
function drawBorder(doc) {
  doc.lineWidth(0.5).strokeColor('#000000');
  doc.rect(10, 10, 575.5, 822.2).stroke();
}

function drawH(doc, logo, cno, cdate, qr, pg) {
  // Draw page border first
  drawBorder(doc);
  
  // QR at top-right corner - matching reference DOCX (~48x47pt)
  if (qr) { try { doc.image(qr, PW - MR - 48, 18, {width:48,height:47}); } catch(e) {} }
  
  // Logo - matching reference DOCX (~106x37)
  if (logo) { try { doc.image(logo, ML, 18, {width:106,height:37}); } catch(e) {} }
  
  // ISO/IEC 17025:2017 - below logo in left column (matching reference: 10pt Arial)
  sf(doc, true); doc.fontSize(10).fillColor(BCLR);
  doc.text('ISO/IEC 17025:2017', ML, 58, {align:'left'});
  
  // Company info block - CENTER-aligned (matching reference DOCX)
  // Company name: 16pt Bold (matching reference sz=32 half-points)
  var isoY = 44;
  sf(doc, true); doc.fontSize(16).fillColor(BCLR);
  doc.text('LabMaster ST Co., Ltd', ML, isoY, {align:'center',width:CW});
  // Address: 9pt (matching reference sz=18 half-points)
  sf(doc, false, true); doc.fontSize(9).fillColor(BCLR);
  doc.text('No.17 street 179, Tang Nhon Phu ward, HCMC', ML, isoY+20, {align:'center',width:CW});
  // Email/Phone: 9pt
  doc.text('Email: sale@labmaster.vn / Phone: (+84) 938 088 239', ML, isoY+32, {align:'center',width:CW});
  
  // Title block - centered
  var ty = isoY + 48;
  sf(doc, true); doc.fontSize(14).fillColor(TC); doc.text(VN.title1, ML, ty, {align:'center',width:CW});
  sf(doc, false, true); doc.fontSize(12).fillColor(TC); doc.text(VN.title2, ML, ty+17, {align:'center',width:CW});
  // Cert No & Date - single line, centered
  var ciy = ty + 40;
  doc.fontSize(8).fillColor(BCLR);
  const certLine = [
    { text: VN.certNo }, { text: VN.certNoEn, italics: true },
    { text: (cno || '...........') + '    ' + VN.date },
    { text: VN.dateEn, italics: true }, { text: cdate || '............' }
  ];
  const certLineWidth = certLine.reduce((width, { text, italics }) => {
    sf(doc, false, italics);
    return width + doc.widthOfString(text);
  }, 0);
  let labelX = (PW - certLineWidth) / 2;
  for (const { text, italics } of certLine) {
    sf(doc, false, italics);
    doc.text(text, labelX, ciy, { lineBreak: false });
    labelX += doc.widthOfString(text);
  }
  return 146.0;
}

function drawFooter(doc, pg, totalPg) {
  // Footer line (measured: y=810.6, x 43.2-552.6, 0.5pt)
  doc.lineWidth(0.5).strokeColor('#000000');
  doc.moveTo(43.2, 810.6).lineTo(552.6, 810.6).stroke();
  // Footer text (Times italic, measured y=816.0-816.1)
  sf(doc, false, true, 'TIMES'); doc.fontSize(11).fillColor('#000000');
  doc.text(VN.footer1, 41.4, 816.0, {lineGap: 0});
  sf(doc, false, true, 'TIMES'); doc.fontSize(11).fillColor('#000000');
  doc.text(VN.footer2, 168.7, 816.1, {lineGap: 0});
  // Trang/Page: N/M - right aligned (ref: 'Trang/' 488.3, 'Page' 515.0, ': 1/2' 535.5)
  sf(doc, false, false, 'TIMES'); doc.fontSize(11);
  var t1 = 'Trang/', t2 = 'Page', t3 = ': ' + pg + '/' + totalPg;
  var w1 = doc.widthOfString(t1);
  sf(doc, false, true, 'TIMES'); doc.fontSize(11);
  var w2 = doc.widthOfString(t2);
  sf(doc, false, false, 'TIMES'); doc.fontSize(11);
  var w3 = doc.widthOfString(t3);
  var tot = w1 + w2 + w3;
  var px = 553.6 - tot;
  sf(doc, false, false, 'TIMES'); doc.fontSize(11);
  doc.text(t1, px, 816.1, {lineGap: 0});
  sf(doc, false, true, 'TIMES'); doc.fontSize(11);
  doc.text(t2, px + w1, 816.1, {lineGap: 0});
  sf(doc, false, false, 'TIMES'); doc.fontSize(11);
  doc.text(t3, px + w1 + w2, 816.1, {lineGap: 0});
}

const certificateBodyTop = 153;

function layoutPage1Body(doc, cert, pts, stds, accM, tpl, compactFirstPage, limit) {
  var name = (cert.CUSTOMER_NAME && cert.CUSTOMER_NAME !== 'null') ? cert.CUSTOMER_NAME : '';
  var addr = (cert.CUSTOMER_ADDRESS && cert.CUSTOMER_ADDRESS !== 'null') ? cert.CUSTOMER_ADDRESS : '';
  var inst = (cert.INSTRUMENT_NAME && cert.INSTRUMENT_NAME !== 'null') ? cert.INSTRUMENT_NAME : ((tpl && tpl.NAME_VI) ? tpl.NAME_VI : '');
  if (tpl && tpl.NAME === 'Auto Crocking Meter' && !/tự động|tu dong/i.test(inst)) inst += ' – Tự động';
  var instEn = (cert.INSTRUMENT_NAME_EN && cert.INSTRUMENT_NAME_EN !== 'null') ? cert.INSTRUMENT_NAME_EN : '';
  if (!instEn && tpl) {
    instEn = tpl.NAME_EN || tpl.name_en || (tpl.NAME ? tpl.NAME.replace(/^\d+\.\d*\s*/, '').trim() : '');
  }
  const martindaleName = [tpl?.NAME, instEn, inst].find(name => /^Martindale - [369]$/i.test(name || ''));
  if (martindaleName) inst = instEn = martindaleName;
  var manuf = (cert.MANUFACTURER && cert.MANUFACTURER !== 'null') ? cert.MANUFACTURER : '';
  var model = (cert.MODEL && cert.MODEL !== 'null' && cert.MODEL !== '') ? cert.MODEL : '';
  var eid = (cert.EQUIPMENT_ID && cert.EQUIPMENT_ID !== 'null') ? cert.EQUIPMENT_ID : '';
  var serial = (cert.SERIAL_NUMBER && cert.SERIAL_NUMBER !== 'null') ? cert.SERIAL_NUMBER : '';
  var calDate = cert.CAL_DATE ? pd(cert.CAL_DATE) : '';
  var reCal = pd(measurementReport.nextCalibrationDate(cert.CAL_DATE));
  var temp = (cert.TEMP_ENV && cert.TEMP_ENV !== 'null') ? cert.TEMP_ENV : '';
  var humi = (cert.HUMI_ENV && cert.HUMI_ENV !== 'null') ? cert.HUMI_ENV : '';
  var proc = (cert.PROCEDURE && cert.PROCEDURE !== 'null') ? cert.PROCEDURE : '';
  var refStd = (cert.REF_STANDARD && cert.REF_STANDARD !== 'null') ? cert.REF_STANDARD : '';

  const bodyTop = certificateBodyTop;
  const minGap = 4;
  const maxGap = compactFirstPage ? 27 : 29;
  const valueWidth = CONTENT_R - VAL_X;
  const rightValueX = 481.4;
  const [procedureX, referenceX] = specificationColumns(cert, tpl).positions.slice(-2);
  const leftLabelWidth = VAL_X - LBL_X - 5;
  const entry = (text, bold = false, italics = false, size) => ({ text, bold, italics, size });
  const labels = (vi, en) => [entry(vi), entry(en, false, true)];
  const nextDateLabels = [entry(VN.sec13.trim(), false, false, 10), entry(VN.sec13En, false, true)];
  const columns = (...cells) => (top, settings, render, place) => {
    const heights = cells.map(([x, width, lines]) => {
      return lines.reduce((height, { text, bold, italics, size }) => {
        sf(doc, bold, italics); doc.fontSize(size ?? settings.fontSize);
        return height + doc.heightOfString(String(text), { width, lineGap: 0 });
      }, 0);
    });
    top = place(top, Math.max(...heights));
    if (render) cells.forEach(([x, width, lines]) => {
      let y = top;
      for (const { text, bold, italics, size } of lines) {
        sf(doc, bold, italics); doc.fontSize(size ?? settings.fontSize).fillColor('#000000');
        const options = { width, lineGap: 0 };
        doc.text(String(text), x, y, options);
        y += doc.heightOfString(String(text), options);
      }
    });
    return top + Math.max(...heights);
  };
  const party = (label) => columns(
    [LBL_X, leftLabelWidth, label],
    [VAL_X, valueWidth, [entry(name, true), ...(addr ? [entry(addr, true)] : [])]]
  );
  const pair = (left, leftValue, right, rightValue, bold = false, rightX = rightValueX, rightLabelX = R_LBL_X) => columns(
    [LBL_X, leftLabelWidth, left],
    [VAL_X, rightLabelX - VAL_X - 5, [entry(leftValue, bold)]],
    [rightLabelX, rightX - rightLabelX - 5, right],
    [rightX, CONTENT_R - rightX, [entry(rightValue, bold)]]
  );
  const heatPress = measurementReport.isHeatPress(cert.EQUIPMENT_ID, tpl?.NAME, instEn);
  const wideDateLabels = measurementReport.isBalanceInstrument(cert.EQUIPMENT_ID, tpl?.NAME, inst, instEn)
    || measurementReport.isScorchTester(cert.EQUIPMENT_ID, tpl?.NAME, instEn);
  const blocks = [
    party(labels(VN.sec1, VN.sec1En)),
    columns([LBL_X, leftLabelWidth, labels(VN.sec2, VN.sec2En)],
      [VAL_X, valueWidth, [entry(inst, true), ...(instEn ? [entry(instEn, true, heatPress)] : [])]]),
    pair(labels(VN.sec3, VN.sec3En), manuf, labels(VN.sec5, VN.sec5En), model, false, referenceX, procedureX),
    pair(labels(VN.sec4, VN.sec4En), eid, labels(VN.sec6, VN.sec6En), serial, false, referenceX, procedureX),
    (top, settings, render, place) => drawSpecTable(doc, pts, proc, refStd, accM, tpl, cert, top, settings, render, place),
    party(labels(VN.sec11, 'Place of Performance')),
    columns(
      [LBL_X, wideDateLabels ? 113 : leftLabelWidth, labels(VN.sec12, VN.sec12En)],
      [wideDateLabels ? 145 : VAL_X, 150, [entry(calDate, true, false, 10)]],
      [R_LBL_X - 16, 178, nextDateLabels],
      [526.4, CONTENT_R - 526.4, [entry(reCal, true, false, 10)]]
    ),
    columns([LBL_X, leftLabelWidth, labels('14. Điều kiện môi trường:', VN.sec14En)],
      [VAL_X, 106, labels(VN.temp, VN.tempEn)], [246.8, 105, [entry(normalizeDegree(temp))]],
      [360.4, 88, labels(VN.humi, VN.humiEn)], [452.4, CONTENT_R - 452.4, [entry(humi)]]),
    (top, settings, render, place) => drawStandardsTable(doc, stds, top, settings, render, place, [tpl?.NAME, cert.EQUIPMENT_ID, cert.INSTRUMENT_NAME_EN].some(measurementReport.isMieleWasher), heatPress, [tpl?.NAME,cert.EQUIPMENT_ID,cert.INSTRUMENT_NAME_EN].some(v=>/^(?:EQ-000043|(?:Digital )?Calipers)$/i.test(v)))
  ];
  const noBreak = (y) => y;
  const measure = settings => blocks.reduce((height, block) => height + block(0, settings, false, noBreak), 0);
  const availableHeight = limit - bodyTop;
  let settings = { fontSize: 10, tablePad: 2 };
  let height = measure(settings);
  if (height + minGap * (blocks.length - 1) > availableHeight) {
    settings = { fontSize: 10, tablePad: 0 };
    height = measure(settings);
    for (const fontSize of [9.5, 9, 8.5]) {
      if (height + minGap * (blocks.length - 1) <= availableHeight) break;
      settings = { ...settings, fontSize };
      height = measure(settings);
    }
  }
  const fits = height + minGap * (blocks.length - 1) <= availableHeight;
  const gap = Math.max(minGap, Math.min(maxGap, (availableHeight - height) / (blocks.length - 1)));
  return {
    fits,
    flow(render, place) {
      return blocks.reduce((y, block, index) =>
        block(y + (index ? gap : 0), settings, render, place), bodyTop);
    }
  };
}

// Spec table (sections 7-9). Reference: single header line at y=303.9
// with '7. Đặc trưng kĩ thuật' (x=27), 'Phạm vi đo:' (x=127.9), 'Độ phân giải:' (x=275.3),
// '8. Quy trình thực hiện' (x=346.3), '9. Tiêu chuẩn tham khảo' (x=459.7)
// EN line at y=315.4: Spectification, Range, Resolution, Procedure, Reference Standard
// Bọc text thuần (không vẽ) — trả về mảng các dòng khớp chiều rộng cho trước
function splitLines(doc, text, width, size) {
  doc.fontSize(size || 7);
  var words = String(text || '').split(' ');
  var lines = [], cur = '';
  for (var i = 0; i < words.length; i++) {
    var t = cur ? cur + ' ' + words[i] : words[i];
    if (doc.widthOfString(t) > width && cur) { lines.push(cur); cur = words[i]; }
    else cur = t;
  }
  if (cur) lines.push(cur);
  if (!lines.length) lines = [''];
  return lines;
}

function drawSpecValue(doc, value, x, y, width, size, align = 'left') {
  const text = normalizeDegree(value);
  if (!measurementReport.isCelsiusMeasurement(text)) {
    doc.text(text, x, y, { width, align, lineGap: 0 });
    return;
  }
  const measured = doc.widthOfString(text);
  if (measured > width) doc.fontSize(size * width / measured);
  const offset = align === 'center' ? (width - doc.widthOfString(text)) / 2 : 0;
  doc.text(text, x + offset, y, { lineBreak: false });
  doc.fontSize(size);
}

function specificationColumns(cert, tpl) {
  const name = String(tpl?.NAME || cert?.INSTRUMENT_NAME || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const isLightbox = cert?.EQUIPMENT_ID === 'EQ-000041' || /^lightbox$/i.test(cert?.INSTRUMENT_NAME_EN || '')
    || name.includes('lightbox') || name.includes('tu den so mau');
  const resolution = cert?.SPEC_RANGE ? cert.SPEC_RESOLUTION : cert?.SPEC_RESOLUTION || tpl?.SPEC_RESOLUTION;
  const is5Col = !isLightbox && measurementReport.hasSpecResolution(resolution);
  const positions = is5Col ? [27, 132.65, 282.45, 348.7, 460.75]
    : isLightbox ? [27, 132.65, 233, 348.7, 457] : [27, 133.6, 330, 450];
  return { positions, is5Col, isLightbox };
}

function drawSpecTable(doc, pts, proc, refStd, accM, tpl, cert, top, settings, render, place) {
  const balance = measurementReport.isBalanceInstrument(cert?.EQUIPMENT_ID, tpl?.NAME, cert?.INSTRUMENT_NAME, cert?.INSTRUMENT_NAME_EN);
  const randomTumble = measurementReport.randomTumbleName(cert?.EQUIPMENT_ID, tpl?.NAME, cert?.INSTRUMENT_NAME, cert?.INSTRUMENT_NAME_EN);
  const specColumns = specificationColumns(cert, tpl);
  const { is5Col, isLightbox } = specColumns;
  // Lightbox section 7: column edges follow the Word sample (2132 / 2268 / 1985 / 2268 / 2551 twips).
  const SPEC_X = isLightbox ? [27, 133.2, 246.2, 345, 458] : specColumns.positions;
  if (isLightbox) {
    const linesOf = value => String(value ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const headings = [
      [VN.sec7, VN.sec7En], ['Nguồn sáng', 'Light sources'], ['Thông số đo:', 'Parameter'],
      [VN.sec8, VN.sec8En], [VN.sec9, VN.sec9En]
    ];
    const cells = [[], measurementReport.lightboxSpecSourceLines(cert.SPEC_RANGE),
      measurementReport.lightboxSpecParameters, linesOf(proc), linesOf(refStd)];
    const drawRow = (values, y, italic) => {
      const options = SPEC_X.map((x, index) => ({ width: (SPEC_X[index + 1] ?? CONTENT_R) - x - 5, lineGap: 0 }));
      const heights = values.map((lines, index) => lines.map((line, number) => {
        sf(doc, false, italic(index, number)); doc.fontSize(settings.fontSize);
        return line ? doc.heightOfString(line, options[index]) : 0;
      }));
      const height = Math.max(...heights.map(lines => lines.reduce((sum, line) => sum + line, 0))) + settings.tablePad;
      const rowTop = place(y, height);
      if (render) values.forEach((lines, index) => {
        let lineY = rowTop;
        lines.forEach((line, number) => {
          sf(doc, false, italic(index, number)); doc.fontSize(settings.fontSize).fillColor('#000000');
          if (line) doc.text(line, SPEC_X[index], lineY, options[index]);
          lineY += heights[index][number];
        });
      });
      return rowTop + height;
    };
    return drawRow(cells, drawRow(headings, top, (_, number) => number === 1), (index, number) => index === 2 && number % 2 === 1);
  }
  var H1, H2, sizes;
  if (is5Col) {
    H1 = [VN.sec7, VN.sec7Range, VN.sec7Res, VN.sec8, VN.sec9];
    H2 = [VN.sec7En, VN.sec7RangeEn, VN.sec7ResEn, VN.sec8En, VN.sec9En];
    if (isLightbox) { H1[1] = 'Nguồn sáng:'; H2[1] = 'Light sources'; H1[2] = 'Thông số đo:'; H2[2] = 'Measurement parameters'; }
    sizes = [10, 9, 9, 10, 10];
  } else {
    H1 = [VN.sec7, VN.sec7Range, VN.sec8, VN.sec9];
    H2 = [VN.sec7En, VN.sec7RangeEn, VN.sec8En, VN.sec9En];
    if (isLightbox) { H1[0] = '7. Nguồn sáng:'; H2[0] = 'Light sources'; H1[1] = 'Thông số đo:'; H2[1] = 'Measurement parameters'; }
    sizes = [10, 9, 10, 10];
  }

  var valX = randomTumble ? 227 : is5Col ? 216.45 : 258.0;
  const tableSize = size => Math.max(8.5, size - (10 - settings.fontSize));
  const headings = H1.map((label, index) => {
    const size = tableSize(sizes[index]);
    const options = { width: (SPEC_X[index + 1] ?? CONTENT_R) - SPEC_X[index] - 5, lineGap: 0 };
    sf(doc, false); doc.fontSize(size);
    const viHeight = doc.heightOfString(label, options);
    sf(doc, false, true);
    return { label, size, options, viHeight, height: viHeight + doc.heightOfString(H2[index], options) };
  });
  const headingHeight = Math.max(...headings.map(heading => heading.height)) + settings.tablePad;
  let y = place(top, headingHeight);
  if (render) headings.forEach(({ label, size, options, viHeight }, index) => {
    sf(doc, false); doc.fontSize(size).fillColor('#000000');
    if (randomTumble && index === 1) {
      drawLabelRuns(doc, [{ text: label + ' ' }, { text: H2[index], italics: true }],
        SPEC_X[index], y + viHeight / 2, options.width, false);
    } else {
      doc.text(label, SPEC_X[index], y, options);
      sf(doc, false, true);
      doc.text(H2[index], SPEC_X[index], y + viHeight, options);
    }
  });
  y += headingHeight;

  // Data rows: range column = 'VN/EN: value' mixed style; proc/ref lines
  var trimTrailingEmptyLines = function(lines) {
    while (lines.length && !String(lines[lines.length - 1] || '').trim()) lines.pop();
    return lines;
  };
  var splitMulti = function(str) {
    if (!str) return [];
    if (str.indexOf('\n') >= 0) return trimTrailingEmptyLines(str.split(/\r?\n/).map(function(s) { return s.trim(); }));
    return str.split(/[,;]+/).map(function(s){return s.trim();}).filter(Boolean);
  };
  var splitResolution = function(str) {
    if (!str) return [];
    if (str.indexOf('\n') >= 0) return trimTrailingEmptyLines(str.split(/\r?\n/).map(function(s){return s.trim();}));
    return str.split(/[;]+/).map(function(s){return s.trim();}).filter(Boolean);
  };

  var splitRef = function(str) {
    if (!str) return [];
    var lines = str.indexOf('\n') >= 0 ? str.split(/\r?\n/).map(function(s) { return s.trim(); }) : str.split(/[;]+/).map(function(s){return s.trim();});
    return trimTrailingEmptyLines(lines.map(s => !balance && /^[-–—]+$/.test(s) ? '' : s));
  };

  // Data rows: range column = 'VN/EN: value' mixed style; proc/ref lines
  var rangeLines = [];
  var procLines = [], procSize = 10;
  var resLines = [];
  if (cert && cert.SPEC_RANGE) {
    rangeLines = trimTrailingEmptyLines(cert.SPEC_RANGE.split(/\r?\n/).map(s => s.trim()));
    procLines = splitMulti(proc);
    resLines = splitResolution(cert.SPEC_RESOLUTION);
  } else if (accM && accM.length && !isLightbox) {
    procSize = 10;
    for (var ai = 0; ai < accM.length; ai++) {
      var m = accM[ai] || {};
      var rngVal = m.phamViDo || m.pham_vi_do || '--';
      var procVal = m.quyTrinh || m.quy_trinh || '--';
      rangeLines.push(rngVal);
      procLines.push(procVal);
    }
    resLines = splitResolution(cert && cert.SPEC_RESOLUTION || tpl && tpl.SPEC_RESOLUTION);
  } else {
    if (!isLightbox && tpl && tpl.SPEC_RANGE) {
      rangeLines = trimTrailingEmptyLines(tpl.SPEC_RANGE.split(/\r?\n/).map(s => s.trim()));
    } else if (!isLightbox && pts && pts.length) {
      var seen = {};
      for (var pi = 0; pi < pts.length; pi++) {
        var pp = pts[pi];
        var pn = pp.PARAMETER_NAME || '';
        if (pn && !seen[pn]) {
          seen[pn] = true;
          var rng = pp.CAL_POINT || '';
          if (rng && rng.indexOf('\n') >= 0) {
            var sub = rng.split('\n');
            for (var si = 0; si < sub.length; si++) if (sub[si].trim()) rangeLines.push(sub[si]);
            break; // Exit loop if we found the multi-line range block
          } else if (rng) rangeLines.push(rng);
          else rangeLines.push(pn);
        }
      }
    }
    if (rangeLines.length === 0 && !isLightbox) rangeLines = ['--'];
    procLines = splitMulti(proc);
    resLines = splitResolution(cert && cert.SPEC_RESOLUTION || tpl && tpl.SPEC_RESOLUTION);
  }
  if (!is5Col && !isLightbox) resLines = [];
  const procX = SPEC_X[is5Col ? 3 : 2];
  const refX = SPEC_X[is5Col ? 4 : 3];
  const procWidth = refX - procX - 5;
  var refLines = splitRef(measurementReport.normalizeReferenceStandard(refStd || tpl?.REF_STANDARD, tpl?.NAME, cert?.INSTRUMENT_NAME_EN, cert?.EQUIPMENT_ID));
  if (balance) {
    procLines = measurementReport.uniqueBalanceSpecLines(procLines);
    refLines = measurementReport.uniqueBalanceSpecLines(refLines);
  }
  var rows = Math.max(rangeLines.length, procLines.length, refLines.length, resLines.length);
  if (rows === 0) rows = 1;
  const specFontSize = tableSize(isLightbox ? 10 : 9);
  procSize = specFontSize;
  for (var r = 0; r < rows; r++) {
    var rl = measurementReport.normalizeBilingualRange(rangeLines[r]);
    var pl = procLines[r] || '';
    var rfl = refLines[r] || '';
    var resVal = '';
    if (is5Col || isLightbox) {
      resVal = measurementReport.keepCelsiusWithValue(resLines[r]);
      if (is5Col && !measurementReport.hasSpecResolution([resVal])) {
        resVal = [tpl?.NAME, cert?.INSTRUMENT_NAME_EN, cert?.EQUIPMENT_ID].some(name => /^(?:AATCC Washing Machine|EQ-000022)$/i.test(name || '')) ? '--' : '';
      }
    }

    // Draw Range column (col 2)
    var colon = rl.indexOf(':');
    var labelPart = '', valPart = '';
    if (colon > 0) {
      labelPart = rl.substring(0, colon).trim();
      valPart = measurementReport.keepCelsiusWithValue(rl.substring(colon + 1).trim());
    }
    // Calculate dynamic height for this row (AFTER labelPart is defined)
    sf(doc, false); doc.fontSize(specFontSize);
    const lineHeight = doc.currentLineHeight(true);
    const balanceRange = balance && measurementReport.balanceRangeValue(labelPart, valPart);
    var hRange = balanceRange ? lineHeight : doc.heightOfString(rl, {
      width: (isLightbox ? SPEC_X[1] - SPEC_X[0] : SPEC_X[2] - SPEC_X[1]) - 5, lineGap: 0
    });
    var rangeValW = SPEC_X[2] - valX - 5;
    // Calculate label text height within the label column width
    var lblW = valX - SPEC_X[1] - 5;
    const [vi, en] = measurementReport.splitRangeLabel(labelPart);
    sf(doc, false); doc.fontSize(specFontSize);
    const viWidth = doc.widthOfString(vi);
    sf(doc, false, true);
    const splitLabel = en && (measurementReport.isHeatingRateLabel(labelPart) ||
      viWidth + doc.widthOfString(en + ':') > lblW);
    const labelLines = randomTumble && colon > 0 && measurementReport.randomTumbleSpecLines(labelPart, Boolean(valPart)) ||
      (splitLabel ? [[{ text: vi.replace(/\s*\/\s*$/, '') + ':' }], [{ text: en, italics: true }]] : null);
    if (colon > 0 && !balanceRange) {
      sf(doc, false); doc.fontSize(specFontSize);
      var hLbl = doc.heightOfString(labelPart + ':', { width: lblW, lineGap: 0 });
      hRange = labelLines ? labelLines.length * lineHeight : Math.max(hRange, hLbl);
      sf(doc, false); doc.fontSize(specFontSize);
      var hVal = doc.heightOfString(valPart, { width: rangeValW, lineGap: 0 });
      hRange = Math.max(hRange, hVal);
    }
    
    sf(doc, false); doc.fontSize(procSize);
    var hProc = pl ? doc.heightOfString(pl, { width: procWidth, lineGap: 0 }) : 0;
    
    sf(doc, false); doc.fontSize(specFontSize);
    doc.fontSize(settings.fontSize);
    var hRef = rfl ? doc.heightOfString(rfl, { width: CONTENT_R - (is5Col ? SPEC_X[4] : SPEC_X[3]) - 5, lineGap: 0 }) : 0;

    sf(doc, false); doc.fontSize(specFontSize);
    var hRes = resVal ? doc.heightOfString(resVal, { 
      width: (isLightbox ? SPEC_X[2] - SPEC_X[1] : SPEC_X[3] - SPEC_X[2]) - 5, lineGap: 0
    }) : 0;

    var rowHeight = Math.max(lineHeight, hRange, hProc, hRef, hRes) + settings.tablePad;
    y = place(y, rowHeight);
    if (!render) {
      y += rowHeight;
      continue;
    }

    if (isLightbox) {
      sf(doc, false); doc.fontSize(specFontSize).fillColor('#000000');
      drawTextWithDegree(doc, rl.replace(/^Nguồn sáng\s*\/\s*Light sources:\s*/i, ''), SPEC_X[0], y,
        { width: SPEC_X[1] - SPEC_X[0] - 5, lineGap: 0 });
      drawTextWithDegree(doc, resVal, SPEC_X[1], y, { width: SPEC_X[2] - SPEC_X[1] - 5, lineGap: 0 });
    } else if (balanceRange) {
      sf(doc, false); doc.fontSize(specFontSize).fillColor('#000000');
      doc.text(balanceRange, SPEC_X[1], y, { lineBreak: false });
    } else if (colon > 0) {
      const [firstLabel, englishLabel] = measurementReport.splitRangeLabel(labelPart);
      sf(doc, false); doc.fontSize(specFontSize).fillColor('#000000');
      if (labelLines) {
        labelLines.forEach((runs, index) =>
          drawLabelRuns(doc, runs, SPEC_X[1], y + index * lineHeight, lblW, false));
      } else if (englishLabel) {
        doc.text(firstLabel, SPEC_X[1], y, { width: lblW, continued: true, lineGap: 0 });
        sf(doc, false, true); doc.fontSize(specFontSize);
        doc.text(englishLabel, { width: lblW, continued: true, lineGap: 0 });
        sf(doc, false); doc.fontSize(specFontSize);
        doc.text(':', { lineGap: 0 });
      } else {
        sf(doc, false, /^[A-Za-z\s()]+$/.test(labelPart));
        doc.text(labelPart + ':', SPEC_X[1], y, { width: lblW, lineGap: 0 });
      }
      sf(doc, false); doc.fontSize(specFontSize);
      drawSpecValue(doc, valPart, valX, y, rangeValW, specFontSize);
    } else {
      sf(doc, false); doc.fontSize(specFontSize).fillColor('#000000');
      var isEnOnly = /^[A-Za-z\s\(\)]+$/.test(rl);
      const [firstLabel, englishLabel] = measurementReport.splitRangeLabel(rl);
      if (englishLabel) {
        doc.text(firstLabel, SPEC_X[1], y, { width: SPEC_X[2] - SPEC_X[1] - 5, continued: true, lineGap: 0 });
        sf(doc, false, true);
        doc.text(englishLabel, { lineGap: 0 });
      } else if (isEnOnly) {
        sf(doc, false, true); doc.fontSize(specFontSize);
        doc.text(rl, SPEC_X[1], y, { width: SPEC_X[2] - SPEC_X[1] - 5, lineGap: 0 });
      } else {
        drawTextWithDegree(doc, rl, SPEC_X[1], y, { width: SPEC_X[2] - SPEC_X[1] - 5, lineGap: 0 });
      }
    }

    if (is5Col) {
      sf(doc, false); doc.fontSize(specFontSize).fillColor('#000000');
      drawSpecValue(doc, resVal, SPEC_X[2], y, SPEC_X[3] - SPEC_X[2] - 5, specFontSize, 'center');
    }

    sf(doc, false); doc.fontSize(procSize);
    doc.text(pl, procX, y, { width: procWidth, lineGap: 0 });
    sf(doc, false); doc.fontSize(settings.fontSize);
    doc.text(rfl, is5Col ? SPEC_X[4] : SPEC_X[3], y, { width: CONTENT_R - (is5Col ? SPEC_X[4] : SPEC_X[3]) - 5, lineGap: 0 });
    y += rowHeight;
  }
  return y;
}

// Standards table (section 15)
function drawStandardsTable(doc, stds, top, settings, render, place, mieleWasher, heatPress, calipers) {
  var STD_X = calipers ? [27, 163, 263, 372, 481] : [27.0, 133.6, 251.1, 363.1, 475.2];
  sf(doc, false); doc.fontSize(settings.fontSize);
  const lineHeight = doc.currentLineHeight(true);
  const pad = settings.tablePad;
  const headerHeight = lineHeight * 3 + pad * 3;
  let y = place(top, headerHeight);
  if (render) {
    doc.fillColor('#000000');
    drawLabelRuns(doc, [{ text: VN.sec15 + ' ' }, { text: VN.sec15En, italics: true }],
      LBL_X, y, CONTENT_R - LBL_X, false);
    const headerY = y + lineHeight + pad;
    doc.rect(27, headerY, CONTENT_R - 27, lineHeight * 2 + pad).fill('#F2F2F2');
    for (let i = 0; i < 5; i++) {
      sf(doc, false); doc.fillColor('#000000');
      doc.text(VN.stdH[i], STD_X[i], headerY, { lineGap: 0 });
      sf(doc, false, true);
      doc.text(VN.stdHE[i], STD_X[i], headerY + lineHeight, { lineGap: 0 });
    }
  }
  y += headerHeight;
  const widths = STD_X.map((x, index) => (STD_X[index + 1] ?? CONTENT_R) - x - 5);
  if (stds && stds.length) {
    for (var si = 0; si < stds.length; si++) {
      var s = stds[si];
      const { EQ_NAME: name = '', STD_CERT_NO: certNo = '', LINK: trace = '', VALIDITY: due = '' } = s;
      var vs = [name, s.EQ_CODE || '', certNo, trace, displayStandardDueDate(due)];
      sf(doc, false, heatPress); doc.fontSize(settings.fontSize).fillColor('#000000');
      const oneLineName = (calipers && !!name?.trim()) || measurementReport.isF1WeightSetName(name);
      if (oneLineName) vs[0] = name.trim().replace(/\s+/g, ' ');
      const nameSize = oneLineName ? Math.min(settings.fontSize, settings.fontSize * (widths[0] - 1) / doc.widthOfString(vs[0]))
        : mieleWasher && s.EQ_CODE === 'LAB-THERMO.03' ? 8.5 : settings.fontSize;
      const rowHeight = Math.max(lineHeight, ...vs.map((value, index) => {
        sf(doc, false, heatPress && index === 0);
        return doc.fontSize(index === 0 ? nameSize : settings.fontSize)
          .heightOfString(String(value), {width: widths[index], lineGap: 0});
      })) + pad;
      y = place(y, rowHeight);
      if (render) for (var ci = 0; ci < 5; ci++) {
        sf(doc, false, heatPress && ci === 0);
        doc.fontSize(ci === 0 ? nameSize : settings.fontSize)
          .text(String(vs[ci]), STD_X[ci], y, {width: widths[ci], lineGap: 0});
      }
      y += rowHeight;
    }
  }
  return y;
}

// Signature - NO lines (per user: match reference, no signature lines)
function signatureBlock(doc, cert, tpl, extraLines = 0) {
  var headLab = (cert.HEAD_OF_LAB && cert.HEAD_OF_LAB !== 'null') ? cert.HEAD_OF_LAB : '';
  var director = (cert.DIRECTOR && cert.DIRECTOR !== 'null') ? cert.DIRECTOR : '';
  const [leftWidth, rightWidth] = signatureWidths(tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.INSTRUMENT_NAME)
    .map(width => width / 20);
  const leftX = (doc.page.width - leftWidth - rightWidth) / 2;
  const rightX = leftX + leftWidth;
  sf(doc, true); doc.fontSize(11);
  const leftOptions = {width: leftWidth, align: 'center', lineGap: 0};
  const rightOptions = {width: rightWidth, align: 'center', lineGap: 0};
  const englishOffset = 12.8;
  const nameHeight = Math.max(doc.heightOfString(headLab, leftOptions), doc.heightOfString(director, rightOptions));
  const heatPress = measurementReport.isHeatPress(cert.EQUIPMENT_ID, tpl?.NAME, cert.INSTRUMENT_NAME_EN);
  const minimumNameOffset = englishOffset + (signatureClearance - (heatPress ? 360 : 0)) / 20 + extraLines * englishOffset;
  const preferredNameOffset = (heatPress ? 115.4 : 133.4) + extraLines * englishOffset;
  const nameOffset = Math.max(minimumNameOffset, preferredNameOffset);
  return {
    height: nameOffset + nameHeight,
    draw(top) {
      sf(doc, true); doc.fontSize(11).fillColor('#000000');
      doc.text(VN.sigL, leftX, top, leftOptions);
      doc.text(VN.sigR, rightX, top, rightOptions);
      sf(doc, true, true);
      doc.text(VN.sigLEn, leftX, top + englishOffset, leftOptions);
      doc.text(VN.sigREn, rightX, top + englishOffset, rightOptions);
      sf(doc, true);
      if (headLab) doc.text(headLab, leftX, top + nameOffset, leftOptions);
      if (director) doc.text(director, rightX, top + nameOffset, rightOptions);
    }
  };
}

// ── PAGE 2: RESULTS TABLE ────────────────────────────────────────────
// Reference: title y=159.8 (11pt bold + bold-italic), table left=28.7 right=574.3
// Header top y=174.0 h=38.8. VN labels y=180.6-181.4, EN y=193.0-193.9 (10pt)
// Data rows y=212.8 + per-row heights (16pt for 1-line point rows, 38pt for 2-line)

// Vẽ dòng đầu tên thông số; nếu cuối dòng có marker (M)/(C)/(*) thì vẽ marker dạng
// CHỮ NHỎ NÂNG LÊN (superscript ~65% cỡ chữ chính, dịch y lên 2.5pt) ngay sau dòng VN
function drawParamFirstLine(doc, line, x, y, size, width, bold = false) {
  sf(doc, bold); doc.fontSize(size || 10).fillColor('#000000');
  var m = String(line).match(/\(([MC*])\)\s*$/);
  if (!m) {
    drawTextWithDegree(doc, line, x, y, { width: width, lineGap: 0 });
    return doc.heightOfString(line, { width: width || 999, lineGap: 0 });
  }
  var clean = line.substring(0, line.length - m[0].length);
  
  if (!width) {
    drawTextWithDegree(doc, clean, x, y, {lineGap: 0});
    var w = doc.widthOfString(clean);
    sf(doc, bold); doc.fontSize((size || 10) * 0.65);
    drawTextWithDegree(doc, m[0], x + w, y - 2.5, {lineGap: 0});
    doc.fontSize(size || 10);
    return (size || 10) * 1.15;
  }

  var words = clean.split(' ');
  var wrappedLines = [];
  var currentLine = '';
  for (var i = 0; i < words.length; i++) {
    var word = words[i];
    var testLine = currentLine ? currentLine + ' ' + word : word;
    if (doc.widthOfString(testLine) > width) {
      if (currentLine) wrappedLines.push(currentLine);
      currentLine = word;
    } else {
      currentLine = testLine;
    }
  }
  if (currentLine) wrappedLines.push(currentLine);

  var lineH = (size || 10) * 1.15;
  for (var j = 0; j < wrappedLines.length; j++) {
    var drawY = y + j * lineH;
    if (j === wrappedLines.length - 1) {
      drawTextWithDegree(doc, wrappedLines[j], x, drawY, { lineGap: 0 });
      var w = doc.widthOfString(wrappedLines[j]);
      sf(doc, bold); doc.fontSize((size || 10) * 0.65);
      drawTextWithDegree(doc, m[0], x + w, drawY - 2.5, { lineGap: 0 });
      doc.fontSize(size || 10);
    } else {
      drawTextWithDegree(doc, wrappedLines[j], x, drawY, { lineGap: 0 });
    }
  }
  return wrappedLines.length * lineH;
}

function cleanParamName(name) {
  if (!name) return '';
  return String(name)
    .replace(/\(x\)/gi, '')
    .replace(/\(X\)/gi, '')
    .trim().split(/\r?\n/).flatMap(measurementReport.splitLabelTranslation).join('\n');
}

function getParamNameHeight(doc, paramTxt, textWidth) {
  if (!paramTxt) return 0;
  var lines = paramTxt.split('\n');
  
  var getLineH = function(line) {
    var m = String(line).match(/\(([MC*])\)\s*$/);
    var clean = m ? line.substring(0, line.length - m[0].length) : line;
    var words = clean.split(' ');
    var currentLine = '', wrappedCount = 0;
    for (var i = 0; i < words.length; i++) {
      var word = words[i];
      var testLine = currentLine ? currentLine + ' ' + word : word;
      if (doc.widthOfString(testLine) > textWidth) {
        if (currentLine) wrappedCount++;
        currentLine = word;
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine) wrappedCount++;
    return Math.max(1, wrappedCount) * (10 * 1.15);
  };
  
  const totalH = lines.reduce((height, line, index) => {
    sf(doc, false, measurementReport.isEnglishLabel(line));
    doc.fontSize(10);
    return height + (index === 0 ? getLineH(line) : doc.heightOfString(line, { width: textWidth, lineGap: 0 }));
  }, 0);
  sf(doc, false);
  return totalH;
}

function getGroupRowHeights(doc, grp, tpl, hidePointColumn) {
  var isMulti = grp.rows.length > 1;
  var heights = [];
  
  if (isMulti) {
    var mRH_textW = (hidePointColumn ? 216.6 : 168.0) - 34.2;
    var mTestTxt = cleanParamName(grp.name);
    if (mTestTxt && !mTestTxt.includes('\n')) {
      mTestTxt = mTestTxt.replace(/(\([MC*]\))\s+/g, '$1\n');
    }
    var mTestLines = mTestTxt.split('\n');
    var mCalcH = 0;
    var mLH = 10 * 1.15;
    sf(doc, false); doc.fontSize(10);
    mTestLines.forEach(function(ml, idx) {
      sf(doc, false, measurementReport.isEnglishLabel(ml));
      if (idx === 0) {
        var mm = String(ml).match(/\(([MC*])\)\s*$/);
        var mclean = mm ? ml.substring(0, ml.length - mm[0].length) : ml;
        var mwords = mclean.split(' ');
        var mcur = '', mlines = 1;
        for (var mi = 0; mi < mwords.length; mi++) {
          var mt = mcur ? mcur + ' ' + mwords[mi] : mwords[mi];
          if (doc.widthOfString(mt) > mRH_textW && mcur) { mlines++; mcur = mwords[mi]; }
          else mcur = mt;
        }
        mCalcH += mlines * mLH;
      } else {
        mCalcH += doc.heightOfString(ml, { width: mRH_textW, lineGap: 0 });
      }
    });
    sf(doc, false);
    mCalcH += 8;
    
    var eachRowH = Math.max(20.0, Math.ceil(mCalcH / grp.rows.length));
    for (var ri = 0; ri < grp.rows.length; ri++) {
      heights.push(eachRowH);
    }
  } else {
    var rowH = 16;
    if (grp.name.includes('Tốc độ') || grp.name.includes('Speed')) rowH = 34.0;
    else if (grp.name.includes('Hành trình') || grp.name.includes('Stroke')) rowH = 32.0;
    else if (grp.name.includes('Đường kính') || grp.name.includes('Finger')) rowH = 32.0;
    else rowH = 30.0;

    var testTxt = cleanParamName(grp.name);
    if (testTxt && !testTxt.includes('\n')) {
      testTxt = testTxt.replace(/(\([MC*]\))\s+/g, '$1\n');
    }
    var testLines = testTxt.split('\n');
    var calcH = 0;
    var singleTextW = (hidePointColumn ? 216.6 : 168.0) - 34.2;
    sf(doc, false); doc.fontSize(10);
    testLines.forEach(function(line, idx) {
      sf(doc, false, measurementReport.isEnglishLabel(line));
      if (idx === 0) {
        var m = String(line).match(/\(([MC*])\)\s*$/);
        var clean = m ? line.substring(0, line.length - m[0].length) : line;
        var mwords = clean.split(' ');
        var mcur = '', mlines = 1;
        for (var mi = 0; mi < mwords.length; mi++) {
          var mt = mcur ? mcur + ' ' + mwords[mi] : mwords[mi];
          if (doc.widthOfString(mt) > singleTextW && mcur) { mlines++; mcur = mwords[mi]; }
          else mcur = mt;
        }
        calcH += mlines * (10 * 1.15);
      } else {
        calcH += doc.heightOfString(line, { width: singleTextW, lineGap: 0 });
      }
    });
    sf(doc, false);
    calcH += 8;
    if (calcH > rowH) rowH = calcH;
    heights.push(rowH);
  }
  return heights;
}

function drawLabelRuns(doc, runs, x, y, width, bold) {
  runs.forEach(({ text, italics }, index) => {
    sf(doc, bold, italics);
    const options = { width, lineGap: 0, continued: index < runs.length - 1 };
    if (index === 0) doc.text(text, x, y, options);
    else doc.text(text, options);
  });
}

function wrapTearingLine(doc, line, limit) {
  const measure = run => {
    sf(doc, run.bold, run.italics);
    doc.fontSize(run.size * (run.superscript ? 0.7 : 1));
    return doc.widthOfString(run.text);
  };
  const runs = line.runs.map(run => ({ ...run, width: measure(run) }));
  if (runs.reduce((sum, run) => sum + run.width, 0) <= limit) return [{ ...line, runs }];
  const lines = [];
  let current = [];
  let width = 0;
  let space;
  for (const run of runs) {
    for (const text of run.text.match(/\S+|\s+/g) || []) {
      const word = { ...run, text };
      word.width = measure(word);
      if (!text.trim()) {
        space = word;
        continue;
      }
      if (space && current.length && width + space.width + word.width > limit) {
        lines.push({ ...line, runs: current });
        current = [];
        width = 0;
      }
      if (space && current.length) {
        current.push(space);
        width += space.width;
      }
      current.push(word);
      width += word.width;
      space = undefined;
    }
  }
  if (current.length) lines.push({ ...line, runs: current });
  return lines;
}

function drawTearingGrid(doc, grid, y) {
  let top = y;
  grid.rows.forEach((row, rowIndex) => {
    let x = 28.7;
    let column = 0;
    row.cells.forEach((cell, cellIndex) => {
      const width = grid.widths.slice(column, column + cell.columns).reduce((sum, value) => sum + value, 0);
      if (cell.merge !== 'continue') {
        let height = row.height;
        if (cell.merge === 'restart') {
          for (let index = rowIndex + 1; grid.rows[index]?.cells[cellIndex]?.merge === 'continue'; index++) {
            height += grid.rows[index].height;
          }
        }
        if (cell.shade && cell.shade !== 'auto') doc.rect(x, top, width, height).fill('#' + cell.shade);
        doc.rect(x, top, width, height).lineWidth(0.5).strokeColor('#000000').stroke();
        doc.fillColor('#000000');
        const contentWidth = width - 10.8;
        const lines = cell.lines.flatMap(line => wrapTearingLine(doc, line, contentWidth));
        const lineHeight = Math.min(12, height / Math.max(1, lines.length));
        const textTop = top + (height - lines.length * lineHeight) / 2;
        lines.forEach(({ runs, align }, lineIndex) => {
          const totalWidth = runs.reduce((sum, run) => sum + run.width, 0);
          const scale = totalWidth > contentWidth ? contentWidth / totalWidth : 1;
          let textX = align === 'center' ? x + (width - totalWidth * scale) / 2 : x + 5.4;
          runs.forEach(run => {
            sf(doc, run.bold, run.italics);
            doc.fontSize(run.size * scale * (run.superscript ? 0.7 : 1));
            doc.text(run.text, textX, textTop + lineIndex * lineHeight - (run.superscript ? 1 : 0), { lineBreak: false });
            textX += run.width * scale;
          });
        });
      }
      x += width;
      column += cell.columns;
    });
    top += row.height;
  });
}

function tearingResultsPages(points, notesHeight) {
  const { table, tables, customTables } = createTearingTable(points);
  if (customTables) return measurementReport.pagesFromTables(customTables, notesHeight);
  const grid = tearingGrid(table);
  const end = 160.3 + grid.rows.reduce((sum, row) => sum + row.height, 0);
  const pages = [{ tables: [], grid, end }];
  const extraTables = measurementReport.tables(measurementReport.tearingProfile, points).map((extra, index) => ({
    ...extra, rows: extra.rows.slice(tables[index].tearingSlots.length)
  })).filter(extra => extra.rows.length);
  if (extraTables.length) {
    pages.push(...measurementReport.pagesFromTables(extraTables, notesHeight).map(page => ({ ...page, showResultsTitle: false })));
  } else if (end + 8 + notesHeight > 810) {
    pages.push({ tables: [], end: 152.3 });
  }
  return pages;
}

function mullenResultsPages(profile, points, notesHeight) {
  const { results, extraTables } = createMullenResults(profile, points);
  if (!results.length) return measurementReport.pagesFromTables(extraTables, notesHeight);
  const pages = [{ tables: [], mullenGrids: [], end: 160.3 }];
  const nextPage = () => pages.push({ tables: [], mullenGrids: [], end: 160.3, showResultsTitle: false });
  for (const { heading, table } of results) {
    const grid = tearingGrid(table);
    const [header, ...body] = grid.rows;
    let index = 0;
    while (index < body.length) {
      const page = pages.at(-1);
      const y = page.end + (page.mullenGrids.length ? 10 : 0);
      let end = y + 16 + header.height;
      let next = index;
      while (next < body.length && end + body[next].height <= 790) end += body[next++].height;
      if (next < body.length && next > index && body[next - 1].cells.length === 1) end -= body[--next].height;
      if (next === index) {
        nextPage();
        continue;
      }
      page.mullenGrids.push({ heading, y, grid: { ...grid, rows: [header, ...body.slice(index, next)] } });
      page.end = end;
      index = next;
      if (index < body.length) nextPage();
    }
  }
  if (extraTables.length) {
    pages.push(...measurementReport.pagesFromTables(extraTables, notesHeight).map(page => ({ ...page, showResultsTitle: false })));
  } else if (pages.at(-1).end + 8 + notesHeight > 810) {
    pages.push({ tables: [], end: 152.3 });
  }
  return pages;
}

function drawConfiguredResultsPage(doc, page) {
  if (!page.tables.length && !page.grid && !page.mullenGrids?.length) return;
  if (page.showResultsTitle !== false) {
    sf(doc, true); doc.fontSize(11).fillColor('#000000');
    const titleY = page.resultsTitleY ?? 146.1;
    doc.text(VN.sec16, 36, titleY);
    sf(doc, true, true);
    doc.text(VN.sec16En, 100.9, titleY);
  }
  if (page.grid) drawTearingGrid(doc, page.grid, 160.3);
  for (const { heading, grid, y } of page.mullenGrids || []) {
    doc.fontSize(10).fillColor('#000000');
    drawLabelRuns(doc, measurementReport.labelRuns(heading), 28.7, y, 545.6, true);
    drawTearingGrid(doc, grid, y + 16);
  }
  for (const table of page.tables) {
    let imageY = table.imageY;
    for (const line of table.images || []) {
      let imageX = (doc.page.width - line.reduce((sum, image) => sum + image[1] / 20, 0)) / 2;
      for (const [file, width, height] of line) {
        doc.image(path.join(__dirname, 'public', 'img', file), imageX, imageY, { width: width / 20, height: height / 20 });
        imageX += width / 20;
      }
      imageY += Math.max(...line.map(image => image[2] / 20)) + 4;
    }
    if (!table.headers) continue;
    if (table.heading) {
      let headingY = table.headingY + 2;
      for (const [index, line] of table.heading.split('\n').entries()) {
        doc.fontSize(table.headingFontSize ?? 9).fillColor('#000000');
        drawLabelRuns(doc, measurementReport.labelRuns(line), table.headerFill || table.pressureTesterGrid ? 36 : 28.7, headingY, 545.6, true);
        headingY = doc.y + (table.headingGaps?.[index] ?? 0);
      }
    }
    const { headerHeight, rowHeight } = table;
    const tableWidth = table.widths ? table.widths.reduce((sum, width) => sum + width, 0) / 20 : 545.6;
    const lineHeight = headerHeight / 3;
    const fontSize = table.fontSize ?? (table.widths ? 10 : 9);
    let x = table.pressureTesterGrid ? (table.diameterTable ? 42 : 36) : 28.7;
    table.headers.forEach(([vi, en, unit], col) => {
      const width = table.weights[col] * tableWidth / 100;
      const y = table.headerY;
      doc.lineWidth(0.4).strokeColor('#000000');
      if (headerHeight && !(table.mergedProgramHeader && col === 1)) {
        const headerWidth = width + (table.mergedProgramHeader && col === 0 ? table.weights[1] * tableWidth / 100 : 0);
        const lines = unit ? [vi, en, unit] : [vi, en];
        if (table.headerFill) {
          doc.rect(x, y, headerWidth, headerHeight).fillAndStroke('#' + table.headerFill, '#000000');
          doc.fillColor('#000000');
          const horizontalPadding = table.cellPadding?.horizontal ?? 3;
          const verticalPadding = table.cellPadding?.vertical ?? 3;
          let headerFontSize = fontSize;
          let wrapped;
          let lineHeight;
          do {
            doc.fontSize(headerFontSize);
            wrapped = lines.flatMap((label, index) => {
              sf(doc, true, index === 1);
              return wrapLines(doc, label, headerWidth - 2 * horizontalPadding)
                .map(text => ({ text, italic: index === 1, height: doc.currentLineHeight(true), width: doc.widthOfString(text) }));
            });
            lineHeight = Math.max(0, ...wrapped.map(line => line.height));
            if (lineHeight * wrapped.length <= headerHeight - 2 * verticalPadding &&
                wrapped.every(line => line.width <= headerWidth - 2 * horizontalPadding)) break;
            headerFontSize -= 0.5;
          } while (headerFontSize >= 6);

          const textTop = y + (headerHeight - lineHeight * wrapped.length) / 2;
          wrapped.forEach(({ text, italic }, index) => {
            sf(doc, true, italic);
            doc.text(text, x + horizontalPadding, textTop + lineHeight * index, {
              width: headerWidth - 2 * horizontalPadding, align: 'center', lineBreak: false
            });
          });
        } else {
          if (table.pressureTesterGrid) doc.rect(x, y, headerWidth, headerHeight).fillAndStroke('#F2F2F2', '#000000');
          else doc.rect(x, y, headerWidth, headerHeight).stroke();
          doc.fillColor('#000000');
          const offset = (headerHeight - lines.length * lineHeight) / 2;
          lines.forEach((label, index) => {
            sf(doc, table.widths ? true : index === 0, index === 1 || !!table.widths && index === 2);
            doc.fontSize(fontSize);
            drawCell(doc, label, x + 3, y + offset + index * lineHeight, headerWidth - 6, lineHeight);
          });
        }
      }
      sf(doc, false);
      doc.fontSize(col === table.pointColumn ? 10 : fontSize);
      let top = y + headerHeight;
      table.rows.forEach((row, index) => {
        const currentHeight = table.rowHeights?.[index] ?? rowHeight;
        if (row.section) {
          if (col === 0) {
            doc.rect(x, top, tableWidth, currentHeight).stroke();
            drawLabelRuns(doc, measurementReport.labelRuns(row[0]), x + 4, top + 5, tableWidth - 8, true);
          }
          top += currentHeight;
          return;
        }
        const span = measurementReport.cellSpan(table, index, col);
        if (span) {
          const height = table.rowHeights
            ? table.rowHeights.slice(index, index + span).reduce((sum, rowHeight) => sum + rowHeight, 0)
            : currentHeight * span;
          doc.rect(x, top, width, height).stroke();
          const value = String(row[col] ?? '');
          const labelLines = table.labelColumns?.includes(col)
            ? value.split('\n').flatMap(measurementReport.splitLabelTranslation) : [value];
          const labelHeight = table.compactLabels && table.labelColumns?.includes(col)
            ? Math.min(height, labelLines.length * 12) : height;
          labelLines.forEach((line, lineIndex) => {
            const isLabel = table.labelColumns?.includes(col);
            const lineHeight = labelHeight / labelLines.length;
            const lineY = top + (height - labelHeight) / 2 + lineIndex * lineHeight;
            if (table.compactLabels && isLabel) {
              const runs = /^(?:Loadcell|S\/N):/i.test(line)
                ? [{ text: line }] : measurementReport.labelRuns(line);
              if (runs.length > 1) {
                const textWidth = runs.reduce((sum, run) => {
                  sf(doc, false, run.italics);
                  return sum + doc.widthOfString(run.text);
                }, 0);
                if (textWidth <= width - 6) {
                  drawLabelRuns(doc, runs, x + (width - textWidth) / 2, lineY, width - 6, false);
                  return;
                }
              }
              sf(doc, false, runs[0].italics);
            } else {
              sf(doc, (table.pressureTesterGrid || table.boldLastColumn) && col === table.headers.length - 1, isLabel && measurementReport.isEnglishLabel(line));
            }
            const padding = table.cellPadding?.horizontal ?? 3;
            drawCell(doc, line, x + padding, lineY, width - 2 * padding, lineHeight,
              table.leftAlignedLabels && isLabel ? 'left' : 'center');
          });
        }
        top += currentHeight;
      });
      x += width;
    });
  }
}

function drawResultsTable(doc, pts, pageContext) {
  var logo = pageContext.logo;
  var cNo = pageContext.cNo;
  var calDate = pageContext.calDate;
  var qr = pageContext.qr;
  var tpl = pageContext.tpl;
  const hidePointColumn = pageContext.hidePointColumn;
  
  // Title
  sf(doc, true); doc.fontSize(11).fillColor('#000000');
  doc.text(VN.sec16, 36.0, 146.1, {lineGap: 0});
  sf(doc, true, true); doc.fontSize(11);
  doc.text(VN.sec16En, 100.9, 146.1, {lineGap: 0});
 
  var T = 160.3, TH = 38.8;
  var cols = [28.7, ...(!hidePointColumn ? [168.0] : []), 216.6, 289.7, 355.3, 451.2, 511.6, 574.3];
  const labels = [...VN.resH];
  const translations = [...VN.resHE];
  if (!hidePointColumn) {
    labels.splice(1, 0, "Điểm HC");
    translations.splice(1, 0, "Cal. Point");
  }
  
  function drawTableHeader(yT) {
    for (var i = 0; i < cols.length - 1; i++) {
      var x0 = i === 0 ? cols[0] : cols[i];
      var x1 = cols[i + 1];
      doc.rect(x0, yT, x1 - x0, TH).fillColor('#FFFFFF').fill();
      sf(doc, true); doc.fontSize(10).fillColor('#000000');
      doc.text(labels[i], x0, yT + 6.6, {width: x1 - x0, align: 'center', lineGap: 0});
      if (labels[i] === VN.resH[3]) { sf(doc, true); doc.fontSize(10); } else { sf(doc, true, true); doc.fontSize(10); }
      doc.text(translations[i], x0, yT + 19.0, {width: x1 - x0, align: 'center', lineGap: 0});
    }
    doc.lineWidth(0.3).strokeColor('#000000');
    doc.rect(cols[0], yT, cols.at(-1) - cols[0], TH).stroke();
    for (const x of cols.slice(1, -1)) doc.moveTo(x, yT).lineTo(x, yT + TH).stroke();
  }

  // Draw initial header
  drawTableHeader(T);

  var y = T + TH;
  var groups = [], cg = null;
  if (pts && pts.length) {
    for (var pi = 0; pi < pts.length; pi++) {
      var p = pts[pi];
      var pn = p.PARAMETER_NAME || '';
      if (!cg || cg.name !== pn) { cg = { name: pn, rows: [] }; groups.push(cg); }
      cg.rows.push(p);
    }
  }

  for (var gi = 0; gi < groups.length; gi++) {
    var grp = groups[gi];
    var isMulti = grp.rows.length > 1;
    var rowHeights = getGroupRowHeights(doc, grp, tpl, hidePointColumn);
    var groupH = rowHeights.reduce((a, b) => a + b, 0);
    var pageBreakBefore = false;
    
    // Page break handling for the group
    var canKeepTogether = (groupH <= 500);
    if (((canKeepTogether && y + groupH > 790) || pageBreakBefore) && y > T + TH) {
      drawFooter(doc, pageContext.currentPage, pageContext.totalPages);
      doc.addPage();
      pageContext.currentPage++;
      drawH(doc, logo, cNo, calDate, qr);
      drawTableHeader(T);
      y = T + TH;
    }
    
    // Draw the group rows
    for (var ri = 0; ri < grp.rows.length; ri++) {
      var r = grp.rows[ri];
      var isFirst = (ri === 0);
      var rowH = rowHeights[ri];
      
      var isMartindale = tpl && (tpl.NAME || '').toLowerCase().includes('martindale');
      var martindaleDrawingH = 0;
      var is60 = false, is24 = false;
      if (isMartindale) {
        if (grp.name.includes('Lissajous') || grp.name.includes('lissajous')) {
          grp.rows.forEach(function(row) {
            var refStr = String(row.REFERENCE_VALUE || '');
            if (refStr.includes('60.5')) is60 = true;
            if (refStr.includes('24')) is24 = true;
          });
        }
        if (is60) martindaleDrawingH = 340;
        else if (is24) martindaleDrawingH = 180;
      }
      
      var testRowH = rowH;
      if (ri === grp.rows.length - 1) {
        testRowH += martindaleDrawingH;
      }
      
      // Page break handling for split rows if a single group exceeds page limit
      if (y + testRowH > 790 && y > T + TH) {
        drawFooter(doc, pageContext.currentPage, pageContext.totalPages);
        doc.addPage();
        pageContext.currentPage++;
        drawH(doc, logo, cNo, calDate, qr);
        drawTableHeader(T);
        y = T + TH;
      }
      
      // Draw grid lines
      var dcols = [28.7, 168.0, 216.6, 289.7, 355.3, 451.2, 511.6];
      var dR = [168.0, 216.6, 289.7, 355.3, 451.2, 511.6, 574.3];
      doc.lineWidth(0.3).strokeColor('#000000');
      if (isFirst) {
        doc.moveTo(dcols[0], y).lineTo(dR[6], y).stroke();
      }
      if (ri === grp.rows.length - 1) {
        doc.moveTo(dcols[0], y + rowH).lineTo(dR[6], y + rowH).stroke();
      } else {
        doc.moveTo(dcols[hidePointColumn ? 2 : 1], y + rowH).lineTo(dR[6], y + rowH).stroke();
      }
      for (var g2 = 0; g2 < 7; g2++) {
        if (g2 === 1 && hidePointColumn) continue;
        doc.moveTo(dcols[g2], y).lineTo(dcols[g2], y + rowH).stroke();
      }
      doc.moveTo(dR[6], y).lineTo(dR[6], y + rowH).stroke();
      
      // Cell values
      var paramTxt = isFirst ? cleanParamName(grp.name) : '';
      if (paramTxt && !paramTxt.includes('\n')) {
        paramTxt = paramTxt.replace(/(\([MC*]\))\s+/g, '$1\n');
      }
      var pointTxt = String(r.CAL_POINT || '');
      if (pointTxt.indexOf('\n') >= 0 && (pointTxt.toLowerCase().includes('begin') || pointTxt.toLowerCase().includes('middle') || pointTxt.toLowerCase().includes('end'))) {
        pointTxt = 'BEGIN';
      }
      var formatMeasure = function(v) { return String(v == null ? '' : v).replace(/([+-]?\d+)\.(\d+)/g, '$1,$2'); };
      var foundTxt = (r.AS_FOUND_VALUE !== null && r.AS_FOUND_VALUE !== undefined && r.AS_FOUND_VALUE !== '') ? formatMeasure(r.AS_FOUND_VALUE) : '';
      var uncTxt = (r.UNCERTAINTY !== null && r.UNCERTAINTY !== undefined && r.UNCERTAINTY !== '') ? formatMeasure(r.UNCERTAINTY) : '--';
      var refTxt = (r.REFERENCE_VALUE !== null && r.REFERENCE_VALUE !== undefined && r.REFERENCE_VALUE !== '') ? formatMeasure(r.REFERENCE_VALUE) : '';
      var tolTxt = (r.TOLERANCE !== null && r.TOLERANCE !== undefined && r.TOLERANCE !== '') ? formatMeasure(r.TOLERANCE) : '';
      var confTxt = (r.CONFORMITY !== null && r.CONFORMITY !== undefined && r.CONFORMITY !== '') ? String(r.CONFORMITY) : '--';
      
      sf(doc, false); doc.fontSize(10).fillColor('#000000');
      
      var rightBoundary = hidePointColumn ? 216.6 : 168.0;
      var textWidth = rightBoundary - 34.2;
      
      if (paramTxt) {
        var cellH = isMulti ? groupH : rowH;
        var paramH = getParamNameHeight(doc, paramTxt, textWidth);
        var startY = y + (cellH - paramH) / 2;
        
        paramTxt.split('\n').forEach((line, index) => {
          sf(doc, pageContext.isWascator, measurementReport.isEnglishLabel(line) || pageContext.isWascator && index === 2);
          if (index === 0) {
            startY += drawParamFirstLine(doc, line, 34.2, startY, 10, textWidth, pageContext.isWascator);
          } else {
            const options = { width: textWidth, lineGap: 0 };
            doc.text(line, 34.2, startY, options);
            startY += doc.heightOfString(line, options);
          }
        });
        sf(doc, false);
      }
      
      if (!hidePointColumn && pointTxt) drawCell(doc, pointTxt, dcols[1], y, dR[1] - dcols[1], rowH);
      if (foundTxt) drawCell(doc, foundTxt, dcols[2], y, dR[2] - dcols[2], rowH);
      if (uncTxt) drawCell(doc, uncTxt, dcols[3], y, dR[3] - dcols[3], rowH);
      if (refTxt) drawCell(doc, refTxt, dcols[4], y, dR[4] - dcols[4], rowH);
      if (tolTxt) drawCell(doc, tolTxt, dcols[5], y, dR[5] - dcols[5], rowH);
      if (confTxt) drawCell(doc, confTxt, dcols[6], y, dR[6] - dcols[6], rowH);
      
      y += rowH;

      if (ri === grp.rows.length - 1 && martindaleDrawingH > 0) {
        if (is60) {
          var img1 = null, img2 = null, img3 = null, img4 = null;
          try {
            img1 = fs.readFileSync(path.join(BD, 'public', 'img', 'martindale_1.jpeg'));
            img2 = fs.readFileSync(path.join(BD, 'public', 'img', 'martindale_2.jpeg'));
            img3 = fs.readFileSync(path.join(BD, 'public', 'img', 'martindale_3.jpeg'));
            img4 = fs.readFileSync(path.join(BD, 'public', 'img', 'martindale_4.jpeg'));
          } catch(e) { console.error("Error reading Martindale 60.5 images:", e.message); }
          
          if (img1 && img2 && img3 && img4) {
            var imgW = 160;
            var imgH = 160;
            var startX = cols[0] + (cols[6] - cols[0] - imgW * 2 - 10) / 2;
            doc.image(img1, startX, y + 5, { width: imgW, height: imgH });
            doc.image(img2, startX + imgW + 10, y + 5, { width: imgW, height: imgH });
            doc.image(img3, startX, y + 5 + imgH + 5, { width: imgW, height: imgH });
            doc.image(img4, startX + imgW + 10, y + 5 + imgH + 5, { width: imgW, height: imgH });
          }
        } else if (is24) {
          var img5 = null;
          try {
            img5 = fs.readFileSync(path.join(BD, 'public', 'img', 'martindale_5.png'));
          } catch(e) { console.error("Error reading Martindale 24 image:", e.message); }
          
          if (img5) {
            var imgW = 170;
            var imgH = 170;
            var startX = cols[0] + (cols[6] - cols[0] - imgW) / 2;
            doc.image(img5, startX, y + 5, { width: imgW, height: imgH });
          }
        }
        y += martindaleDrawingH;
      }
    }
  }
  
  if (!groups.length) {
    doc.rect(28.7, y, 574.3 - 28.7, 16).stroke();
    sf(doc, false); doc.fontSize(10); doc.text('Chưa có dữ liệu', 28.7, y + 3, {width: 545, align: 'center', lineGap: 0});
    y += 16;
  }
  
  return y;
}

// ═══════════════════════════════════════════════════════════════════════
//  BALANCE (CÂN ĐIỆN TỬ) — Sai lệch chỉ thị / Độ lặp lại / Độ lệch góc
// ═══════════════════════════════════════════════════════════════════════
function isBalanceName(name) {
  var normalized = String(name || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  return normalized.indexOf('balance') >= 0
    || normalized.indexOf('can dien tu') >= 0
    || normalized.indexOf('can phan tich') >= 0
    || normalized.indexOf('can ky thuat') >= 0
    || /\bcan\b/.test(normalized);
}

function parseBalanceRaw(cert, optsData) {
  var candidates = [];
  if (optsData) { candidates.push(optsData.balanceRawData, optsData.raw_data); }
  if (cert) { candidates.push(cert.RAW_DATA, cert.raw_data); }
  for (var i = 0; i < candidates.length; i++) {
    var candidate = candidates[i];
    if (!candidate) continue;
    try {
      var obj = typeof candidate === 'string' ? JSON.parse(candidate) : candidate;
      if (obj && obj.division && Array.isArray(obj.indication)) return obj;
    } catch (e) { /* bỏ qua dữ liệu không hợp lệ */ }
  }
  return null;
}

function parseOvenRaw(cert, optsData) {
  var candidates = [];
  if (optsData) candidates.push(optsData.ovenRawData, optsData.raw_data);
  if (cert) candidates.push(cert.OVEN_RAW_DATA, cert.RAW_DATA, cert.raw_data);
  for (var i = 0; i < candidates.length; i++) {
    var candidate = candidates[i];
    if (!candidate) continue;
    try {
      var obj = typeof candidate === 'string' ? JSON.parse(candidate) : candidate;
      if (obj && Array.isArray(obj.tables) && obj.tables.length) return obj;
    } catch (e) { /* Ignore unrelated or invalid raw data. */ }
  }
  return null;
}

function ovenNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  var text = String(value).trim().replace(',', '.');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  var number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function drawOvenRawTables(doc, oven, pageContext, startY) {
  var logo = pageContext.logo, cNo = pageContext.cNo, calDate = pageContext.calDate, qr = pageContext.qr;
  var x = 28.7, width = 545.6, y = startY + 12;
  function ensureSpace(height) {
    if (y + height <= 790) return;
    drawFooter(doc, pageContext.currentPage, pageContext.totalPages);
    doc.addPage();
    pageContext.currentPage++;
    drawH(doc, logo, cNo, calDate, qr);
    y = 160.3;
  }
  function drawTextCell(text, x0, cellWidth, height, opts) {
    opts = opts || {};
    doc.lineWidth(0.3).strokeColor('#000000').rect(x0, y, cellWidth, height).stroke();
    sf(doc, !!opts.bold, !!opts.italic);
    doc.fontSize(opts.fontSize || 7).fillColor('#000000');
    if (text !== null && text !== undefined && text !== '') {
      doc.text(String(text), x0 + 2, y + 3, { width: cellWidth - 4, height: height - 5, align: opts.align || 'center', valign: 'center', lineGap: 0, ellipsis: true });
    }
  }
  ensureSpace(215);
  sf(doc, true, true); doc.fontSize(10).fillColor('#000000');
  doc.text('Oven Raw Measurement Data', x, y, { lineGap: 0 });
  y += 16;
  var diagramPath = path.join(BD, 'public', 'img', 'oven_sensor_position.png');
  if (fs.existsSync(diagramPath)) {
    doc.image(diagramPath, x + (width - 250) / 2, y, { fit: [250, 190], align: 'center' });
    y += 200;
  }
  (oven.tables || []).forEach(function(table) {
    ensureSpace(112);
    var firstWidth = 115, sensorWidth = (width - firstWidth) / 9;
    var headers = ['Sensor Pos. / Set point ' + (measurementReport.ovenNumber(table.setPoint) || '') + ' °C'].concat([1,2,3,4,5,6,7,8,9]);
    var rowHeight = 16;
    var xPos = x;
    headers.forEach(function(value, index) {
      var cellWidth = index === 0 ? firstWidth : sensorWidth;
      drawTextCell(value, xPos, cellWidth, rowHeight, { bold: true, italic: index === 0, fontSize: index === 0 ? 6 : 7 });
      xPos += cellWidth;
    });
    y += rowHeight;
    [
      ['Average value (°C)', table.avg || []],
      ['Maximum value (°C)', table.max || []],
      ['Minimum value (°C)', table.min || []]
    ].forEach(function(row) {
      xPos = x;
      drawTextCell(row[0], xPos, firstWidth, rowHeight, { bold: true, italic: true, fontSize: 6.5 });
      xPos += firstWidth;
      for (var i = 0; i < 9; i++) {
        drawTextCell(measurementReport.ovenNumber((row[1] || [])[i]) || '', xPos, sensorWidth, rowHeight, { fontSize: 7 });
        xPos += sensorWidth;
      }
      y += rowHeight;
    });
    [['Temperature gradient (°C)', table.gradient], ['Temperature fluctuation (°C)', table.fluctuation]].forEach(function(row) {
      xPos = x;
      drawTextCell(row[0], xPos, width * 0.78, rowHeight, { bold: true, italic: true, fontSize: 7 });
      drawTextCell(measurementReport.ovenNumber(row[1]) || '', xPos + width * 0.78, width * 0.22, rowHeight, { bold: true, fontSize: 7 });
      y += rowHeight;
    });
    y += 8;
  });
  return y;
}

function estimateBalanceHeight(balance) {
  var rows = (balance.indication || []).length;
  return 18 + 42 + rows * 16 + 14 + 14 + 30 + 20 + 16 + 14 + 24 + 20 + 20 + 24 + 20;
}

function drawBalanceTables(doc, balance, pageContext) {
  var logo = pageContext.logo;
  var cNo = pageContext.cNo;
  var calDate = pageContext.calDate;
  var qr = pageContext.qr;
  const { balanceDecimals, balanceNumber, formatBalanceNumber, balanceIndicationHeaders,
    balanceIndicationRows, balanceReportLoad } = measurementReport;
  var decimals = balanceDecimals(balance.division);
  var unit = balance.unit || 'g';
  var startX = 28.7, endX = 574.3;
  var y = 160.3;

  function ensureSpace(height) {
    if (y + height > 790) {
      drawFooter(doc, pageContext.currentPage, pageContext.totalPages);
      doc.addPage();
      pageContext.currentPage++;
      drawH(doc, logo, cNo, calDate, qr);
      y = 160.3;
      return true;
    }
    return false;
  }

  function drawTitle(text) {
    doc.fontSize(10).fillColor('#000000');
    drawLabelRuns(doc, measurementReport.labelRuns(text), startX, y, 545.6, true);
    y += 16;
  }

  function drawHeader(cols, labels, headerH) {
    doc.lineWidth(0.3).strokeColor('#000000');
    for (var i = 0; i < labels.length; i++) {
      var x0 = cols[i], x1 = cols[i + 1];
      doc.rect(x0, y, x1 - x0, headerH).fillColor('#F2F2F2').fill();
      doc.lineWidth(0.3).strokeColor('#000000');
      doc.rect(x0, y, x1 - x0, headerH).stroke();
      sf(doc, true); doc.fontSize(9); doc.fillColor('#000000');
      doc.text(labels[i][0], x0 + 3, y + 5, { width: x1 - x0 - 6, align: 'center', lineGap: 0 });
      sf(doc, true, true); doc.fontSize(8);
      doc.text(labels[i][1], x0 + 3, y + 16, { width: x1 - x0 - 6, align: 'center', lineGap: 0 });
      if (labels[i][2]) {
        sf(doc, true); doc.fontSize(8);
        doc.text(labels[i][2], x0 + 3, y + 27, { width: x1 - x0 - 6, align: 'center', lineGap: 0 });
      }
    }
    y += headerH;
  }

  function drawRow(cells, cols, rowH, opts) {
    opts = opts || {};
    doc.lineWidth(0.3).strokeColor('#000000');
    for (var i = 0; i < cells.length; i++) {
      var x0 = cols[i], x1 = cols[i + 1];
      doc.rect(x0, y, x1 - x0, rowH).stroke();
      if (cells[i] !== null && cells[i] !== undefined && cells[i] !== '') {
        sf(doc, !!(opts.bold && opts.bold.indexOf(i) >= 0));
        if (i === 0 && opts.label) drawBalanceLabel(cells[i], x0, x1 - x0, rowH);
        else drawCell(doc, String(cells[i]), x0, y, x1 - x0, rowH);
      }
    }
    y += rowH;
  }

  function drawBalanceLabel(label, x, width, rowHeight) {
    const runs = measurementReport.labelRuns(label);
    const fontSize = doc._fontSize;
    const textWidth = runs.reduce((sum, { text, italics }) => {
      sf(doc, false, italics);
      return sum + doc.widthOfString(text);
    }, 0);
    if (textWidth > width - 6) doc.fontSize(fontSize * (width - 6) / textWidth);
    drawLabelRuns(doc, runs, x + Math.max(3, (width - textWidth) / 2),
      y + (rowHeight - doc.currentLineHeight()) / 2, width - 3, false);
    doc.fontSize(fontSize);
  }

  // Match the merged five-column cells used by the source Balance DOCX.
  function drawMergedRow(label, value, rowH, valueBold, labelSize, valueSize) {
    doc.lineWidth(0.3).strokeColor('#000000');
    doc.rect(eccCols[0], y, eccCols[1] - eccCols[0], rowH).stroke();
    doc.rect(eccCols[1], y, eccCols[6] - eccCols[1], rowH).stroke();
    if (label) {
      sf(doc, false); doc.fontSize(labelSize || 9);
      drawBalanceLabel(label, eccCols[0], eccCols[1] - eccCols[0], rowH);
    }
    if (value !== null && value !== undefined && value !== '') {
      sf(doc, !!valueBold); doc.fontSize(valueSize || 9);
      drawCell(doc, String(value), eccCols[1], y, eccCols[6] - eccCols[1], rowH);
    }
    y += rowH;
  }

  // Section 16 heading
  sf(doc, true); doc.fontSize(11).fillColor('#000000');
  doc.text(VN.sec16, 36.0, 146.1, { lineGap: 0 });
  sf(doc, true, true); doc.fontSize(11);
  doc.text(VN.sec16En, 100.9, 146.1, { lineGap: 0 });

  // ─── 1. Sai lệch của chỉ thị ───
  drawTitle('16.1 Sai lệch của chỉ thị/ Difference of Indication :');

  var indCols = [28.7, 110.0, 232.0, 342.0, 438.0, 514.0, 574.3];
  var indLabels = balanceIndicationHeaders(unit);
  var indHeaderH = 42;
  ensureSpace(indHeaderH + 16);
  drawHeader(indCols, indLabels, indHeaderH);

  var indication = balanceIndicationRows(balance);
  if (!indication.length) {
    drawRow(['Chưa có dữ liệu', '', '', '', '', ''], indCols, 16);
  } else {
    for (const row of indication) {
      if (ensureSpace(16)) drawHeader(indCols, indLabels, indHeaderH);
      drawRow(row, indCols, 16, { bold: [0, 5] });
    }
  }

  // ─── 2. Độ lặp lại ───
  y += 10;
  ensureSpace(90);
  drawTitle('16.2 Độ lặp lại / Repeatability :');

  var repCols = [28.7, 300.0, 574.3];
  var repHeaderH = 28;
  drawHeader(repCols, [
    ['Mức cân', 'Load (' + unit + ')'],
    ['Độ lệch chuẩn (' + unit + ')', 'Standard Deviation']
  ], repHeaderH);

  var repeatability = balance.repeatability || {};
  var repeatLoad = (repeatability.load !== undefined && repeatability.load !== '') ? repeatability.load : balance.repeatabilityLoad;
  var repeatDecimals = Math.max(decimals, 1);
  drawRow([
    balanceReportLoad(repeatLoad),
    formatBalanceNumber(repeatability.stdDev, repeatDecimals)
  ], repCols, 20);

  // ─── 3. Độ lệch góc ───
  y += 10;
  ensureSpace(180);
  drawTitle('16.3 Độ lệch góc / Eccentricity :');

  var eccCols = [28.7, 238.7, 306.0, 373.3, 440.6, 507.9, 574.3];
  var eccentricity = balance.eccentricity || {};
  var eccLoad = (eccentricity.load !== undefined && eccentricity.load !== '') ? eccentricity.load : balance.eccentricityLoad;
  var values = Array.isArray(eccentricity.values) ? eccentricity.values : [];
  var centerValue = balanceNumber(values[0]);
  var diffs = [];
  var maxDiff = null;
  for (var k = 0; k < 5; k++) {
    var diff = null;
    if (k === 0 && centerValue !== null) diff = 0;
    else {
      var v = balanceNumber(values[k]);
      if (v !== null && centerValue !== null) diff = Math.abs(v - centerValue);
    }
    diffs.push(diff);
    if (k > 0 && diff !== null && (maxDiff === null || diff > maxDiff)) maxDiff = diff;
  }

  // Row 1: tải áp dụng
  drawMergedRow('Tải áp dụng / Load (g)', balanceReportLoad(eccLoad), 20);

  // Row 2: sơ đồ đĩa cân (0 tâm, 1–4 bốn góc)
  var sketchRowH = 68;
  var sketchRowTop = y;
  drawMergedRow('Sơ đồ / Sketch', '', sketchRowH);
  var sketchLabels = [['', '2', ''], ['1', '0', '3'], ['', '4', '']];
  var boxW = 22, boxH = 16;
  var gridW = boxW * 3;
  var gridX = 238.7 + ((574.3 - 238.7) - gridW) / 2;
  var gridY = sketchRowTop + 5;
  for (var gr = 0; gr < 3; gr++) {
    for (var gc = 0; gc < 3; gc++) {
      var label = sketchLabels[gr][gc];
      doc.lineWidth(0.3).strokeColor('#000000');
      doc.rect(gridX + gc * boxW, gridY + gr * boxH, boxW, boxH).stroke();
      if (label) {
        sf(doc, true); doc.fontSize(8);
        doc.text(label, gridX + gc * boxW, gridY + gr * boxH + 4, { width: boxW, align: 'center', lineGap: 0 });
      }
    }
  }
  sf(doc, false, true); doc.fontSize(7);
  doc.text('0: Tâm — 1: Trái — 2: Trước — 3: Phải — 4: Sau', eccCols[1] + 4, sketchRowTop + 55, { width: eccCols[6] - eccCols[1] - 8, align: 'center', lineGap: 0 });

  // Row 3: vị trí đặt tải
  drawRow(['Vị trí đặt tải/ Load Position', '0', '1', '2', '3', '4'], eccCols, 18, { bold: [1, 2, 3, 4, 5], label: true });

  // Row 4: sai lệch
  drawRow([
    'Sai lệch / Difference (g)',
    diffs[0] === null ? '' : formatBalanceNumber(diffs[0], decimals),
    diffs[1] === null ? '' : formatBalanceNumber(diffs[1], decimals),
    diffs[2] === null ? '' : formatBalanceNumber(diffs[2], decimals),
    diffs[3] === null ? '' : formatBalanceNumber(diffs[3], decimals),
    diffs[4] === null ? '' : formatBalanceNumber(diffs[4], decimals)
  ], eccCols, 18, { label: true });

  // Row 5: sai lệch lớn nhất
  var maxRowH = 24;
  ensureSpace(maxRowH);
  doc.lineWidth(0.3).strokeColor('#000000');
  drawMergedRow('Sai lệch lớn nhất so với vị trí số 1 / Max. difference between position 1 & other (g)', maxDiff === null ? '' : formatBalanceNumber(maxDiff, decimals), maxRowH, false, 7.5, 9);

  return y;
}

// Section 17 + legal text. Reference: all 8pt, x=20.0, EXACT line spacing 10.55pt
// Reference line positions: startY=483.4, each line at startY + n*10.55
function drawSection17(doc, startY, cNo, pts, includeNotes = true) {
  var x = 28.7, w = 545.6;
  var lh = 10.5;
  var fs = 8;
  var curY = startY;
  var vn, en;
 
  function drawLines(textArr, opts) {
    var isBold = opts && opts.bold;
    var isItalic = opts && opts.italic;
    for (var i = 0; i < textArr.length; i++) {
      sf(doc, isBold, isItalic); doc.fontSize(fs).fillColor('#000000');
      doc.text(textArr[i], x, curY, {lineGap: 0});
      curY += lh;
    }
  }
  function drawMixed(vnText, enText) {
    sf(doc, true); doc.fontSize(fs).fillColor('#000000');
    doc.text(vnText, x, curY, {continued: true});
    sf(doc, true, true); doc.fontSize(fs);
    doc.text(enText);
    curY += lh;
  }
 
  // Notes block
  if (includeNotes) {
    sf(doc, false); doc.fontSize(fs).fillColor('#000000');
    doc.text(VN.note, x, curY, {lineGap: 0}); curY += lh;
    doc.text(VN.note1, x, curY, {lineGap: 0}); curY += lh;
    doc.text(VN.note2, x, curY, {lineGap: 0}); curY += lh;
  }
 
  drawMixed(VN.sec17, VN.sec17En);
  drawMixed(VN.uncertTitle, VN.uncertTitleEn);
  drawLines(wrapLines(doc, VN.uncertVN, w));
  drawLines(wrapLines(doc, VN.uncertEN, w), {italic: true});
 
  drawMixed(VN.confTitle, VN.confTitleEn);
  for (var ci = 0; ci < VN.conf.length; ci++) {
    var parts = VN.conf[ci].split(' | ');
    vn = parts[0]; en = parts[1];
    drawLines(wrapLines(doc, vn, w), {bold: true});
    drawLines(wrapLines(doc, en, w), {italic: true});
  }
 
  drawMixed(VN.otherTitle, VN.otherTitleEn);
  drawLines(wrapLines(doc, VN.otherVN, w));
  drawLines(wrapLines(doc, VN.otherEN, w), {italic: true});

  var hasMCMark = false;
  if (pts && pts.length) {
    for (var pi17 = 0; pi17 < pts.length; pi17++) {
      var pn17 = (pts[pi17] && (pts[pi17].PARAMETER_NAME || '')) || '';
      if (/\(([MC])\)/.test(pn17)) { hasMCMark = true; break; }
    }
  }
  if (hasMCMark) {
    drawLines(wrapLines(doc, VN.otherVN2, w));
    drawLines(wrapLines(doc, VN.otherEN2, w), {italic: true});
  }
 
  drawLines(wrapLines(doc, VN.legal1 + VN.legal1En, w));
  drawLines(wrapLines(doc, VN.legal2, w));
  drawLines(wrapLines(doc, VN.legal2En, w), {italic: true});
  drawLines(wrapLines(doc, VN.legal3 + VN.legal3En, w));
 
  return curY;
}

// Estimate Section 17 total height (dry-run)
function estimateSection17Height(doc, pts) {
  var w = 545.6, lh = 10.5, fs = 8, lines = 0;
  function countLines(textArr) { lines += textArr.length; }
  sf(doc, false); doc.fontSize(fs);
  countLines(['n1']); // note
  countLines(['n1']); // note1
  countLines(['n1']); // note2
  countLines([VN.sec17 + VN.sec17En]);
  countLines([VN.uncertTitle + VN.uncertTitleEn]);
  countLines(wrapLines(doc, VN.uncertVN, w));
  countLines(wrapLines(doc, VN.uncertEN, w));
  countLines([VN.confTitle + VN.confTitleEn]);
  for (var ci = 0; ci < VN.conf.length; ci++) {
    var parts = VN.conf[ci].split(' | ');
    countLines(wrapLines(doc, parts[0], w));
    countLines(wrapLines(doc, parts[1], w));
  }
  countLines([VN.otherTitle + VN.otherTitleEn]);
  countLines(wrapLines(doc, VN.otherVN, w));
  countLines(wrapLines(doc, VN.otherEN, w));
  var hasMC = false;
  if (pts) for (var i = 0; i < pts.length; i++) {
    var pn = (pts[i] && pts[i].PARAMETER_NAME) || '';
    if (/\(([MC])\)/.test(pn)) { hasMC = true; break; }
  }
  if (hasMC) {
    countLines(wrapLines(doc, VN.otherVN2, w));
    countLines(wrapLines(doc, VN.otherEN2, w));
  }
  countLines(wrapLines(doc, VN.legal1 + VN.legal1En, w));
  countLines(wrapLines(doc, VN.legal2, w));
  countLines(wrapLines(doc, VN.legal2En, w));
  countLines(wrapLines(doc, VN.legal3 + VN.legal3En, w));
  return lines * lh;
}

// Estimate total pages dynamically based on results table splitting and Section 17 height
function determinePages(doc, pts, tpl, sec17EstH, hidePointColumn, isSnagpod) {
  var T = 160.3, TH = 38.8;
  var currentPage = 2;
  var y = T + TH;
  
  var groups = [], cg = null;
  if (pts && pts.length) {
    for (var pi = 0; pi < pts.length; pi++) {
      var p = pts[pi];
      var pn = p.PARAMETER_NAME || '';
      if (!cg || cg.name !== pn) { cg = { name: pn, rows: [] }; groups.push(cg); }
      cg.rows.push(p);
    }
  }
  
  if (groups.length === 0) {
    y += 16;
  } else {
    for (var gi = 0; gi < groups.length; gi++) {
      var grp = groups[gi];
      var rowHeights = getGroupRowHeights(doc, grp, tpl, hidePointColumn);
      var groupH = rowHeights.reduce((a, b) => a + b, 0);
      var pageBreakBefore = false;
      
      var isMartindale = tpl && (tpl.NAME || '').toLowerCase().includes('martindale');
      var martindaleDrawingH = 0;
      if (isMartindale) {
        var is60 = false, is24 = false;
        if (grp.name.includes('Lissajous') || grp.name.includes('lissajous')) {
          grp.rows.forEach(function(r) {
            var refStr = String(r.REFERENCE_VALUE || '');
            if (refStr.includes('60.5')) is60 = true;
            if (refStr.includes('24')) is24 = true;
          });
        }
        if (is60) martindaleDrawingH = 340;
        else if (is24) martindaleDrawingH = 180;
      }
      groupH += martindaleDrawingH;

      // Keep group together if it is small enough (<= 200 pt) and doesn't fit
      var canKeepTogether = (groupH <= 200);
      if (((canKeepTogether && y + groupH > 790) || pageBreakBefore) && y > T + TH) {
        currentPage++;
        y = T + TH;
      }
      
      for (var ri = 0; ri < grp.rows.length; ri++) {
        var rowH = rowHeights[ri];
        if (ri === grp.rows.length - 1) {
          rowH += martindaleDrawingH;
        }
        if (y + rowH > 790 && y > T + TH) {
          currentPage++;
          y = T + TH;
        }
        y += rowH;
      }
    }
  }
  
  // Section 17 placement check
  var lastPage = currentPage;
  
  if (isSnagpod) {
    lastPage += 2; // Snagpod always adds 2 pages: Page 3 for diagrams, Page 4 for Notes
  } else {
    var sec17Fits = (y + 8 + sec17EstH <= 810);
    if (!sec17Fits) {
      lastPage++;
    }
  }
  
  return lastPage;
}

// Word-wrap a string to fit width (uses current font), returns array of lines
function wrapLines(doc, text, width) {
  if (!text) return [''];
  var words = String(text).split(' ');
  var lines = [], cur = '';
  for (var i = 0; i < words.length; i++) {
    var t = cur ? cur + ' ' + words[i] : words[i];
    if (doc.widthOfString(t) > width && cur) { lines.push(cur); cur = words[i]; }
    else cur = t;
  }
  if (cur) lines.push(cur);
  if (!lines.length) lines = [''];
  return lines;
}

const templateCache = new Map();
let cachedLogo = null;
const qrCache = new Map();

let warmPromise = null;
async function warmTemplateCache() {
  if (!warmPromise) {
    warmPromise = (async () => {
      try {
        const rows = await a('SELECT * FROM EQUIPMENT_TEMPLATES');
        if (rows && rows.length) {
          for (const r of rows) {
            const u = toUpperKeys(r);
            if (u.NAME) {
              templateCache.set(u.NAME, u);
              templateCache.set(u.NAME.toLowerCase(), u);
            }
            if (u.NAME_VI) {
              templateCache.set(u.NAME_VI, u);
              templateCache.set(u.NAME_VI.toLowerCase(), u);
            }
          }
        }
      } catch(e) {}
    })();
  }
  return warmPromise;
}
warmTemplateCache();

function getCachedLogo(baseDir) {
  if (cachedLogo === null) {
    const lp = path.join(baseDir, 'public', 'img', 'logo_240.png');
    try {
      if (fs.existsSync(lp)) cachedLogo = fs.readFileSync(lp);
      else cachedLogo = false;
    } catch(e) { cachedLogo = false; }
  }
  return cachedLogo || null;
}

async function getCachedQR(dUrl) {
  if (!dUrl) return null;
  if (qrCache.has(dUrl)) return qrCache.get(dUrl);
  try {
    const qr = await QRCode.toBuffer(dUrl, { width: 120, margin: 1, color: { dark: '#000000', light: '#ffffff' } });
    qrCache.set(dUrl, qr);
    return qr;
  } catch(e) { return null; }
}

async function getCachedTemplate(eqName, cert) {
  const names = [eqName, cert?.INSTRUMENT_NAME_EN, cert?.INSTRUMENT_NAME];
  const isMartindale = names.some(name => /\bmartindale\b/i.test(name || ''));
  if (isMartindale) {
    const byId = cert?.EQUIPMENT_ID && await g('SELECT * FROM EQUIPMENT_TEMPLATES WHERE EQUIPMENT_ID = ?', [cert.EQUIPMENT_ID]);
    if (byId) return toUpperKeys(byId);
    eqName = names.find(name => /^Martindale - [369]$/i.test(name || ''));
    if (!eqName) return null;
  }
  const key = eqName || (cert && (cert.INSTRUMENT_NAME || cert.INSTRUMENT_NAME_EN)) || '';
  if (!key) return null;
  if (templateCache.has(key)) return templateCache.get(key);
  if (templateCache.has(key.toLowerCase())) return templateCache.get(key.toLowerCase());

  if (templateCache.size === 0 && warmPromise) {
    await warmPromise;
    if (templateCache.has(key)) return templateCache.get(key);
    if (templateCache.has(key.toLowerCase())) return templateCache.get(key.toLowerCase());
  }

  let tpl = null;
  try {
    if (eqName) {
      tpl = await g("SELECT * FROM EQUIPMENT_TEMPLATES WHERE NAME = ? OR NAME_VI = ? OR EQUIPMENT_ID = ?", [eqName, eqName, eqName]);
    }
    if (!tpl && cert && !isMartindale) {
      var cleanName = (cert.INSTRUMENT_NAME || '').replace(/[\s_]+/g, ' ').replace(/ thử/gi, '').replace(/mater/gi, 'meter').trim();
      tpl = await g("SELECT * FROM EQUIPMENT_TEMPLATES WHERE NAME = ? OR NAME_VI = ? OR NAME = ? OR REPLACE(NAME_VI, ' thử', '') = ? OR REPLACE(NAME, 'mater', 'meter') = ?", [cert.INSTRUMENT_NAME, cert.INSTRUMENT_NAME, cert.INSTRUMENT_NAME_EN, cleanName, cleanName]);
    }
  } catch (err) {
    console.warn("⚠️ getCachedTemplate query fallback:", err.message);
  }
  if (tpl) tpl = toUpperKeys(tpl);
  templateCache.set(key, tpl);
  return tpl;
}

function mapDataToCert(data, cNo) {
  return {
    CERT_NO: cNo,
    CUSTOMER_NAME: data.customerName || data.customer_name || '',
    CUSTOMER_ADDRESS: data.customerAddress || data.customer_address || '',
    INSTRUMENT_NAME: data.instrumentName || data.instrument_name || '',
    INSTRUMENT_NAME_EN: data.instrumentNameEn || data.instrument_name_en || '',
    MANUFACTURER: data.manufacturer || '',
    MANUFACTURER_ID: data.manufacturerId || data.manufacturer_id || '',
    MODEL: data.model || '',
    MODEL_SERIAL: data.modelSerial || data.model_serial || '',
    EQUIPMENT_ID: data.equipmentId || data.equipment_id || '',
    SERIAL_NUMBER: data.serialNumber || data.serial_number || '',
    CAL_DATE: data.calDate || data.cal_date || '',
    TEMP_ENV: data.tempEnv || data.temp_env || '',
    HUMI_ENV: data.humiEnv || data.humi_env || '',
    PROCEDURE: data.procedure || '',
    REF_STANDARD: data.refStandard || data.ref_standard || '',
    SPEC_RANGE: data.specRange || data.spec_range || '',
    SPEC_RESOLUTION: data.specResolution || data.spec_resolution || '',
    HEAD_OF_LAB: data.headOfLab || data.head_of_lab || '',
    DIRECTOR: data.director || ''
  };
}

function mapDataToPoints(points) {
  if (!points || !Array.isArray(points)) return [];
  return points.map(p => ({
    PARAMETER_NAME: p.parameterName || p.param || '',
    CAL_POINT: p.calPoint || p.point || '',
    AS_FOUND_VALUE: p.asFoundValue || p.found || '',
    REFERENCE_VALUE: p.referenceValue || p.refValue || p.reference_value || '',
    UNCERTAINTY: p.uncertainty || p.unc || '',
    TOLERANCE: p.tolerance || p.tol || '',
    CONFORMITY: p.conformity || p.conf || '',
    REF_EQUIPMENT: p.refEq || p.standardEquipment || p.standard_equipment || '',
    STANDARD_EQUIPMENT: p.refEq || p.standardEquipment || p.standard_equipment || ''
  }));
}

function mapDataToStandards(standards) {
  if (!standards || !Array.isArray(standards)) return [];
  return standards.map(s => ({
    EQ_CODE: s.id || s.code || '',
    EQ_NAME: s.name || '',
    STD_CERT_NO: s.certNo || '',
    LINK: s.trace || s.link || '',
    VALIDITY: s.due || s.validity || ''
  }));
}

async function main(opts) {
  try {
    var compositeCNo = (opts && opts.certNo) || certNo;
    var dUrl = (opts && opts.downloadUrl) || downloadUrl;
    var eqName = (opts && opts.equipmentName) || equipmentName || '';
    var accM = (opts && opts.accreditedMethods) || []; // danh sách máy/phép thử được công nhận (STT + tên + mã QT)
    if (!compositeCNo) {
      var errMsg = 'Lỗi: Vui lòng cung cấp mã số chứng nhận.';
      if (require.main === module) { console.error(errMsg); process.exit(1); }
      else throw new Error(errMsg);
    }

    let cNo = compositeCNo;
    if (eqName && cNo.endsWith('_' + eqName)) {
      cNo = cNo.substring(0, cNo.length - eqName.length - 1);
    }

    let cert = null;
    let pts = [];
    let stds = [];

    if (opts && opts.data) {
      cert = mapDataToCert(opts.data, cNo);
      pts = mapDataToPoints(opts.data.points);
      stds = Array.isArray(opts.data.standards) ? mapDataToStandards(opts.data.standards) : undefined;
    } else {
      cert = toUpperKeys(await g('SELECT * FROM CERTIFICATES WHERE CERT_NO = ?', [compositeCNo]));
      if (!cert && / \[SQ-\d+\]$/.test(eqName)) {
        throw new Error('Chưa có kết quả hiệu chuẩn cho ' + eqName);
      }
      if (!cert && compositeCNo !== cNo) {
        cert = toUpperKeys(await g('SELECT * FROM CERTIFICATES WHERE CERT_NO = ?', [cNo]));
      }
      if (!cert && eqName) {
        cert = toUpperKeys(await g('SELECT * FROM CERTIFICATES WHERE CERT_NO = ?', [`${cNo}_${eqName}`]));
      }
      if (!cert) {
        cert = toUpperKeys(await g('SELECT * FROM CERTIFICATES WHERE CERT_NO LIKE ? ORDER BY CERT_NO ASC LIMIT 1', [`${cNo}%`]));
      }
      if (!cert) {
        var errMsg2 = 'Lỗi: Không tìm thấy dữ liệu cho mã [' + compositeCNo + '].';
        if (require.main === module) { console.error(errMsg2); process.exit(1); }
        else throw new Error(errMsg2);
      }
    }

    if (!eqName && cert) {
      if (cert.CERT_NO && cert.CERT_NO.includes('_')) {
        eqName = cert.CERT_NO.substring(cert.CERT_NO.indexOf('_') + 1);
      } else if (cert.INSTRUMENT_NAME) {
        eqName = cert.INSTRUMENT_NAME;
      }
    }

    if (eqName && cNo.endsWith('_' + eqName)) {
      cNo = cNo.substring(0, cNo.length - eqName.length - 1);
    }

    var qr = dUrl ? await getCachedQR(dUrl) : null;
    var tpl = await getCachedTemplate(eqName.replace(/ \[SQ-\d+\]$/, ''), cert);
    cert = measurementReport.applyBalanceCertificateDefaults(cert, eqName, tpl?.NAME);
    var balanceData = parseBalanceRaw(cert, opts && opts.data);
    var ovenData = parseOvenRaw(cert, opts && opts.data);

    const SD = process.env.VERCEL ? require('os').tmpdir() : path.join(BD, 'static');
    if (!fs.existsSync(SD)) fs.mkdirSync(SD, { recursive: true });
    const SN = (compositeCNo || cNo).replace(/[^a-zA-Z0-9]/g, '_');
    const OF = path.join(SD, 'GCN_' + SN + '.pdf');

    if (!opts || !opts.data) {
      if (eqName) {
        var ptsQ = "SELECT * FROM CALIBRATION_POINTS WHERE CERT_NO = ? AND EQUIPMENT_NAME = ? ORDER BY ID ASC";
        pts = toUpperKeys(await a(ptsQ, [compositeCNo, eqName]));
        if (pts.length === 0 && compositeCNo !== cNo) {
          pts = toUpperKeys(await a(ptsQ, [cNo, eqName]));
        }
      }
      if (pts.length === 0) {
        pts = toUpperKeys(await a("SELECT * FROM CALIBRATION_POINTS WHERE CERT_NO = ? ORDER BY ID ASC", [compositeCNo]));
      }
      if (pts.length === 0 && compositeCNo !== cNo && !/ \[SQ-\d+\]$/.test(eqName)) {
        pts = toUpperKeys(await a("SELECT * FROM CALIBRATION_POINTS WHERE CERT_NO = ? ORDER BY ID ASC", [cNo]));
      }

      stds = toUpperKeys(await a('SELECT * FROM CERTIFICATE_STANDARDS WHERE CERT_NO = ? ORDER BY ID ASC', [cert.CERT_NO || compositeCNo]));
    }

    const jis = measurementReport.jis;
    if ([eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN].includes(jis.name) || cert.EQUIPMENT_ID === 'EQ-000005') {
      cert.INSTRUMENT_NAME = jis.nameVi;
      cert.INSTRUMENT_NAME_EN = jis.name;
      pts = measurementReport.withJisHammer(pts);
      stds = await resolveStoredStandards(cert, stds, eqName, jis.standardIds);
    } else {
      stds = await resolveStoredStandards(cert, stds, eqName, tpl?.STANDARDS_USED);
    }

    // Points are already in insertion order (ORDER BY ID ASC) matching the preview DOM order.
    // No re-sorting by template — the user's arrangement is preserved.

    // Pre-process and expand slash values in calibration points (matching generate_docx.js)
    const isTearing = [eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN].some(measurementReport.isTearingTester);
    const mullenProfile = measurementReport.mullenResultsProfile([eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN], pts);
    const reportProfile = mullenProfile
      || measurementReport.phMeterResultsProfile([eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID], pts)
      || (isTearing ? measurementReport.tearingProfile
        : resolveEquipmentReportProfile(tpl?.REPORT_PROFILE, eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID));
    const martindaleTables = measurementReport.martindaleTables([tpl?.NAME, eqName, cert.INSTRUMENT_NAME_EN, cert.INSTRUMENT_NAME], pts);
    if (reportProfile?.lightbox) {
      cert.SPEC_RANGE = measurementReport.lightboxSpecification(reportProfile, pts);
      cert.SPEC_RESOLUTION = '';
      if (!/^LIGHT-/i.test(String(cert.PROCEDURE || '').trim())) {
        cert.PROCEDURE = tpl?.PROCEDURE || 'LIGHT-01:2026';
        cert.REF_STANDARD = tpl?.REF_STANDARD || 'AATCC EP9';
      }
    } else if (reportProfile && cert.SPEC_RANGE) {
      cert.SPEC_RANGE = measurementReport.normalizeSpecRange(reportProfile, cert.SPEC_RANGE);
    }
    pts = measurementReport.averageReportPoints(pts);
    const isWascator = [eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID].some(measurementReport.isWascator);
    pts = measurementReport.withMieleWasherReferences(pts, eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID);
    if ([eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID].some(measurementReport.isMieleWasher)) {
      cert.INSTRUMENT_NAME = measurementReport.mieleWasherName(cert.INSTRUMENT_NAME, 'EQ-000024');
      cert.INSTRUMENT_NAME_EN = measurementReport.mieleWasherName(cert.INSTRUMENT_NAME_EN, 'EQ-000024');
    }
    pts = measurementReport.withWascatorPoints(pts, eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID);
    // Logo: use project asset (240x84, matches reference logo rect, cached in memory)
    var logo = getCachedLogo(BD);

    var doc = new PDFDocument({size: 'A4', margin: 0, autoFirstPage: false, autoPageBreak: false});
    var buffers = [];
    const collector = new Writable({
      write(chunk, encoding, callback) { buffers.push(chunk); callback(); }
    });
    doc.pipe(collector);
    var ws = null;
    if (!opts || opts.saveToFile !== false) {
      try {
        ws = fs.createWriteStream(OF);
        ws.on('error', function(err) {
          console.warn('⚠️ Cảnh báo lỗi ghi file PDF địa phương:', err.message);
        });
        doc.pipe(ws);
      } catch(e) {}
    }
    try {
      if (FR_BUF) doc.registerFont(FNR, FR_BUF); else if (FR) doc.registerFont(FNR, FR);
      if (FB_BUF) doc.registerFont(FNB, FB_BUF); else if (FB) doc.registerFont(FNB, FB);
      if (FI_BUF) doc.registerFont(FNI, FI_BUF); else if (FI) doc.registerFont(FNI, FI);
      if (FBI_BUF) doc.registerFont(FNBI, FBI_BUF); else if (FBI) doc.registerFont(FNBI, FBI);
      if (TR_BUF) doc.registerFont(FTR, TR_BUF); else if (TR) doc.registerFont(FTR, TR);
      if (TI_BUF) doc.registerFont(FTI, TI_BUF); else if (TI) doc.registerFont(FTI, TI);
    } catch(e) {}

    // Estimate heights to determine total pages dynamically
    var sec17EstH = estimateSection17Height(doc, pts);
    const hidePointColumn = measurementReport.hideSnaggingCalibrationPoints(pts,
      cert.EQUIPMENT_ID, tpl?.NAME, eqName, cert.INSTRUMENT_NAME_EN);
    const compactFirstPage = measurementReport.isIciPillingAndSnaggingTester(
      cert.EQUIPMENT_ID, tpl?.NAME, eqName, cert.INSTRUMENT_NAME_EN);
    const isSnagpod = measurementReport.hasSnagpodDiagrams(
      cert.EQUIPMENT_ID, tpl?.EQUIPMENT_ID, tpl?.NAME, eqName, cert.INSTRUMENT_NAME_EN);
    var totalPages;
    const martindaleName = [tpl?.NAME, eqName, cert.INSTRUMENT_NAME_EN, cert.INSTRUMENT_NAME]
      .find(name => /^Martindale - [369]$/i.test(name || ''));
    const measurementPages = [eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID].some(chamberReport.matches)
      ? chamberReport.pages(pts, measurementReport.pagesFromTables)
      : isTearing ? tearingResultsPages(pts, sec17EstH)
      : mullenProfile ? mullenResultsPages(mullenProfile, pts, sec17EstH)
      : martindaleTables ? measurementReport.martindalePages(martindaleTables, sec17EstH, martindaleName) : reportProfile ? measurementReport.pages(
      reportProfile, measurementReport.filterBySpecRange(reportProfile, pts, cert.SPEC_RANGE || tpl?.SPEC_RANGE), sec17EstH
    ) : null;
    const ovenPages = ovenData ? measurementReport.pagesFromTables([measurementReport.ovenTable(ovenData, pts)], 0) : null;
    if (measurementPages) {
      totalPages = measurementPages.length + 1;
    } else if (balanceData) {
      var balEnd = 160.3 + estimateBalanceHeight(balanceData);
      totalPages = 2;
      while (balEnd > 790) { totalPages++; balEnd = 160.3 + (balEnd - 790); }
      if (balEnd + 8 + sec17EstH > 810) totalPages++;
    } else if (ovenPages) {
      totalPages = ovenPages.length + 1;
      let rawEnd = ovenPages.at(-1).end + 12;
      if (rawEnd + 215 > 790) { totalPages++; rawEnd = 160.3; }
      rawEnd += 16 + (fs.existsSync(path.join(BD, 'public', 'img', 'oven_sensor_position.png')) ? 200 : 0);
      for (const _ of ovenData.tables) {
        if (rawEnd + 112 > 790) { totalPages++; rawEnd = 160.3; }
        rawEnd += 104;
      }
      if (rawEnd + 8 + sec17EstH > 810) totalPages++;
    } else {
      totalPages = determinePages(doc, pts, tpl, sec17EstH, hidePointColumn, isSnagpod);
    }

    // ═══ PAGE 1 ═══
    doc.addPage();
    const signatureBottomLimit = measurementReport.isHeatPress(cert.EQUIPMENT_ID, tpl?.NAME, cert.INSTRUMENT_NAME_EN) ? 808 : 805;
    const signature = signatureBlock(doc, cert, tpl, opts?.signatureNameExtraLines);
    const signatureTop = signatureBottomLimit - signature.height;
    const body = layoutPage1Body(doc, cert, pts, stds, accM, tpl, compactFirstPage,
      signatureTop - signatureTopGap);
    const bodyLimit = body.fits ? signatureTop - signatureTopGap : signatureBottomLimit;
    const paginate = nextPage => (y, height) => {
      if (!body.fits && y + height > bodyLimit && y > certificateBodyTop) {
        nextPage();
        return certificateBodyTop;
      }
      return y;
    };
    let additionalPages = 0;
    const bodyEnd = body.flow(false, paginate(() => { additionalPages++; }));
    const separateSignature = bodyEnd + signatureTopGap > signatureTop + 0.01;
    if (separateSignature) additionalPages++;
    totalPages += additionalPages;
    const firstResultsPage = additionalPages + 2;
    let bodyPage = 1;
    const drawFrontHeader = () => drawH(doc, logo, cNo, pd(cert.CAL_DATE), qr);
    const nextFrontPage = () => {
      drawFooter(doc, bodyPage++, totalPages);
      doc.addPage();
      drawFrontHeader();
    };
    drawFrontHeader();
    body.flow(true, paginate(nextFrontPage));
    if (separateSignature) nextFrontPage();
    signature.draw(signatureTop);
    drawFooter(doc, bodyPage, totalPages);

    if (measurementPages) {
      measurementPages.forEach((page, index) => {
        doc.addPage();
        drawH(doc, logo, cNo, pd(cert.CAL_DATE), qr);
        drawConfiguredResultsPage(doc, page);
        if (page.diagram) {
          const { file, width, height, vi, en } = page.diagram;
          doc.image(path.join(BD, 'public', 'img', file), (doc.page.width - width) / 2, 156, { width, height });
          sf(doc, false);
          // Render subscript digits using the embedded font's ordinary digit glyphs.
          const captionRuns = vi.split(/([₀-₉])/).filter(Boolean).map(part => {
            const subscript = /^[₀-₉]$/.test(part);
            const text = subscript ? String(part.charCodeAt(0) - '₀'.charCodeAt(0)) : part;
            const size = subscript ? 7 : 10;
            return { text, size, y: subscript ? 334 : 330, width: doc.fontSize(size).widthOfString(text) };
          });
          let captionX = (doc.page.width - captionRuns.reduce((sum, run) => sum + run.width, 0)) / 2;
          for (const run of captionRuns) {
            doc.fontSize(run.size).text(run.text, captionX, run.y, { lineBreak: false });
            captionX += run.width;
          }
          sf(doc, false, true);
          doc.fontSize(10).text(en, 36, 348, { align: 'center', width: doc.page.width - 72 });
        }
        if (index === measurementPages.length - 1) drawSection17(doc, page.end + 8, cNo, pts, !page.diagram && !reportProfile?.hydrostatic);
        drawFooter(doc, index + firstResultsPage, totalPages);
      });
    } else {
    // ═══ RESULTS PAGE ═══
    doc.addPage();
    drawH(doc, logo, cNo, pd(cert.CAL_DATE), qr);
    
    var pageContext = {
      logo: logo,
      cNo: cNo,
      calDate: pd(cert.CAL_DATE),
      qr: qr,
      currentPage: firstResultsPage,
      totalPages: totalPages,
      hidePointColumn,
      isWascator,
      tpl: tpl
    };
    let tableEnd;
    if (ovenPages && !balanceData) {
      ovenPages.forEach((page, index) => {
        if (index) {
          drawFooter(doc, pageContext.currentPage++, totalPages);
          doc.addPage();
          drawH(doc, logo, cNo, pd(cert.CAL_DATE), qr);
        }
        drawConfiguredResultsPage(doc, page);
      });
      tableEnd = drawOvenRawTables(doc, ovenData, pageContext, ovenPages.at(-1).end);
    } else {
      tableEnd = balanceData ? drawBalanceTables(doc, balanceData, pageContext) : drawResultsTable(doc, pts, pageContext);
    }
    
    var lastTablePage = pageContext.currentPage;
    
    if (isSnagpod) {
      drawFooter(doc, lastTablePage, totalPages);
      
      // Page 3: Snagpod diagrams
      doc.addPage();
      drawH(doc, logo, cNo, pd(cert.CAL_DATE), qr);
      var snagHexagon = null, snagChamber = null, snagPin = null;
      try {
        snagHexagon = fs.readFileSync(path.join(BD, 'public', 'img', 'snagpod_hexagon.png'));
        snagChamber = fs.readFileSync(path.join(BD, 'public', 'img', 'snagpod_chamber.png'));
        snagPin = fs.readFileSync(path.join(BD, 'public', 'img', 'snagpod_pin.png'));
      } catch(e) { console.error("Error loading snagpod diagrams:", e.message); }
      
      if (snagHexagon) {
        // 613x587: width-only -> pdfkit giữ nguyên tỉ lệ (h ~191.5)
        doc.image(snagHexagon, 45, 160, { width: 200 });
      }
      if (snagChamber) {
        // 2390x2500 (dọc): width-only -> pdfkit giữ nguyên tỉ lệ (h ~313.8); nằm gọn 1 trang
        doc.image(snagChamber, 255, 150, { width: 300 });
      }
      if (snagPin) {
        // 2500x1351: width-only -> h ~227; xếp dưới giữa, không tràn trang
        doc.image(snagPin, ML + (CW - 420) / 2, 500, { width: 420 });
      }
      drawFooter(doc, lastTablePage + 1, totalPages);
      
      // Page 4: Section 17 (Notes) by itself
      doc.addPage();
      drawH(doc, logo, cNo, pd(cert.CAL_DATE), qr);
      drawSection17(doc, 160.3, cNo, pts);
      drawFooter(doc, lastTablePage + 2, totalPages);
    } else {
      var sec17FitsOnLastPage = (tableEnd + 8 + sec17EstH <= 810);
      
      if (sec17FitsOnLastPage) {
        var sec17Y = compactFirstPage ? tableEnd + 8 : Math.max(tableEnd + 8, 810 - sec17EstH - 10);
        drawSection17(doc, sec17Y, cNo, pts);
        drawFooter(doc, lastTablePage, totalPages);
      } else {
        drawFooter(doc, lastTablePage, totalPages);
  
        // ═══ NEXT PAGE ═══
        doc.addPage();
        var nextPage = lastTablePage + 1;
        drawH(doc, logo, cNo, pd(cert.CAL_DATE), qr);
        drawSection17(doc, 160.3, cNo, pts);
        drawFooter(doc, nextPage, totalPages);
      }
    }

    }
    return new Promise(function(resolve, reject) {
      collector.on('finish', function() {
        resolve(Buffer.concat(buffers));
      });
      collector.on('error', function(err) {
        console.error('LOI stream memory:', err);
        reject(err);
      });
      if (ws) {
        ws.on('finish', function() {
          console.log('[SUCCESS] Da xuat: GCN_' + SN + '.pdf');
        });
        ws.on('error', function(err) {
          console.warn('⚠️ Cảnh báo lỗi ghi file PDF địa phương:', err.message);
        });
      }
      doc.end();
    });
  } catch(err) {
    console.error('LOI:', err);
    if (require.main === module) process.exit(1);
    else throw err;
  }
}

module.exports = { generatePDF: main };

if (require.main === module) { main(); }
