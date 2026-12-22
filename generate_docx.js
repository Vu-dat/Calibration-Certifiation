'use strict';

/**
 * generate_docx.js — Tạo file Word (.docx) Giấy Chứng Nhận Hiệu Chuẩn
 * Layout theo mẫu: 1. Crocking Meter.docx (ref_crocking.docx)
 */

const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');

// Database connection (centralized) — Postgres via db.js
const db = require('./db');
const measurementReport = require('./public/measurement_report');
const chamberReport = require('./public/chamber_report');
const { resolveEquipmentReportProfile } = require('./equipment_report_profile_defaults');
const { createTearingTable } = require('./tearing_results');
const { createMullenResults } = require('./mullen_results');
const { signatureWidths, signatureClearance } = require('./signature_layout');
const { displayStandardDueDate, resolveStoredStandards } = require('./public/standard_report_fields');

// Adapter: SQLite ? → PostgreSQL $1, $2 for backward-compatible queries
async function dbGet(query, params) {
  dbGet._idx = 0;
  const pgQuery = query.replace(/\?/g, () => `$${++dbGet._idx}`);
  const rows = await db.unsafe(pgQuery, params);
  return rows[0] || null;
}
async function dbAll(query, params) {
  dbAll._idx = 0;
  const pgQuery = query.replace(/\?/g, () => `$${++dbAll._idx}`);
  return await db.unsafe(pgQuery, params);
}

const {
    Document, Packer, Paragraph, TextRun, Table, TableRow: DocxTableRow, TableCell,
    AlignmentType, WidthType, TableLayoutType, BorderStyle, PageBorders, PageNumber, PageBreak,
    Header, Footer, ImageRun, VerticalMergeType, HeightRule, XmlComponent, XmlAttributeComponent, Run
} = require('docx');

// Low-level XML components to support native MS Word field codes (e.g. PAGE, NUMPAGES)
class FldChar extends XmlComponent {
    constructor(fldCharType) {
        super("w:fldChar");
        this.root.push(new XmlAttributeComponent({ fldCharType }));
    }
}
FldChar.xmlKeys = { fldCharType: "w:fldCharType" };

class InstrText extends XmlComponent {
    constructor(text) {
        super("w:instrText");
        this.root.push(new XmlAttributeComponent({ space: "preserve" }));
        this.root.push(text);
    }
}
InstrText.xmlKeys = { space: "xml:space" };

// Custom TableRow subclass to automatically enforce cantSplit: true by default
class TableRow extends DocxTableRow {
    constructor(options) {
        super({ cantSplit: true, ...options });
    }
}

// ─── Helper: normalize PostgreSQL lowercase column names → uppercase ──
function toUpperKeys(obj) {
    if (!obj) return null;
    if (Array.isArray(obj)) {
        if (obj.length === 0) return [];
        if (typeof obj[0] === 'object' || Array.isArray(obj[0])) {
            return obj.map(toUpperKeys);
        }
    }
    const result = {};
    for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key) && isNaN(Number(key))) {
            result[key.toUpperCase()] = obj[key];
        }
    }
    return result;
}

// ─── CLI ───────────────────────────────────────────────────────────
const certNo = process.argv[2];
let downloadUrl = process.argv[3] || '';
let equipmentName = process.argv[4] || '';

const BASE_DIR   = __dirname;

// ─── Helper: lấy Base URL công khai (không fallback cứng về localhost) ──
function getPublicBaseUrl() {
    if (process.env.PUBLIC_URL) {
        return process.env.PUBLIC_URL.replace(/\/+$/, '');
    }
    return null;
}

function parseDate(d) {
    if (!d || /^(1900|0000)/.test(String(d).trim())) return '';
    const p = d.split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d;
}

// ─── Hard cap: truncate text to maxChars, append '...' if truncated ──
function truncateText(text, maxChars) {
    if (!text) return text;
    const str = String(text);
    if (str.length <= maxChars) return str;
    return str.substring(0, maxChars - 3) + '...';
}

function getImageType(imgPath) {
    const ext = path.extname(imgPath).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'jpg';
    if (ext === '.gif') return 'gif';
    if (ext === '.bmp') return 'bmp';
    return 'png';
}

// Đọc kích thước ảnh (naturalWidth/naturalHeight) trực tiếp từ buffer PNG/JPEG
// mà không cần thư viện ngoài. PNG: offset 16..23 (IHDR). JPEG: tìm marker SOF.
function readImageSize(buf) {
    if (!buf || !buf.length) return null;
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        if (width > 0 && height > 0) return { width, height };
        return null;
    }
    if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
        const sofMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
        for (let i = 0; i + 9 < buf.length; i++) {
            if (buf[i] === 0xff && sofMarkers.has(buf[i + 1])) {
                const height = buf.readUInt16BE(i + 5);
                const width = buf.readUInt16BE(i + 7);
                if (width > 0 && height > 0) return { width, height };
            }
        }
    }
    return null;
}

// Tạo Paragraph chứa ảnh, GIỮ NGUYÊN TỶ LỆ GỐC (không bóp méo).
// - Chỉ truyền maxWidth (và/hoặc maxHeight): chiều còn lại tự tính theo tỉ lệ gốc.
// - Truyền cả 2: scale theo tỉ lệ vừa khung CẢ HAI (không bao giờ bóp méo).
// - Không truyền gì: dùng kích thước gốc.
function createImageParagraph(imgPath, maxWidth, maxHeight, spacingBefore = 200, spacingAfter = 200) {
    if (!fs.existsSync(imgPath)) {
        console.error("Image file not found for docx:", imgPath);
        return new Paragraph({ text: "" });
    }
    const imgData = fs.readFileSync(imgPath);
    const natural = readImageSize(imgData) || { width: 100, height: 100 };
    const nW = natural.width;
    const nH = natural.height;

    let width = maxWidth;
    let height = maxHeight;
    if (width && height) {
        const scale = Math.min(width / nW, height / nH);
        width = Math.round(nW * scale);
        height = Math.round(nH * scale);
    } else if (width) {
        height = Math.round(nH * (width / nW));
    } else if (height) {
        width = Math.round(nW * (height / nH));
    } else {
        width = nW;
        height = nH;
    }

    return new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: spacingBefore, after: spacingAfter },
        children: [
            new ImageRun({
                data: imgData,
                type: getImageType(imgPath),
                transformation: {
                    width: width,
                    height: height
                }
            })
        ]
    });
}

// ─── CONSTANTS ──────────────────────────────────────────────────────
const COL_DARK    = '000000';
const BORDER_NONE = { style: BorderStyle.NONE,   size: 0,  color: 'auto' };
const BORDER_GRID = { style: BorderStyle.SINGLE, size: 4,  color: 'auto' };

const TABLE_BORDER_NONE = {
    top: BORDER_NONE,
    bottom: BORDER_NONE,
    left: BORDER_NONE,
    right: BORDER_NONE,
    insideHorizontal: BORDER_NONE,
    insideVertical: BORDER_NONE,
};
const TABLE_BORDER_GRID = {
    top: BORDER_GRID,
    bottom: BORDER_GRID,
    left: BORDER_GRID,
    right: BORDER_GRID,
    insideHorizontal: BORDER_GRID,
    insideVertical: BORDER_GRID,
};

const font = 'Arial';
let globalT1FontSize = 10;

function txtRun(text, opts = {}) {
    let sizeOpt = opts.fontSize;
    if (sizeOpt === undefined || (sizeOpt === 10 && !opts.fixedFontSize)) {
        sizeOpt = globalT1FontSize;
    } else if (sizeOpt === 11 && globalT1FontSize === 9) {
        sizeOpt = 10;
    }
    return new TextRun({
        text: String(text !== undefined && text !== null ? text : ''),
        font,
        size: sizeOpt * 2,
        bold: opts.bold || false,
        italics: opts.italics || false,
        color: opts.color || COL_DARK,
        characterSpacing: opts.characterSpacing,
        break: opts.break, // Support break option
        superScript: opts.superScript || false, // Support superscript option
    });
}

function para(text, opts = {}) {
    const runs = [];
    if (typeof text === 'string') {
        const lines = text.split('\n');
        lines.forEach((line, idx) => {
            runs.push(txtRun(line, idx > 0 ? { ...opts, break: 1 } : opts));
        });
    } else if (Array.isArray(text)) {
        text.forEach((t, tIdx) => {
            if (typeof t === 'string') {
                const lines = t.split('\n');
                lines.forEach((line, idx) => {
                    runs.push(txtRun(line, (idx > 0 || (tIdx > 0 && idx === 0 && t.startsWith('\n'))) ? { ...opts, break: 1 } : opts));
                });
            } else {
                const tText = String(t.text !== undefined && t.text !== null ? t.text : '');
                const tOpts = { ...opts, ...t };
                const lines = tText.split('\n');
                lines.forEach((line, idx) => {
                    runs.push(txtRun(line, (idx > 0 || (tIdx > 0 && idx === 0 && tText.startsWith('\n'))) ? { ...tOpts, break: 1 } : tOpts));
                });
            }
        });
    }
    return new Paragraph({
        children: runs,
        alignment: opts.alignment || AlignmentType.LEFT,
        spacing: opts.spacing || { before: 0, after: 0, line: 276, lineRule: 'auto' },
        keepNext: opts.keepNext || false,
        pageBreakBefore: opts.pageBreakBefore,
        tabStops: opts.tabStops,
    });
}

function t1Cell(children, width, colSpan = 1, opts = {}) {
    const finalChildren = Array.isArray(children) ? children : (children ? [children] : []);
    return new TableCell({
        children: finalChildren.length > 0 ? finalChildren : [new Paragraph({ keepNext: opts.keepNext })],
        columnSpan: colSpan,
        width: { size: width, type: WidthType.DXA },
        verticalAlign: opts.vAlign || 'center',
        margins: opts.margins || { top: 0, bottom: 0, left: 120, right: 120 },
        shading: opts.shading,
        borders: opts.borders || {
            top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE,
        },
    });
}

function specificationRows(range, resolution, procedure, reference, accreditedMethods, wideLabels = false, randomTumble = false, compact = false, washer = false, balance = false, lightbox = false, fit, measure = false) {
    const specPara = (text, options) => para(text, {
        ...options, fontSize: Math.max(8.5, options.fontSize - (10 - fit.fontSize)),
        spacing: { before: 0, after: 0, line: fit.tableLine, lineRule: 'auto' }
    });
    if (lightbox) {
        const sources = measurementReport.lightboxSpecSourceLines(range);
        const widths = [2132, 2268, 1985, 2268, 2551];
        const spans = [2, 2, 3, 4, 4];
        const splitLines = value => String(value ?? '').split(/\r?\n/)
            .map(line => line.trim()).filter(Boolean);
        const headings = [
            ['7. Đặc trưng kĩ thuật', 'Specification'],
            ['Nguồn sáng', 'Light sources'],
            ['Thông số đo:', 'Parameter'],
            ['8. Quy trình thực hiện', 'Procedure'],
            ['9. Tiêu chuẩn tham khảo', 'Reference Standard']
        ];
        const cells = [[], sources, measurementReport.lightboxSpecParameters, splitLines(procedure), splitLines(reference)];
        if (measure) {
            const cellLines = cells.map((lines, index) => lines.reduce((height, line) =>
                height + fit.lines(line, widths[index] - 160, fit.fontSize), 0));
            return fit.tableHeight(2 + Math.max(...cellLines), fit.fontSize);
        }
        const row = (content, italic) => new TableRow({ children: content.map((lines, index) =>
            t1Cell(lines.map((line, number) => specPara(line, { fontSize: 10, italics: italic(index, number) })),
                widths[index], spans[index], { vAlign: 'top', margins: { top: 0, bottom: 0, left: 90, right: 50 } })) });
        return [row(headings, (_, number) => number === 1), row(cells, (index, number) => index === 2 && number % 2 === 1)];
    }
    const showResolution = measurementReport.hasSpecResolution(resolution);
    // Không có cột Resolution và không bật nhãn rộng: tách bớt độ rộng Resolution (1257) cho cột nhãn
    // Phạm vi đo để nhãn kiểu "Kích thước hộp / Box size:" nằm gọn 1 dòng (trước đây bị bó trong 1676).
    const widths = wideLabels
        ? [2132, 2996, 0, 1257, 2268, 2551]
        : (showResolution
            ? [2132, 1676, 1320, 1257, 2268, 2551]
            // Không có Resolution: cột nhãn (1) nâng 1676 → 2400 để nhãn như
            // "Kích thước hộp / Box size:" nằm gọn 1 dòng; phần trừ dồn vào giá trị
            // (cột 2+3 = 920+933 = 1853, vẫn là 1 cột giá trị liền nhau).
            : [2132, 2400, 920, 933, 2268, 2551]);
    const spans = wideLabels ? [2, 3, 0, 2, 4, 4] : [2, 1, 2, 2, 4, 4];
    const cell = (content, column, extraColumns = 0) => t1Cell(content,
        widths.slice(column, column + extraColumns + 1).reduce((sum, width) => sum + width, 0),
        spans.slice(column, column + extraColumns + 1).reduce((sum, span) => sum + span, 0), {
            vAlign: 'top',
            margins: { top: 0, bottom: 0, left: column === 0 ? 120 : 60, right: 40 }
        });
    const header = (vi, en, column, fontSize = 10) => cell([
        specPara(vi, { fontSize }),
        specPara(en, { fontSize, italics: true })
    ], column, column === 1 ? (showResolution ? 1 : 2) : 0);
    const rows = measure ? [] : [new TableRow({ children: [
        header('7. Đặc trưng kĩ thuật', 'Specification', 0),
        randomTumble
            ? cell(para([{ text: 'Phạm vi đo: ' }, { text: 'Range', italics: true }], {
                fontSize: Math.max(8.5, fit.fontSize - 1),
                spacing: { before: fit.tableLine / 2, after: 0, line: fit.tableLine, lineRule: 'auto' }
            }), 1, showResolution ? 1 : 2)
            : header('Phạm vi đo:', 'Range', 1, 9),
        ...(showResolution ? [header('Độ phân giải:', 'Resolution', 3, 9)] : []),
        header('8. Quy trình thực hiện', 'Procedure', 4),
        header('9. Tiêu chuẩn tham khảo', 'Reference Standard', 5)
    ] })];
    const split = (value, separator) => {
        const text = String(value || '');
        return text.trim() ? text.split(text.includes('\n') ? /\r?\n/ : separator).map(line => line.trim()) : [];
    };
    const ranges = split(range, /\r?\n/);
    const resolutions = split(resolution, /;+/);
    let procedures = accreditedMethods?.length ? accreditedMethods.map(method =>
        (method.stt != null ? method.stt + '. ' : '') + (method.tenVn || '')
        + (method.tenEn ? ' (' + method.tenEn + ')' : '') + (method.quyTrinh ? ' — QT: ' + method.quyTrinh : '')
    ) : split(procedure, /[,;]+/);
    let references = split(reference, /;+/);
    if (balance) {
        procedures = measurementReport.uniqueBalanceSpecLines(procedures);
        references = measurementReport.uniqueBalanceSpecLines(references);
    }
    let count = Math.max(ranges.length, resolutions.length, procedures.length, references.length, 1);
    while (compact && count > 1 && ![ranges, resolutions, procedures, references]
        .some(lines => measurementReport.hasSpecResolution([lines[count - 1]]))) {
        count--;
    }
    let height = fit.tableHeight(2, fit.fontSize);
    for (let index = 0; index < count; index++) {
        const entry = ranges[index] || '';
        const colon = entry.indexOf(':');
        const label = colon < 0 ? entry : entry.slice(0, colon).trim();
        const value = colon < 0 ? '' : entry.slice(colon + 1).trim();
        const balanceRange = balance && measurementReport.balanceRangeValue(label, value);
        const [vi, en] = measurementReport.splitRangeLabel(label);
        const runs = [{ text: vi }];
        if (en) runs.push({ text: en, italics: true });
        if (colon >= 0) runs.push({ text: ':' });
        const splitLabel = en && (measurementReport.isHeatingRateLabel(label) ||
            fit.lines(runs.map(run => run.text).join(''), widths[1] - 100, Math.max(8.5, fit.fontSize - 1)) > 1);
        const labelLines = randomTumble && measurementReport.randomTumbleSpecLines(label, Boolean(value)) ||
            (splitLabel ? [[{ text: vi.replace(/\s*\/\s*$/, '') + (value ? ':' : '') }], [{ text: en, italics: true }]] : [runs]);
        const res = resolutions[index] || '';
        const ref = references[index] || '';
        if (measure) {
            const size = Math.max(8.5, fit.fontSize - 1);
            height += Math.max(
                balanceRange ? fit.tableHeight(1, size) : labelLines.reduce((sum, line) =>
                    sum + fit.lines(line.map(run => run.text).join(''), widths[1] - 100, size), 0) * fit.tableHeight(1, size),
                balanceRange ? 0 : fit.tableHeight(fit.lines(value, widths[2] + (showResolution ? 0 : widths[3]) - 100, size), size),
                showResolution ? fit.tableHeight(fit.lines(res, widths[3] - 100, size), size) : 0,
                fit.tableHeight(fit.lines(procedures[index], widths[4] - 100, size), size),
                fit.tableHeight(fit.lines(ref, widths[5] - 100, fit.fontSize), fit.fontSize));
            continue;
        }
        rows.push(new TableRow({ children: [
            cell([], 0),
            ...(balanceRange
                ? [cell(specPara(balanceRange, { fontSize: 9 }), 1, showResolution ? 1 : 2)]
                : [cell(labelLines.map(line => specPara(line, { fontSize: 9 })), 1),
                    cell(specPara(measurementReport.keepCelsiusWithValue(value), { fontSize: 9 }), 2, showResolution ? 0 : 1)]),
            ...(showResolution ? [cell(specPara(measurementReport.hasSpecResolution([res]) ? measurementReport.keepCelsiusWithValue(res) : washer ? '--' : '', {
                fontSize: 9, alignment: AlignmentType.CENTER
            }), 3)] : []),
            cell(specPara(procedures[index] || '', { fontSize: 9 }), 4),
            cell(specPara(!balance && /^[-–—]+$/.test(ref) ? '' : ref, { fontSize: 10 }), 5)
        ] }));
    }
    return measure ? height : rows;
}

function fitCertificateFirstPage(measure, maxGap) {
    const available = 9200; // A4 body between the letterhead and first-page signature footer (safety margin so 1 row never spills).
    const minGap = 70;
    const lines = (text, width, size) => String(text ?? '').split(/\r?\n/).reduce((total, line) => {
        let used = 0;
        const wordWidth = word => [...word.normalize('NFC')].reduce((sum, char) =>
            sum + (/[ilI.,'!]/.test(char) ? 0.29 : /[MW@]/.test(char) ? 0.9 : 0.55), 0) * size * 20;
        for (const word of line.trim().split(/\s+/)) {
            const advance = wordWidth(word);
            const space = used ? size * 6 : 0;
            if (used && used + space + advance > width) {
                total++;
                used = 0;
            }
            const wrapped = Math.max(0, Math.ceil(advance / Math.max(1, width)) - 1);
            total += wrapped;
            used += advance - wrapped * width + (used ? space : 0);
        }
        return total + 1;
    }, 0);
    let fit, measured;
        for (const [fontSize, tableLine, bodyLine] of [[10, 276, 276], [10, 240, 240],
        [9.5, 240, 240], [9, 240, 240], [8.5, 240, 240]]) {
        const lineHeight = (count, size, spacing) => Math.ceil(count * size * 23.5 * spacing / 240);
        fit = { fontSize, tableLine, bodyLine, lines,
            bodyHeight: count => lineHeight(count, fontSize, bodyLine),
            tableHeight: (count, size = fontSize) => lineHeight(count, size, tableLine) };
        measured = measure(fit);
        if (measured.height + measured.gapCount * minGap <= available) break;
    }
    // Giữ một dư an toàn (SAFETY_MARGIN) để lỗi ước lượng của bộ đếm không khiến 1 dòng bị đẩy sang trang sau.
    const SAFETY_MARGIN = 240; // DXA (~0.17 inch)
    const gap = Math.max(minGap,
        Math.min(maxGap,
            Math.floor((available - measured.height - SAFETY_MARGIN) / measured.gapCount)));
    return { ...fit, gap, rowHeight: count => ({ value: fit.bodyHeight(count) + gap, rule: HeightRule.AT_LEAST }) };
}

function t2Cell(children, width, colSpan = 1, opts = {}) {
    const finalChildren = Array.isArray(children) ? children : (children ? [children] : []);
    return new TableCell({
        children: finalChildren.length > 0 ? finalChildren : [new Paragraph({ keepNext: opts.keepNext || false })],
        columnSpan: colSpan,
        width: { size: width, type: WidthType.DXA },
        verticalAlign: opts.vAlign || 'center',
        verticalMerge: opts.verticalMerge,
        shading: opts.shading,
        margins: opts.margins || { top: 45, bottom: 45, left: 100, right: 100 },
        borders: opts.borders || {
            top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID
        },
    });
}

// ─── BALANCE (CÂN ĐIỆN TỬ) HELPERS ─────────────────────────────────────
function isBalanceName(name) {
    const normalized = String(name || '').toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
    return normalized.includes('balance')
        || normalized.includes('can dien tu')
        || normalized.includes('can phan tich')
        || normalized.includes('can ky thuat')
        || /\bcan\b/.test(normalized);
}

function formatMeasurementDecimals(value) {
    return String(value ?? '').replace(/([+-]?\d+)\.(\d+)/g, '$1,$2');
}

function parseBalanceRaw(cert, optsData) {
    const candidates = [];
    if (optsData) candidates.push(optsData.balanceRawData, optsData.raw_data);
    if (cert) candidates.push(cert.RAW_DATA, cert.raw_data);

    for (const candidate of candidates) {
        if (!candidate) continue;
        try {
            const obj = typeof candidate === 'string' ? JSON.parse(candidate) : candidate;
            if (obj && obj.division && Array.isArray(obj.indication)) return obj;
        } catch (e) { /* bỏ qua dữ liệu không hợp lệ */ }
    }
    return null;
}

function parseOvenRaw(cert, optsData) {
    const candidates = [];
    if (optsData) candidates.push(optsData.ovenRawData, optsData.raw_data);
    if (cert) candidates.push(cert.OVEN_RAW_DATA, cert.RAW_DATA, cert.raw_data);
    for (const candidate of candidates) {
        if (!candidate) continue;
        try {
            const obj = typeof candidate === 'string' ? JSON.parse(candidate) : candidate;
            if (obj && Array.isArray(obj.tables) && obj.tables.length) return obj;
        } catch (_) { /* Ignore unrelated or invalid raw data. */ }
    }
    return null;
}

function createOvenRawTables(oven) {
    const sensorCount = 9;
    const format = value => measurementReport.ovenNumber(value);
    const diagram = path.join(BASE_DIR, 'public', 'img', 'oven_sensor_position.png');
    const tables = oven.tables.map(table => ({
        headers: [
            ['Sensor Pos. / Set point', format(table.setPoint) + ' °C'],
            ...Array.from({ length: sensorCount }, (_, index) => [String(index + 1), ''])
        ],
        weights: [25, ...Array(sensorCount).fill(75 / sensorCount)],
        heights: [560, 320],
        keepRowsTogether: true,
        fontSize: 8,
        rows: [
            ['Average value (°C)', table.avg],
            ['Maximum value (°C)', table.max],
            ['Minimum value (°C)', table.min],
            ['Temperature gradient (°C)', [table.gradient]],
            ['Temperature fluctuation (°C)', [table.fluctuation]]
        ].map(([label, values]) => [
            label, ...Array.from({ length: sensorCount }, (_, index) => format(values?.[index]))
        ])
    }));
    return [
        para('Oven Raw Measurement Data', { bold: true, italics: true, keepNext: true }),
        ...(fs.existsSync(diagram) ? [createImageParagraph(diagram, 300, 225, 80, 120)] : []),
        ...createResultTables(tables, true)
    ];
}

function createResultFigures(images, fixedLayout, imageGap = 0) {
    return (images || []).map((line, index) => {
        const imageWidth = line.reduce((sum, image) => sum + image[1], 0);
        const scale = fixedLayout ? Math.min(1, 10440 / imageWidth) : 1;
        return new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: index === 0 ? imageGap * 20 : 0, after: 0, line: 240, lineRule: 'auto' },
            children: line.map(([file, width, height]) => new ImageRun({
                data: fs.readFileSync(path.join(BASE_DIR, 'public', 'img', file)),
                type: file.endsWith('.png') ? 'png' : 'jpg',
                transformation: { width: width * scale / 15, height: height * scale / 15 }
            }))
        });
    });
}

const certificatePageWidth = 11907;
const certificateSideMargin = 720;

let resultLabelMetrics;
function bilingualLabelLines(viRuns, enRuns, width, fontSize) {
    const english = enRuns.map(run => run.text).join('');
    if (/^Crosshead speed\b/i.test(english)) return [viRuns, enRuns];

    const combined = [...viRuns, { text: ' / ' }, ...enRuns];
    resultLabelMetrics ||= new PDFDocument({ autoFirstPage: false });
    const actualSize = fontSize === 10 ? globalT1FontSize : fontSize;
    const labelWidth = combined.reduce((total, run) => {
        const font = run.italics ? 'ariali.ttf' : 'arial.ttf';
        resultLabelMetrics.font(path.join(__dirname, 'fonts', font)).fontSize(actualSize);
        return total + resultLabelMetrics.widthOfString(run.text);
    }, 0);
    return labelWidth + 2 <= width / 20 ? [combined] : [viRuns, enRuns];
}

function resultParameterLines(value, width, fontSize) {
    const lines = String(value ?? '').split(/\r?\n/).flatMap(measurementReport.splitLabelTranslation);
    const [vi, en, ...rest] = lines;
    const englishRuns = en ? measurementReport.labelRuns(en) : [];
    if (!vi || measurementReport.isEnglishLabel(vi) || !englishRuns.some(run => run.italics)) {
        return lines.map(line => measurementReport.labelRuns(line).map(run => ({ ...run, bold: true })));
    }
    // Parameter column: Vietnamese line (bold, marker as bold superscript), English line and unit line (bold italic).
    const marker = /^\(([MC*])\)$/.test(vi.match(/\([MC*]\)\s*$/)?.[0] || '') ? vi.match(/\([MC*]\)\s*$/)[0] : '';
    const viRuns = marker
        ? [{ text: vi.slice(0, vi.length - marker.length).trim(), bold: true }, { text: marker, superScript: true, bold: true }]
        : [{ text: vi, bold: true }];
    return [
        viRuns,
        englishRuns.map(run => ({ ...run, bold: true, italics: true })),
        ...rest.map(line => measurementReport.labelRuns(line).map(run => ({ ...run, bold: true, italics: true })))
    ];
}

function createTearingResults(points) {
    const config = measurementReport.tearingProfile;
    const { table, tables, customTables } = createTearingTable(points);
    if (customTables) return createResultTables(customTables, true);
    const extraTables = measurementReport.tables(config, points).map((extra, index) => ({
        ...extra, rows: extra.rows.slice(tables[index].tearingSlots.length)
    })).filter(extra => extra.rows.length);
    return [table, ...createResultTables(extraTables, true)];
}

function createResultTables(tables, fixedLayout = false) {
    return tables.flatMap((table, tableIndex) => {
        if (!table.headers) return createResultFigures(table.images, fixedLayout, table.imageGap);
        const contentWidth = certificatePageWidth - 2 * certificateSideMargin;
        const widths = table.widths || table.weights.map(weight => Math.round(weight * contentWidth / 100));
        if (!table.widths) {
            widths[widths.length - 1] += contentWidth - widths.reduce((sum, width) => sum + width, 0);
        }
        const tableWidth = widths.reduce((sum, width) => sum + width, 0);
        const height = value => value ? { value, rule: HeightRule.AT_LEAST } : undefined;
        const fontSize = table.fontSize ?? (table.widths ? 10 : 9);
        const alignment = table.topLeft ? AlignmentType.LEFT : AlignmentType.CENTER;
        const vAlign = table.topLeft ? 'top' : 'center';
        const cellSpacing = fixedLayout ? { before: 0, after: 0, line: 240, lineRule: 'auto' } : undefined;
        const cellMargins = table.cellPadding ? {
            top: table.cellPadding.vertical * 20, bottom: table.cellPadding.vertical * 20,
            left: table.cellPadding.horizontal * 20, right: table.cellPadding.horizontal * 20
        } : fixedLayout ? { top: 0, bottom: 0, left: 65, right: 65 } : undefined;
        const rows = [
            new TableRow({
                height: height(table.heights?.[0]),
                tableHeader: true,
                children: table.headers.flatMap(([vi, en, unit], col) => table.mergedProgramHeader && col === 1 ? [] : [t2Cell([
                    para(vi, { fontSize: table.headerFontSizes?.[col] ?? fontSize, bold: true, alignment, keepNext: !!table.widths, spacing: cellSpacing }),
                    para(en, { fontSize: table.headerFontSizes?.[col] ?? fontSize, bold: !!table.widths, italics: !table.pressureTesterGrid || col < table.headers.length - 1, alignment, keepNext: !!table.widths, spacing: cellSpacing }),
                    ...(unit ? [para(unit, { fontSize: table.headerFontSizes?.[col] ?? fontSize, bold: !!table.widths, italics: !!table.widths && !table.pressureTesterGrid, alignment, keepNext: !!table.widths, spacing: cellSpacing })] : [])
                ], widths[col] + (table.mergedProgramHeader && col === 0 ? widths[1] : 0), table.mergedProgramHeader && col === 0 ? 2 : 1, { keepNext: true, margins: cellMargins, vAlign,
                    shading: table.headerFill || table.pressureTesterGrid ? { fill: table.headerFill || 'F2F2F2' } : undefined })])
            }),
            ...(table.rows.length ? table.rows : [Array(table.headers.length).fill('')]).map((row, index) => new TableRow({
                cantSplit: fixedLayout,
                height: table.headerFill && !table.cellPadding ? { value: 288, rule: HeightRule.EXACT }
                    : height(table.heights?.[index + 1] || table.heights?.[1]),
                children: row.map((value, col) => {
                    const span = measurementReport.cellSpan(table, index, col);
                    const verticalMerge = span > 1 ? VerticalMergeType.RESTART : span === 0 ? VerticalMergeType.CONTINUE : undefined;
                    const size = col === table.pointColumn ? 10 : fontSize;
                    const horizontalMargins = cellMargins ? cellMargins.left + cellMargins.right : 200;
                    const leftLabel = table.leftAlignedLabels && table.labelColumns?.includes(col);
                    const lines = table.labelColumns?.includes(col)
                        ? leftLabel ? String(value).split('\n').map(line => measurementReport.labelRuns(line))
                            : resultParameterLines(value, widths[col] - horizontalMargins, size)
                        : String(value ?? '').split('\n');
                    const paragraphs = lines.map(line => para(line, {
                        fontSize: size, alignment: leftLabel ? AlignmentType.LEFT : alignment, spacing: cellSpacing,
                        bold: (table.pressureTesterGrid || table.boldLastColumn) && col === row.length - 1,
                        keepNext: (table.keepRowsTogether || Boolean(table.widths) && !table.headerFill) && index < table.rows.length - 1
                    }));
                    if (row.section) {
                        return t2Cell([para(measurementReport.labelRuns(value), {
                            fontSize, bold: true, alignment: AlignmentType.LEFT, keepNext: true, spacing: cellSpacing
                        })], tableWidth, widths.length, { margins: cellMargins, vAlign });
                    }
                    return t2Cell(span ? paragraphs : [], widths[col], 1, { verticalMerge, margins: cellMargins, vAlign });
                })
            }))
        ];
        const headingLines = table.heading?.split('\n') || [];
        return [
            ...(headingLines.length ? headingLines.map((line, index) => para(measurementReport.labelRuns(line), {
                fontSize: table.headingFontSize ?? 10, bold: true, keepNext: true,
                pageBreakBefore: table.startOnNewPage && index === 0,
                spacing: {
                    ...cellSpacing,
                    ...(table.headingGaps ? { line: line.startsWith('(*') ? 324 : 259, lineRule: 'auto' } : {}),
                    ...((table.topLeft || table.pressureTesterGrid) && tableIndex > 0 && index === 0 && !table.startOnNewPage ? { before: table.pressureTesterGrid ? 100 : 240 } : {}),
                    ...((table.wordTableGap || table.extraTableGap) && tableIndex > 0 && index === 0 && !table.startOnNewPage
                        ? { before: (table.wordTableGap || table.extraTableGap) * 20 } : {}),
                    after: (table.headingGaps?.[index] ?? (index === headingLines.length - 1 ? measurementReport.tableHeadingGap : 0)) * 20
                }
            })) :
                tableIndex ? [para('', { keepNext: true, spacing: { before: 0, after: 0, line: 150 } })] : []),
            new Table({ rows, columnWidths: widths, width: { size: tableWidth, type: WidthType.DXA },
                layout: fixedLayout ? TableLayoutType.FIXED : undefined, borders: TABLE_BORDER_GRID,
                indent: table.pressureTesterGrid && table.diameterTable ? { size: 120, type: WidthType.DXA }
                    : table.headerFill ? { size: -147, type: WidthType.DXA } : undefined }),
            ...createResultFigures(table.images, fixedLayout)
        ];
    });
}

function createSignatureTable(cert, widths, clearance = signatureClearance) {
    const spacing = { before: 0, after: 0, line: 240, lineRule: 'auto' };
    const labels = [
        ['PHỤ TRÁCH PHÒNG HIỆU CHUẨN', 'HEAD OF CALIBRATION LAB.'],
        ['GIÁM ĐỐC', 'DIRECTOR']
    ];
    const row = (texts, height, keepNext) => new TableRow({
        cantSplit: true,
        height: height ? { value: height, rule: HeightRule.AT_LEAST } : undefined,
        children: texts.map((lines, index) => t1Cell(lines.map((text, line) => para(text, {
            fontSize: 11, bold: true, italics: line === 1,
            alignment: AlignmentType.CENTER, spacing, keepNext
        })), widths[index]))
    });
    return new Table({
        rows: [row(labels, 0, true), row([[''], ['']], clearance, true),
            row([[cert.HEAD_OF_LAB || ''], [cert.DIRECTOR || '']], 278, false)],
        width: { size: widths[0] + widths[1], type: WidthType.DXA },
        columnWidths: widths,
        layout: TableLayoutType.FIXED,
        alignment: AlignmentType.CENTER,
        borders: TABLE_BORDER_NONE
    });
}

// 3 bảng đặc thù của Cân theo mẫu 40. Balance.docx
function createBalanceResultTables(balance) {
    const { balanceDecimals, balanceNumber, formatBalanceNumber, balanceIndicationHeaders,
        balanceIndicationRows, balanceReportLoad } = measurementReport;
    const decimals = balanceDecimals(balance.division);
    const unit = balance.unit || 'g';
    const blocks = [];
    const cellMargins = { top: 60, bottom: 60, left: 80, right: 80 };
    const grid = { top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID };

    const mkHeaderCell = (vi, en, width, unitLabel) => new TableCell({
        children: [
            para(vi, { fontSize: 10, bold: true, alignment: AlignmentType.CENTER }),
            para(en, { fontSize: 10, bold: true, italics: true, alignment: AlignmentType.CENTER }),
            ...(unitLabel ? [para(unitLabel, { fontSize: 10, bold: true, alignment: AlignmentType.CENTER })] : [])
        ],
        width: { size: width, type: WidthType.DXA },
        verticalAlign: 'center',
        shading: { fill: 'F2F2F2' },
        borders: grid,
        margins: cellMargins
    });

    const mkCell = (text, width, opts = {}) => new TableCell({
        children: [para(opts.label ? measurementReport.labelRuns(text) : text, {
            fontSize: 10, bold: !!opts.bold, alignment: AlignmentType.CENTER
        })],
        width: { size: width, type: WidthType.DXA },
        verticalAlign: 'center',
        borders: grid,
        margins: cellMargins
    });

    // ─── 1. Sai lệch của chỉ thị ───
    blocks.push(new Paragraph({
        spacing: { before: 0, after: 80 },
        children: [
            new TextRun({ text: '16.1 Sai lệch của chỉ thị/ ', font, size: 20, bold: true }),
            new TextRun({ text: 'Difference of Indication :', font, size: 20, bold: true, italics: true })
        ]
    }));

    const indicationWidths = [1350, 1800, 1617, 1623, 1440, 1356];
    const indicationRows = [new TableRow({
        tableHeader: true,
        height: { value: 520, rule: HeightRule.AT_LEAST },
        children: balanceIndicationHeaders(unit).map(([vi, en, unitLabel], index) =>
            mkHeaderCell(vi, en, indicationWidths[index], unitLabel))
    })];

    const indication = balanceIndicationRows(balance);
    indication.forEach(row => {
        indicationRows.push(new TableRow({
            height: { value: 300, rule: HeightRule.AT_LEAST },
            children: row.map((value, index) => mkCell(String(value), indicationWidths[index], {
                bold: index === 0 || index === 5
            }))
        }));
    });

    if (!indication.length) {
        indicationRows.push(new TableRow({
            children: [mkCell('Chưa có dữ liệu', indicationWidths.reduce((a, b) => a + b, 0))]
        }));
    }

    blocks.push(new Table({
        rows: indicationRows,
        width: { size: 9186, type: WidthType.DXA },
        columnWidths: indicationWidths,
        indent: { size: 355, type: WidthType.DXA },
        alignment: AlignmentType.CENTER,
        borders: TABLE_BORDER_GRID
    }));

    blocks.push(new Paragraph({ spacing: { before: 0, after: 0, line: 1 }, children: [new TextRun({ text: '', size: 2 })] }));

    // ─── 2. Độ lặp lại ───
    blocks.push(new Paragraph({
        spacing: { before: 160, after: 80 },
        children: [
            new TextRun({ text: '16.2 Độ lặp lại / ', font, size: 20, bold: true }),
            new TextRun({ text: 'Repeatability :', font, size: 20, bold: true, italics: true })
        ]
    }));

    const repeatability = balance.repeatability || {};
    const repeatLoad = repeatability.load !== undefined && repeatability.load !== '' ? repeatability.load : balance.repeatabilityLoad;
    const repeatDecimals = Math.max(decimals, 1);
    const repeatRows = [
        new TableRow({
            tableHeader: true,
            children: [
                mkHeaderCell('Mức cân', `Load (${unit})`, 4680),
                mkHeaderCell(`Độ lệch chuẩn (${unit})`, 'Standard Deviation', 4320)
            ]
        }),
        new TableRow({
            height: { value: 320, rule: HeightRule.AT_LEAST },
            children: [
                mkCell(balanceReportLoad(repeatLoad), 4680),
                mkCell(formatBalanceNumber(repeatability.stdDev, repeatDecimals), 4320)
            ]
        })
    ];

    blocks.push(new Table({
        rows: repeatRows,
        width: { size: 9000, type: WidthType.DXA },
        columnWidths: [4680, 4320],
        indent: { size: 355, type: WidthType.DXA },
        alignment: AlignmentType.CENTER,
        borders: TABLE_BORDER_GRID
    }));

    blocks.push(new Paragraph({ spacing: { before: 0, after: 0, line: 1 }, children: [new TextRun({ text: '', size: 2 })] }));

    // ─── 3. Độ lệch góc ───
    blocks.push(new Paragraph({
        spacing: { before: 160, after: 80 },
        children: [
            new TextRun({ text: '16.3 Độ lệch góc / ', font, size: 20, bold: true }),
            new TextRun({ text: 'Eccentricity :', font, size: 20, bold: true, italics: true })
        ]
    }));

    const eccentricity = balance.eccentricity || {};
    const eccLoad = eccentricity.load !== undefined && eccentricity.load !== '' ? eccentricity.load : balance.eccentricityLoad;
    const ecValues = Array.isArray(eccentricity.values) ? eccentricity.values : [];
    const centerValue = balanceNumber(ecValues[0]);
    const diffs = [];
    let maxDiff = null;
    for (let i = 0; i < 5; i++) {
        let diff = null;
        if (i === 0 && centerValue !== null) diff = 0;
        else {
            const value = balanceNumber(ecValues[i]);
            if (value !== null && centerValue !== null) diff = Math.abs(value - centerValue);
        }
        diffs.push(diff);
        if (i > 0 && diff !== null && (maxDiff === null || diff > maxDiff)) maxDiff = diff;
    }

    const sketchTable = new Table({
        rows: [
            new TableRow({ children: [mkCell('', 500), mkCell('2', 500, { bold: true }), mkCell('', 500)] }),
            new TableRow({ children: [mkCell('1', 500, { bold: true }), mkCell('0', 500, { bold: true }), mkCell('3', 500, { bold: true })] }),
            new TableRow({ children: [mkCell('', 500), mkCell('4', 500, { bold: true }), mkCell('', 500)] })
        ],
        width: { size: 1500, type: WidthType.DXA },
        columnWidths: [500, 500, 500],
        alignment: AlignmentType.CENTER,
        borders: TABLE_BORDER_GRID
    });

    const eccWidths = [3468, 1244, 1243, 1243, 1243, 1243];
    const eccRows = [
        new TableRow({
            height: { value: 300, rule: HeightRule.AT_LEAST },
            children: [
                mkCell('Tải áp dụng / Load (g)', eccWidths[0], { label: true }),
                new TableCell({
                    children: [para(balanceReportLoad(eccLoad), { fontSize: 10, alignment: AlignmentType.CENTER })],
                    columnSpan: 5,
                    width: { size: eccWidths.slice(1).reduce((a, b) => a + b, 0), type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: grid,
                    margins: cellMargins
                })
            ]
        }),
        new TableRow({
            children: [
                mkCell('Sơ đồ / Sketch', eccWidths[0], { label: true }),
                new TableCell({
                    children: [sketchTable, para('0: Tâm — 1: Trái — 2: Trước — 3: Phải — 4: Sau', { fontSize: 8, italics: true, alignment: AlignmentType.CENTER })],
                    columnSpan: 5,
                    width: { size: eccWidths.slice(1).reduce((a, b) => a + b, 0), type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: grid,
                    margins: cellMargins
                })
            ]
        }),
        new TableRow({
            children: [
                mkCell('Vị trí đặt tải/ Load Position', eccWidths[0], { label: true }),
                ...['0', '1', '2', '3', '4'].map((label, i) => mkCell(label, eccWidths[i + 1], { bold: true }))
            ]
        }),
        new TableRow({
            children: [
                mkCell('Sai lệch / Difference (g)', eccWidths[0], { label: true }),
                ...diffs.map(diff => mkCell(diff === null ? '' : formatBalanceNumber(diff, decimals), eccWidths[1]))
            ]
        }),
        new TableRow({
            children: [
                mkCell('Sai lệch lớn nhất so với vị trí số 1 / Max. difference between position 1 & other (g)', eccWidths[0], { label: true }),
                new TableCell({
                    children: [para(maxDiff === null ? '' : formatBalanceNumber(maxDiff, decimals), { fontSize: 10, alignment: AlignmentType.CENTER })],
                    columnSpan: 5,
                    width: { size: eccWidths.slice(1).reduce((a, b) => a + b, 0), type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: grid,
                    margins: cellMargins
                })
            ]
        })
    ];

    blocks.push(new Table({
        rows: eccRows,
        width: { size: 9684, type: WidthType.DXA },
        columnWidths: eccWidths,
        indent: { size: 355, type: WidthType.DXA },
        alignment: AlignmentType.CENTER,
        borders: TABLE_BORDER_GRID
    }));

    return blocks;
}

// ─── Specifications matcher based on instrument name ───────────────────
function getSpecsForInstrument(instName) {
    const name = (instName || '').toLowerCase();
    if (name.includes('ma sát') || name.includes('crocking') || name.includes('crockmaster')) {
        return {
            range: 'Lực tỳ/Downward force: 9 N\nHành trình/Stroke: 104 mm\nĐường kính đầu ma sát: 16 mm\nFinger Diameter\nTốc độ/Speed: --',
            resolution: '--------'
        };
    } else if (name.includes('giặt') || name.includes('washing') || name.includes('wascator')) {
        return {
            range: 'Nhiệt độ/Temperature: (0 ~ 100) °C\nTốc độ vắt/Spin speed: (0 ~ 1000) rpm\nMực nước/Water level: (0 ~ 300) mm',
            resolution: '--------'
        };
    } else if (name.includes('kéo') || name.includes('tensile') || name.includes('linear')) {
        return {
            range: 'Lực/Force: (0 ~ 5) kN\nHành trình/Stroke: (0 ~ 100) mm',
            resolution: '--------'
        };
    } else if (name.includes('cân') || name.includes('balance') || name.includes('scale')) {
        return {
            range: 'Khối lượng/Mass: (0 ~ 220) g',
            resolution: '0.1 mg'
        };
    } else if (name.includes('nhiệt') || name.includes('thermometer') || name.includes('temperature')) {
        return {
            range: 'Nhiệt độ/Temperature: (-50 ~ 300) °C',
            resolution: '0.01 °C'
        };
    }
    return {
        range: '--------',
        resolution: '--------'
    };
}

function cleanParamName(name) {
    if (!name) return '';
    return String(name)
        .replace(/\(x\)/gi, '')
        .replace(/\(X\)/gi, '')
        .trim();
}

// ─── English translation matcher for Table 2 parameter names ───────────
function formatParamParagraphs(paramName, width, alignment = AlignmentType.LEFT, pageBreakBefore = false, keepNext = false) {
    const rawName = String(paramName || '');

    // 1. Third `Tên (C) / English / (Unit)` segment: keep the unit on its own line
    let unit = '';
    const parts = rawName.trim().split(/\r?\n/).flatMap(measurementReport.splitLabelTranslation);
    if (parts.length > 2 && /^\([^()]+\)$/.test(String(parts[2]).trim())) {
        unit = String(parts[2]).trim();
        parts.length = 2;
    }

    // 2. Unit at the end in parentheses
    if (!unit) {
        const unitMatch = rawName.match(/\((mm|rpm|N|g|°C|cpm|mm\/s)\)\s*$/i);
        if (unitMatch) {
            unit = unitMatch[0];
            const last = parts.length - 1;
            parts[last] = parts[last].replace(/\((mm|rpm|N|g|°C|cpm|mm\/s)\)\s*$/i, '').trim();
        }
    }

    // 3. Extract marker (M), (C), or (*)
    let marker = '';
    const markerMatch = parts[0].match(/\(([MC*])\)/);
    if (markerMatch) {
        marker = markerMatch[0];
        parts[0] = parts[0].replace(/\(([MC*])\)/g, '').trim();
    }
    
    // 4. Separate Vietnamese and English parts
    let vi = '';
    let en = '';

    let raw = parts[0];
    if (parts.length > 1) {
        vi = parts[0].trim();
        en = parts.slice(1).join('\n').trim();
    } else if (measurementReport.isEnglishLabel(raw)) {
        vi = raw;
    } else {
        // Match known parameter translations if not split by newline
        const lower = raw.toLowerCase();
        if (lower.includes('hành trình') || lower.includes('stroke')) {
            vi = 'Hành trình ma sát';
            en = 'Stroke length';
        } else if (lower.includes('đường kính') || lower.includes('finger')) {
            vi = 'Đường kính đầu ma sát';
            en = 'Finger diameter';
        } else if (lower.includes('lực tỳ') || lower.includes('downward force')) {
            vi = 'Lực tỳ lên mẫu';
            en = 'Downward Force';
        } else if (lower.includes('tốc độ vắt') || lower.includes('spin speed')) {
            vi = 'Tốc độ vắt';
            en = 'Spin speed';
        } else if (lower.includes('tốc độ') || lower.includes('speed')) {
            vi = 'Tốc độ';
            en = 'Speed';
        } else if (lower.includes('bộ đếm') || lower.includes('counter')) {
            vi = 'Bộ đếm';
            en = 'Counter';
        } else if (lower.includes('mực nước') || lower.includes('water level')) {
            vi = 'Mực nước';
            en = 'Water level';
        } else if (lower.includes('nhiệt độ') || lower.includes('temperature')) {
            vi = 'Nhiệt độ';
            en = 'Temperature';
        } else {
            vi = raw;
            en = '';
        }
    }
    
    const paras = [];
    
    // Line 1: Vietnamese name, bold, plus the (C)/(M)/(*) marker as a bold superscript
    const viRuns = [{ text: vi, bold: true, italics: measurementReport.isEnglishLabel(vi) }];
    if (marker) {
        viRuns.push({ text: marker, superScript: true, bold: true });
    }
    // Line 2: English name, bold and italic
    const enRuns = en
        ? en.split('\n').flatMap(measurementReport.labelRuns).map(run => ({ ...run, bold: true, italics: true }))
        : [];
    const lines = enRuns.length ? [viRuns, enRuns] : [viRuns];
    lines.forEach((runs, index) => paras.push(new Paragraph({
        children: runs.map(run => {
            const { text, ...style } = run;
            return txtRun(text, { fontSize: 10, ...style });
        }),
        alignment, spacing: { before: 0, after: 0 }, pageBreakBefore: index === 0 && pageBreakBefore, keepNext
    })));

    // Line 3: Unit in parentheses, bold and italic, without a leading slash
    if (unit) {
        paras.push(new Paragraph({
            children: [txtRun(unit, { fontSize: 10, bold: true, italics: true })],
            alignment,
            spacing: { before: 0, after: 0 },
            keepNext
        }));
    }
    
    return paras;
}

// Helper to get exact row heights for calibration parameters
function getRowHeightForParam(paramName, tplName = '') {
    const name = (paramName || '').toLowerCase();
    if (name.includes('hành trình') || name.includes('stroke')) return 880;
    if (name.includes('đường kính') || name.includes('finger')) return 800;
    if (name.includes('tốc độ') || name.includes('speed')) return 740;
    if (name.includes('bộ đếm') || name.includes('counter')) return 800;
    return null;
}

// Helper to safely parse and return array of sub-values from slash-separated string
function getSubValues(valStr, count, defaultVal = '') {
    if (!valStr) return Array(count).fill(defaultVal);
    const parts = String(valStr).split('/').map(s => s.trim());
    if (parts.length === 1) return Array(count).fill(parts[0]);
    const res = [];
    for (let i = 0; i < count; i++) {
        res.push(parts[i] !== undefined ? parts[i] : defaultVal);
    }
    return res;
}

function createHeaderTable1(logoData, qrBuffer = null) {
    return new Table({
        rows: [
            new TableRow({
                children: [
                    new TableCell({
                        children: [
                            new Paragraph({
                                alignment: AlignmentType.LEFT,
                                children: logoData ? [
                                    new ImageRun({ data: logoData, type: 'png', transformation: { width: 130, height: 57 } })
                                ] : [new TextRun({ text: 'LABMASTER', font: 'Arial', size: 28, bold: true, color: '008080' })],
                                spacing: { before: 0, after: 0 }
                            }),
                            new Paragraph({
                                alignment: AlignmentType.LEFT,
                                children: [new TextRun({ text: 'ISO/IEC 17025:2017', font: 'Arial', size: 20, bold: false, color: '000000' })],
                                spacing: { before: 20, after: 0 }
                            })
                        ],
                        width: { size: 2547, type: WidthType.DXA },
                        verticalAlign: 'center',
                        borders: { top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE }
                    }),
                    new TableCell({
                        children: [
                            new Paragraph({
                                alignment: AlignmentType.CENTER,
                                children: [new TextRun({ text: 'LabMaster ST Co., Ltd', font: 'Arial', size: 32, bold: true, color: '000000' })],
                                spacing: { before: 0, after: 0 }
                            }),
                            new Paragraph({
                                alignment: AlignmentType.CENTER,
                                children: [new TextRun({ text: 'No.17 street 179, Tang Nhon Phu ward, HCMC', font: 'Arial', size: 18, color: '000000', italics: true })],
                                spacing: { before: 20, after: 0 }
                            }),
                            new Paragraph({
                                alignment: AlignmentType.CENTER,
                                children: [new TextRun({ text: 'Email: sale@labmaster.vn/ Phone: (+84) 938 088 239', font: 'Arial', size: 20, color: '000000', italics: true })],
                                spacing: { before: 20, after: 0 }
                            })
                        ],
                        width: { size: 5953, type: WidthType.DXA },
                        verticalAlign: 'center',
                        borders: { top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE }
                    }),
                    new TableCell({
                        children: qrBuffer ? [
                            new Paragraph({
                                alignment: AlignmentType.CENTER,
                                children: [                                    new ImageRun({ data: qrBuffer, type: 'png', transformation: { width: 80, height: 80 } })],
                                spacing: { before: 0, after: 0 }
                            })
                        ] : [new Paragraph({ children: [] })],
                        width: { size: 1957, type: WidthType.DXA },
                        verticalAlign: 'center',
                        borders: { top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE }
                    })
                ]
            })
        ],
        width: { size: 10457, type: WidthType.DXA },
        columnWidths: [2547, 5953, 1957],
        alignment: AlignmentType.CENTER,
        borders: TABLE_BORDER_NONE
    });
}

function createHeaderTable2(cNo, calDate) {
    // Calculate font size dynamically to prevent overflow / wrapping of Certificate No.
    // Default size is 20 (10pt). Co font size down if it is long.
    let fontSize = 20;
    if (cNo && cNo.length > 8) {
        fontSize = Math.max(11, 20 - (cNo.length - 8) * 1.0);
    }
    fontSize = Math.round(fontSize);

    return new Table({
        rows: [
            new TableRow({
                children: [
                    new TableCell({
                        children: [
                            new Paragraph({
                                alignment: AlignmentType.RIGHT,
                                children: [new TextRun({ text: 'Số GCN/', font: 'Arial' }),
                                    new TextRun({ text: 'Certificate No:', font: 'Arial', italics: true })],
                                spacing: { before: 60, after: 0, line: 276, lineRule: 'auto' }
                            })
                        ],
                        width: { size: 4000, type: WidthType.DXA },
                        borders: { top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE }
                    }),
                    new TableCell({
                        children: [
                            new Paragraph({
                                alignment: AlignmentType.LEFT,
                                children: [new TextRun({ text: cNo, font: 'Arial', size: fontSize, bold: true })],
                                spacing: { before: 60, after: 0, line: 276, lineRule: 'auto' }
                            })
                        ],
                        width: { size: 2000, type: WidthType.DXA },
                        noWrap: true,
                        borders: { top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE }
                    }),
                    new TableCell({
                        children: [
                            new Paragraph({
                                alignment: AlignmentType.LEFT,
                                children: [new TextRun({ text: 'Ngày cấp/', font: 'Arial' }),
                                    new TextRun({ text: 'Date of issue:', font: 'Arial', italics: true })],
                                spacing: { before: 60, after: 0, line: 276, lineRule: 'auto' }
                            })
                        ],
                        width: { size: 2400, type: WidthType.DXA },
                        borders: { top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE }
                    }),
                    new TableCell({
                        children: [
                            new Paragraph({
                                alignment: AlignmentType.LEFT,
                                children: [new TextRun({ text: parseDate(calDate || ''), font: 'Arial', bold: true })],
                                spacing: { before: 60, after: 0, line: 276, lineRule: 'auto' }
                            })
                        ],
                        width: { size: 2815, type: WidthType.DXA },
                        borders: { top: BORDER_NONE, bottom: BORDER_NONE, left: BORDER_NONE, right: BORDER_NONE }
                    })
                ]
            })
        ],
        width: { size: 11215, type: WidthType.DXA },
        columnWidths: [4395, 1423, 2409, 2988],
        indent: { size: -289, type: WidthType.DXA },
        alignment: AlignmentType.CENTER,
        borders: TABLE_BORDER_NONE
    });
}

// ─── MAIN ──────────────────────────────────────────────────────────
async function main(opts) {
    try {
        const compositeCNo = (opts && opts.certNo) || certNo;
        if (!compositeCNo) {
            if (require.main === module) { console.error('Lỗi: node generate_docx.js <CERT_NO> [download_url]'); process.exit(1); }
            else throw new Error('Lỗi: node generate_docx.js <CERT_NO> [download_url]');
        }
        
        const dUrl = (opts && opts.downloadUrl) || downloadUrl || '';
        const eqName = (opts && opts.equipmentName) || equipmentName || '';
        const accMethods = (opts && opts.accreditedMethods) || []; // danh sách máy/phép thử được công nhận (STT + tên + mã QT)
        
        let cNo = compositeCNo;
        if (eqName && cNo.endsWith('_' + eqName)) {
            cNo = cNo.substring(0, cNo.length - eqName.length - 1);
        }
        
        let finalDUrl = dUrl;
        if (!finalDUrl) {
            const baseUrl = getPublicBaseUrl();
            if (baseUrl) {
                const safeName = compositeCNo.replace(/[^a-zA-Z0-9]/g, '_');
                finalDUrl = baseUrl + (process.env.VERCEL ? '/api/static/' : '/static/') + 'GCN_' + safeName + '.docx';
            } else {
                const errMsg = 'Thiếu downloadUrl và PUBLIC_URL — không thể tạo QR download hợp lệ. Vui lòng set biến môi trường PUBLIC_URL hoặc truyền downloadUrl.';
                if (require.main === module) { console.error('LỖI: ' + errMsg); process.exit(1); }
                else throw new Error(errMsg);
            }
        }
        
        const STATIC_DIR = process.env.VERCEL ? require('os').tmpdir() : path.join(BASE_DIR, 'static');
        if (!fs.existsSync(STATIC_DIR)) fs.mkdirSync(STATIC_DIR, { recursive: true });
        const SAFE_NAME   = compositeCNo.replace(/[^a-zA-Z0-9]/g, '_');
        const outputName = opts && typeof opts.filename === 'string' ? path.basename(opts.filename) : `GCN_${SAFE_NAME}.docx`;
        if (!outputName.toLowerCase().endsWith('.docx')) throw new Error('Invalid DOCX output filename.');
        const OUTPUT_FILE = path.join(STATIC_DIR, outputName);
        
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

        let cert = null;
        let points = [];
        let standards = [];

        if (opts && opts.data) {
            cert = mapDataToCert(opts.data, cNo);
            points = mapDataToPoints(opts.data.points);
            standards = Array.isArray(opts.data.standards) ? mapDataToStandards(opts.data.standards) : undefined;
        } else {
            cert = await dbGet(`SELECT * FROM CERTIFICATES WHERE CERT_NO = ?`, [compositeCNo]);
            if (!cert && compositeCNo !== cNo) {
                cert = await dbGet(`SELECT * FROM CERTIFICATES WHERE CERT_NO = ?`, [cNo]);
            }
            if (!cert) {
                const errMsg = 'Lỗi: Không tìm thấy dữ liệu cho mã [' + compositeCNo + '].';
                if (require.main === module) { console.error(errMsg); process.exit(1); }
                else throw new Error(errMsg);
            }
            cert = toUpperKeys(cert);

            if (eqName) {
                points = await dbAll(`SELECT * FROM CALIBRATION_POINTS WHERE CERT_NO = ? AND EQUIPMENT_NAME = ? ORDER BY ID ASC`, [compositeCNo, eqName]);
            } else {
                points = await dbAll(`SELECT * FROM CALIBRATION_POINTS WHERE CERT_NO = ? ORDER BY ID ASC`, [compositeCNo]);
            }
            points = toUpperKeys(points);

            standards = toUpperKeys(await dbAll(`SELECT * FROM CERTIFICATE_STANDARDS WHERE CERT_NO = ? ORDER BY ID ASC`, [cert.CERT_NO]));
        }

        let tpl = null;
        const names = [eqName, cert.INSTRUMENT_NAME_EN, cert.INSTRUMENT_NAME];
        const isMartindale = names.some(name => /\bmartindale\b/i.test(name || ''));
        const numberedName = names.find(name => /^Martindale - [369]$/i.test(name || ''))
            || (names.some(measurementReport.isMartindale9) ? measurementReport.martindale9.name : undefined);
        if (isMartindale && cert.EQUIPMENT_ID) {
            tpl = await dbGet('SELECT * FROM EQUIPMENT_TEMPLATES WHERE EQUIPMENT_ID = ?', [cert.EQUIPMENT_ID]);
        }
        const templateName = isMartindale ? numberedName : eqName;
        if (!tpl && templateName) {
            tpl = await dbGet(`SELECT * FROM EQUIPMENT_TEMPLATES WHERE NAME = ? OR EQUIPMENT_ID = ?`, [templateName, templateName]);
        }
        if (!tpl && !isMartindale) {
            let cleanName = (cert.INSTRUMENT_NAME || '').replace(/[\s_]+/g, ' ').replace(/ thử/gi, '').replace(/mater/gi, 'meter').trim();
            tpl = await dbGet(`SELECT * FROM EQUIPMENT_TEMPLATES WHERE NAME = ? OR NAME_VI = ? OR NAME = ? OR REPLACE(NAME_VI, ' thử', '') = ? OR REPLACE(NAME, 'mater', 'meter') = ?`, [cert.INSTRUMENT_NAME, cert.INSTRUMENT_NAME, cert.INSTRUMENT_NAME_EN, cleanName, cleanName]);
        }
        if (tpl) tpl = toUpperKeys(tpl);
        cert = measurementReport.applyBalanceCertificateDefaults(cert, eqName, tpl?.NAME);

        const jis = measurementReport.jis;
        if ([eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN].includes(jis.name) || cert.EQUIPMENT_ID === 'EQ-000005') {
            cert.INSTRUMENT_NAME = jis.nameVi;
            cert.INSTRUMENT_NAME_EN = jis.name;
            points = measurementReport.withJisHammer(points);
            standards = await resolveStoredStandards(cert, standards, eqName, jis.standardIds);
        } else {
            standards = await resolveStoredStandards(cert, standards, eqName, tpl?.STANDARDS_USED);
        }

        points = measurementReport.averageReportPoints(points);
        points = measurementReport.withMieleWasherReferences(points, ...names, tpl?.NAME, cert.EQUIPMENT_ID);
        const mieleWasher = [...names, tpl?.NAME, cert.EQUIPMENT_ID].some(measurementReport.isMieleWasher);
        if (mieleWasher) {
            cert.INSTRUMENT_NAME = measurementReport.mieleWasherName(cert.INSTRUMENT_NAME, 'EQ-000024');
            cert.INSTRUMENT_NAME_EN = measurementReport.mieleWasherName(cert.INSTRUMENT_NAME_EN, 'EQ-000024');
        }
        points = measurementReport.withWascatorPoints(points, ...names, tpl?.NAME, cert.EQUIPMENT_ID);

        // Dữ liệu thô của Cân (nếu có) — dùng cho 3 bảng đặc thù ở Mục 16
        const balanceData = parseBalanceRaw(cert, opts && opts.data);
        const mullenProfile = measurementReport.mullenResultsProfile([...names, tpl?.NAME], points);
        const reportProfile = mullenProfile
            || measurementReport.phMeterResultsProfile([...names, tpl?.NAME, cert.EQUIPMENT_ID], points)
            || resolveEquipmentReportProfile(tpl?.REPORT_PROFILE, eqName, tpl?.NAME, cert.INSTRUMENT_NAME_EN, cert.EQUIPMENT_ID);
        const ovenData = parseOvenRaw(cert, opts && opts.data);
        let specRange = '';
        let specResolution = '';
        if (cert && cert.SPEC_RANGE) {
            specRange = cert.SPEC_RANGE;
            specResolution = cert.SPEC_RESOLUTION || '--------';
        } else if (tpl && tpl.SPEC_RANGE) {
            specRange = tpl.SPEC_RANGE;
            specResolution = tpl.SPEC_RESOLUTION || '--------';
        } else {
            const specsDefault = getSpecsForInstrument(cert.INSTRUMENT_NAME);
            specRange = specsDefault.range;
            specResolution = specsDefault.resolution;
        }
        specResolution = cert.SPEC_RESOLUTION || specResolution;
        if (reportProfile?.lightbox) {
            specRange = measurementReport.lightboxSpecification(reportProfile, points);
            specResolution = '';
            if (!/^LIGHT-/i.test(String(cert.PROCEDURE || '').trim())) {
                cert.PROCEDURE = tpl?.PROCEDURE || 'LIGHT-01:2026';
                cert.REF_STANDARD = tpl?.REF_STANDARD || 'AATCC EP9';
            }
        }
        const specs = {
            range: measurementReport.normalizeSpecRange(reportProfile, measurementReport.normalizeBilingualRange(specRange)),
            resolution: specResolution
        };

        // Generate QR code if download URL provided
        let qrBuffer = null;
        if (finalDUrl) {
            try {
                qrBuffer = await QRCode.toBuffer(finalDUrl, { width: 120, margin: 1, color: { dark: '#000000', light: '#ffffff' } });
            } catch(e) { /* ignore QR errors */ }
        }

        // ═══════════════════════════════════════════════════════════════
        //  LOAD LOGO AND ACCREDITATION (VILAS) IMAGES
        // ═══════════════════════════════════════════════════════════════
                const logoPath = path.join(BASE_DIR, 'public', 'img', 'logo_240.png');
        let logoData = null;
        try {
            if (fs.existsSync(logoPath)) {
                logoData = fs.readFileSync(logoPath);
            }
        } catch (e) { /* ignore */ }

        // ═══════════════════════════════════════════════════════════════
        //  HEADER — dùng 1 header chung cho mọi trang (Có QR)
        // ═══════════════════════════════════════════════════════════════
        function createHeaderChildren(logoData, qrBuffer = null) {
            return [
                createHeaderTable1(logoData, qrBuffer),
                new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                        new TextRun({
                            text: 'GIẤY CHỨNG NHẬN HIỆU CHUẨN – ĐO LƯỜNG',
                            font: 'Arial',
                            size: 32,
                            bold: true,
                            color: '008080'
                        })
                    ],
                    spacing: { after: 0, line: 276, lineRule: 'auto' }
                }),
                new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                        new TextRun({
                            text: 'CERTIFICATE OF CALIBRATION – MEASUREMENT',
                            font: 'Arial',
                            size: 24,
                            bold: true,
                            italics: true,
                            color: '008080'
                        })
                    ],
                    spacing: { after: 0, line: 276, lineRule: 'auto' }
                }),
                new Paragraph({
                    spacing: { after: 0, line: 276, lineRule: 'auto' }
                }),
                createHeaderTable2(cNo, cert.CAL_DATE)
            ];        }

        const headerCommon = new Header({
            children: createHeaderChildren(logoData, qrBuffer)
        });

        // ═══════════════════════════════════════════════════════════════
        //  FOOTER
        // ═══════════════════════════════════════════════════════════════
        // Footer (giống file mẫu: bảng 3 cột không border + 1 line ngang bên dưới)
        const heatPress = measurementReport.isHeatPress(cert.EQUIPMENT_ID, tpl?.NAME, ...names);
        const createFooter = (leadingContent = [], bottomSpacing = 220) => new Footer({
            children: [
                ...leadingContent,
                new Paragraph({
                    border: {
                        bottom: {
                            style: BorderStyle.SINGLE,
                            size: 4,
                            color: '7F7F7F',
                            space: 6
                        }
                    },
                    spacing: { before: 0, after: 100 },
                    children: [new TextRun("")]
                }),
                new Table({
                    rows: [
                        new TableRow({
                            children: [
                                new TableCell({
                                    children: [
                                        new Paragraph({
                                            alignment: AlignmentType.LEFT,
                                            children: [
                                                new TextRun({
                                                    text: 'www.labmaster.vn',
                                                    font: 'Arial',
                                                    size: 22,
                                                    italics: true,
                                                })
                                            ],
                                            spacing: { before: 0, after: bottomSpacing }
                                        })
                                    ],
                                    width: { size: 2547, type: WidthType.DXA },
                                    borders: TABLE_BORDER_NONE,
                                    margins: { top: 0, bottom: 0, left: 0, right: 0 }
                                }),
                                new TableCell({
                                    children: [
                                        new Paragraph({
                                            alignment: AlignmentType.LEFT,
                                            children: [
                                                new TextRun({
                                                    text: 'Textile – Footwear – Leather - Children product Safety Tester',
                                                    font: 'Arial',
                                                    size: 20,
                                                    italics: true,
                                                })
                                            ],
                                            spacing: { before: 0, after: bottomSpacing }
                                        })
                                    ],
                                    width: { size: 5812, type: WidthType.DXA },
                                    borders: TABLE_BORDER_NONE,
                                    margins: { top: 0, bottom: 0, left: 0, right: 0 }
                                }),
                                new TableCell({
                                    children: [
                                        new Paragraph({
                                            alignment: AlignmentType.RIGHT,
                                            children: [
                                                new TextRun({
                                                    text: 'Trang/',
                                                    font: 'Arial',
                                                    size: 20,
                                                }),
                                                new TextRun({ text: 'Page: ', font: 'Arial', size: 20, italics: true }),
                                                new TextRun({
                                                    children: [PageNumber.CURRENT],
                                                    font: 'Arial',
                                                    size: 20,
                                                }),
                                                new TextRun({
                                                    text: ' / ',
                                                    font: 'Arial',
                                                    size: 20,
                                                }),
                                                new TextRun({
                                                    children: [PageNumber.TOTAL_PAGES],
                                                    font: 'Arial',
                                                    size: 20,
                                                })
                                            ],
                                            spacing: { before: 0, after: bottomSpacing }
                                        })
                                    ],
                                    width: { size: 2098, type: WidthType.DXA },
                                    borders: TABLE_BORDER_NONE,
                                    margins: { top: 0, bottom: 0, left: 0, right: 0 }
                                })
                            ]
                        })
                    ],
                    width: { size: 10457, type: WidthType.DXA },
                    columnWidths: [2547, 5812, 2098],
                    alignment: AlignmentType.CENTER,
                    borders: TABLE_BORDER_NONE
                })
            ]
        });

        // ═══════════════════════════════════════════════════════════════
        //  BODY CHILDREN — Trang 1: letterhead (logo + company + QR to 80x80)
        //  TRONG BODY (không phải Header) để QR chỉ xuất hiện 1 lần duy nhất
        //  Header trang 1 để rỗng (titlePage), Header trang 2+ có letterhead không QR
        // ═══════════════════════════════════════════════════════════════
                const children = [];

        // Determine instDisplay early for dynamic line estimation
        const martindaleName = /^Martindale - [369]$/i.test(tpl?.NAME || '') ? tpl.NAME : numberedName;
        const martindale9 = measurementReport.isMartindale9(martindaleName) ? measurementReport.martindale9 : null;
        const bodyCell = (content, width, span, options) => t1Cell(content, width, span,
            martindale9 ? { ...options, vAlign: 'top' } : options);
        let instVi = martindale9?.nameVi || martindaleName || cert.INSTRUMENT_NAME || (tpl && tpl.NAME_VI) || '–';
        if (tpl && tpl.NAME === 'Auto Crocking Meter' && !/tự động|tu dong/i.test(instVi)) instVi += ' – Tự động';
        const randomTumbleName = measurementReport.randomTumbleName(cert.EQUIPMENT_ID, tpl?.NAME, eqName, cert.INSTRUMENT_NAME_EN);
        const compactFirstPage = measurementReport.isIciPillingAndSnaggingTester(cert.EQUIPMENT_ID, tpl?.NAME, ...names);
        let instEn = martindale9?.nameEn || martindaleName || randomTumbleName || cert.INSTRUMENT_NAME_EN || '';
        if (!instEn && tpl) {
            instEn = tpl.NAME_EN || tpl.name_en || (tpl.NAME ? tpl.NAME.replace(/^\d+\.\d*\s*/, '').trim() : '');
        }

        // ─── DYNAMIC SPACER AND FONT SIZE CALCULATION FOR TABLE 1 ───
        // HARD CAP: truncate variable-length fields to prevent overflow
        const MAX_NAME_LEN = 200;    // Customer name ~200 chars
        const MAX_ADDR_LEN = 300;    // Customer address ~300 chars
        const MAX_INST_LEN = 150;    // Instrument name ~150 chars
        const MAX_PROC_LEN = 300;    // Procedure ~300 chars
        const MAX_REF_LEN  = 200;    // Ref standard ~200 chars
        const MAX_STD_LEN  = 100;    // Standard eq name ~100 chars

        const nameText = truncateText(cert.CUSTOMER_NAME || '', MAX_NAME_LEN);
        const addressText = truncateText(cert.CUSTOMER_ADDRESS || '', MAX_ADDR_LEN);
        const displayInstVi = truncateText(measurementReport.mieleWasherName(instVi, cert.EQUIPMENT_ID), MAX_INST_LEN);
        const displayInstEn = truncateText(instEn, MAX_INST_LEN);
        const specsTemp = specs;
        const specRangeText = martindale9?.specRange || specsTemp.range || '';
        const procedureText = truncateText(cert.PROCEDURE || '', MAX_PROC_LEN);
        const referenceStandard = cert.REF_STANDARD || tpl?.REF_STANDARD || '';
        const refStandardText = truncateText(reportProfile?.hydrostatic
            ? measurementReport.normalizeReferenceStandard(referenceStandard, 'EQ-000020')
            : referenceStandard, MAX_REF_LEN);

        // Truncate standards names too
        for (let i = 0; i < standards.length; i++) {
            if (standards[i]) {
                standards[i].EQ_NAME = truncateText(standards[i].EQ_NAME, MAX_STD_LEN);
            }
        }

        // Also apply the truncation to actual display data used in Table 1 cells
        // (These are truncated versions for display)
        const displayCustomerName = nameText;
        const displayCustomerAddress = addressText;
        const displayProcedure = procedureText;
        const displayRefStandard = refStandardText;

        const balanceLayout = measurementReport.isBalanceInstrument(cert.EQUIPMENT_ID, tpl?.NAME, ...names);
        const specArgs = [specRangeText, martindale9 ? '' : specs.resolution, displayProcedure,
            displayRefStandard, accMethods, Boolean(martindale9), Boolean(randomTumbleName), compactFirstPage, Boolean(reportProfile?.aatccWasher), balanceLayout, Boolean(reportProfile?.lightbox)];
        const calipers = reportProfile?.calipers;
        const standardWidths = calipers ? [2800, 2016, 2241, 2241, 1906] : [2132, 2349, 2241, 2241, 2241];
        const stdDataRows = standards.filter(s => s && (s.EQ_NAME || s.EQ_CODE));
        const rowLineCounts = fit => {
            const count = (value, width) => fit.lines(value, width - 240, fit.fontSize);
            const customer = count(displayCustomerName, 9072) + count(displayCustomerAddress, 9072);
            return [
                Math.max(2, customer),
                Math.max(2, count(displayInstVi, 9072) + (displayInstEn ? count(displayInstEn, 9072) : 0)),
                Math.max(2, count(cert.MANUFACTURER, 4536), count(cert.MODEL, 2698)),
                Math.max(2, count(cert.EQUIPMENT_ID, 4536), count(cert.SERIAL_NUMBER, 2698)),
                Math.max(3, customer),
                2,
                Math.max(3, count(cert.TEMP_ENV, 2273), count(cert.HUMI_ENV, 1706)),
                1
            ];
        };
        const customerTopPadding = 140; // 7 pt below the certificate number.
        const pageFit = fitCertificateFirstPage(fit => {
            const counts = rowLineCounts(fit);
            const standardsHeight = stdDataRows.reduce((height, std) => {
                const { EQ_NAME: name, STD_CERT_NO: certNo, LINK: trace, VALIDITY: due } = std;
                const lines = [name, std.EQ_CODE, certNo, trace, displayStandardDueDate(due)]
                    .map((value, index) => index === 0 && measurementReport.isF1WeightSetName(name) ? 1 : fit.lines(value, calipers ? standardWidths[index] - 240 : index === 0 ? 1892 : 2001, fit.fontSize));
                return height + fit.tableHeight(Math.max(...lines));
            }, fit.tableHeight(2));
            const height = customerTopPadding + counts.reduce((sum, count) => sum + fit.bodyHeight(count), 0)
                + specificationRows(...specArgs, fit, true) + standardsHeight;
            return { height, gapCount: counts.length };
        }, compactFirstPage ? 500 : 540);
        const rowHeight = rowLineCounts(pageFit).map(pageFit.rowHeight);
        globalT1FontSize = pageFit.fontSize;

        const t1Rows = [];
        const firstPagePara = (text, options = {}) => para(text, {
            ...options, spacing: { before: 0, after: 0, line: pageFit.bodyLine, lineRule: 'auto' }
        });
        const standardPara = (text, options) => para(text, {
            ...options, spacing: { before: 0, after: 0, line: pageFit.tableLine, lineRule: 'auto' }
        });

        // Row 1: Customer Name & Address
        const customerCell = { vAlign: 'top', margins: { top: customerTopPadding, bottom: 0, left: 120, right: 120 } };
        t1Rows.push(new TableRow({
            height: { ...rowHeight[0], value: rowHeight[0].value + customerTopPadding },
            children: [
                bodyCell([
                    firstPagePara('1. Khách hàng:', { fontSize: 10 }),
                    firstPagePara('Customer', { fontSize: 10, italics: true }),
                ], 2132, 2, customerCell),
                bodyCell([
                    firstPagePara(displayCustomerName, { fontSize: 10, bold: true, alignment: AlignmentType.LEFT }),
                    firstPagePara(displayCustomerAddress, { fontSize: 10, bold: true, alignment: AlignmentType.LEFT }),
                ], 9072, 13, customerCell),
            ]
        }));

        // Row 2: Instrument Name
        t1Rows.push(new TableRow({
            height: rowHeight[1],
            children: [
                bodyCell([
                    firstPagePara('2. Tên thiết bị:', { fontSize: 10 }),
                    firstPagePara('Instrument', { fontSize: 10, italics: true }),
                ], 2132, 2),
                bodyCell([
                    firstPagePara(displayInstVi, { fontSize: 10, bold: true }),
                    displayInstEn ? firstPagePara(displayInstEn, { fontSize: 10, bold: true, italics: heatPress }) : null,
                ].filter(Boolean), 9072, 13),
            ]
        }));

        // Row 3: Manufacturer and Model
        // Use the same grid boundaries and inset as sections 8 and 9.
        const equipmentDetailCell = (content, width, span) => bodyCell(content, width, span, {
            vAlign: 'top',
            margins: { top: 0, bottom: 0, left: 60, right: 40 }
        });
        t1Rows.push(new TableRow({
            height: rowHeight[2],
            children: [
                bodyCell([
                    firstPagePara('3. Nhà sản xuất:', { fontSize: 10 }),
                    firstPagePara('Manufacturer', { fontSize: 10, italics: true }),
                ], 2132, 2, { vAlign: 'top' }),
                bodyCell([
                    firstPagePara(cert.MANUFACTURER || '–', { fontSize: 10 }),
                ], 4253, 5, { vAlign: 'top' }),
                equipmentDetailCell([
                    firstPagePara('5. Kiểu:', { fontSize: 10 }),
                    firstPagePara('Model', { fontSize: 10, italics: true }),
                ], 2268, 4),
                equipmentDetailCell([
                    firstPagePara(cert.MODEL || '–', { fontSize: 10 }),
                ], 2551, 4),
            ]
        }));

        // Row 4: ID and Serial Number
        t1Rows.push(new TableRow({
            height: rowHeight[3],
            children: [
                bodyCell([
                    firstPagePara('4. Mã quản lý ID', { fontSize: 10 }),
                ], 2132, 2, { vAlign: 'top' }),
                bodyCell([
                    firstPagePara(cert.EQUIPMENT_ID || '–', { fontSize: 10 }),
                ], 4253, 5, { vAlign: 'top' }),
                equipmentDetailCell([
                    firstPagePara('6. Số sản xuất:', { fontSize: 10 }),
                    firstPagePara('Serial No.', { fontSize: 10, italics: true }),
                ], 2268, 4),
                equipmentDetailCell([
                    firstPagePara(cert.SERIAL_NUMBER || '–', { fontSize: 10 }),
                ], 2551, 4),
            ]
        }));

        t1Rows.push(...specificationRows(...specArgs, pageFit));

        // Row 7: Place of Performance
        t1Rows.push(new TableRow({
            height: rowHeight[4],
            children: [
                bodyCell([
                    firstPagePara('11. Nơi thực hiện:', { fontSize: 10 }),
                    firstPagePara('Place of Performance', { fontSize: 10, italics: true }),
                ], 2132, 2, compactFirstPage ? { vAlign: 'top' } : undefined),
                bodyCell([
                    firstPagePara(displayCustomerName, { fontSize: 10, bold: true }),
                    firstPagePara(displayCustomerAddress, { fontSize: 10, bold: true }),
                ], 9072, 13, compactFirstPage ? { vAlign: 'top' } : undefined),
            ]
        }));

        // Row 8: Calibration Date & Next Calibration Date
        const scorchDates = measurementReport.isScorchTester(cert.EQUIPMENT_ID, tpl?.NAME, ...names);
        const dateCell = scorchDates
            ? { vAlign: 'top', margins: { top: 0, bottom: 0, left: 120, right: 30 } }
            : { vAlign: 'top' };
        const dateLabel = text => scorchDates ? text.replace(/ /g, '\u00a0') : text;
        t1Rows.push(new TableRow({
            height: rowHeight[5],
            children: [
                bodyCell([
                    firstPagePara(dateLabel('12. Ngày thực hiện:'), { fontSize: 10 }),
                    firstPagePara(dateLabel('Date of performance'), { fontSize: balanceLayout ? 9 : 10, italics: true }),
                ], 2132, 2, dateCell),
                bodyCell([
                    firstPagePara(parseDate(cert.CAL_DATE || ''), { fontSize: 10, fixedFontSize: true, bold: true }),
                ], 4536, 6, { vAlign: 'top' }),
                bodyCell([
                    firstPagePara('13. Ngày thực hiện tiếp theo:'.replace(/ /g, '\u00a0'), { fontSize: 10, fixedFontSize: true }),
                    firstPagePara(dateLabel('Date of next performance'), { fontSize: 10, italics: true }),
                ], 2830, 5, { vAlign: 'top', margins: { top: 0, bottom: 0, left: 120, right: 30 } }),
                bodyCell([
                    firstPagePara(parseDate(measurementReport.nextCalibrationDate(cert.CAL_DATE)), { fontSize: 10, fixedFontSize: true, bold: true }),
                ], 1706, 2, { vAlign: 'top' }),
            ]
        }));

        // Row 9: Environment Conditions
        t1Rows.push(new TableRow({
            height: rowHeight[6],
            children: [
                bodyCell([
                    firstPagePara('14. Điều kiện môi trường :', { fontSize: 10 }),
                    firstPagePara('Environment', { fontSize: 10, italics: true }),
                ], 2132, 2),
                bodyCell([
                    firstPagePara('Nhiệt độ: ', { fontSize: 10 }),
                    firstPagePara('Temperature', { fontSize: 10, italics: true }),
                ], 2263, 1),
                bodyCell([
                    firstPagePara(cert.TEMP_ENV || '–', { fontSize: 10 }),
                ], 2273, 5),
                bodyCell([
                    firstPagePara('Độ ẩm: ', { fontSize: 10 }),
                    firstPagePara('Humidity', { fontSize: 10, italics: true }),
                ], 1838, 2),
                bodyCell([
                    firstPagePara(cert.HUMI_ENV || '–', { fontSize: 10 }),
                ], 2698, 5),
            ]
        }));

        // Row 10: Standards Used Header Label
        t1Rows.push(new TableRow({
            height: rowHeight[7],
            children: [
                bodyCell([
                    firstPagePara([
                        { text: '15. Chuẩn sử dụng / ', fontSize: 10 },
                        { text: 'Standards Used :', fontSize: 10, italics: true },
                    ]),
                ], 11204, 15),
            ]
        }));

        const standardRows = calipers ? [] : t1Rows;
        // Row 11: Standards Column Headers
        standardRows.push(new TableRow({
            children: [
                bodyCell([
                    standardPara('Tên thiết bị', { fontSize: 10 }),
                    standardPara('Name of Standard', { fontSize: 10, italics: true }),
                ], standardWidths[0], calipers ? 1 : 2, { shading: { fill: 'F2F2F2' } }),
                bodyCell([
                    standardPara('Số quản lý', { fontSize: 10 }),
                    standardPara('ID', { fontSize: 10, italics: true }),
                ], standardWidths[1], calipers ? 1 : 2, { shading: { fill: 'F2F2F2' } }),
                bodyCell([
                    standardPara('Số chứng nhận', { fontSize: 10 }),
                    standardPara('Certificate No.', { fontSize: 10, italics: true }),
                ], standardWidths[2], calipers ? 1 : 5, { shading: { fill: 'F2F2F2' } }),
                bodyCell([
                    standardPara('Liên kết chuẩn', { fontSize: 10 }),
                    standardPara('Traceable to', { fontSize: 10, italics: true }),
                ], standardWidths[3], calipers ? 1 : 3, { shading: { fill: 'F2F2F2' } }),
                bodyCell([
                    standardPara('Hiệu lực', { fontSize: 10 }),
                    standardPara('Due date', { fontSize: 10, italics: true }),
                ], standardWidths[4], calipers ? 1 : 3, { shading: { fill: 'F2F2F2' } }),
            ]
        }));

        // Row 12-17: Standards Data Rows (show only rows with data)
        const stdRowCount = Math.max(stdDataRows.length, 1);
        for (let idx = 0; idx < stdRowCount; idx++) {
            const std = stdDataRows[idx];
            const { EQ_NAME: name = '', STD_CERT_NO: certNo = '', LINK: trace = '', VALIDITY: due = '' } = std || {};
            standardRows.push(new TableRow({
                children: [
                    bodyCell(std ? standardPara(measurementReport.isF1WeightSetName(name) ? name.trim().replace(/\s+/g, '\u00a0') : name, {
                        italics: heatPress,
                        fontSize: measurementReport.isF1WeightSetName(name) ? 8
                            : reportProfile?.aatccWasher || mieleWasher && std.EQ_CODE === 'LAB-THERMO.03' ? 8.5 : 10
                    }) : [], standardWidths[0], calipers ? 1 : 2),
                    bodyCell(std ? standardPara(std.EQ_CODE || '', { fontSize: 10 }) : [], standardWidths[1], calipers ? 1 : 2),
                    bodyCell(std ? standardPara(certNo, { fontSize: 10 }) : [], standardWidths[2], calipers ? 1 : 5),
                    bodyCell(std ? standardPara(trace, { fontSize: 10 }) : [], standardWidths[3], calipers ? 1 : 3),
                    bodyCell(std ? standardPara(displayStandardDueDate(due), { fontSize: 10 }) : [], standardWidths[4], calipers ? 1 : 3),
                ]
            }));
        }

        // Assemble Table 1
        children.push(
            new Table({
                rows: t1Rows,
                width: { size: 11204, type: WidthType.DXA },
                columnWidths: [289, 1843, 1676, 258, 1062, 550, 707, 283, 54, 1784, 147, 310, 535, 1248, 458],
                indent: { size: -289, type: WidthType.DXA },
                alignment: AlignmentType.CENTER,
                borders: TABLE_BORDER_NONE
            })
        );

        if (calipers) children.push(new Table({
            rows: standardRows, columnWidths: standardWidths, layout: TableLayoutType.FIXED,
            width: { size: 11204, type: WidthType.DXA }, alignment: AlignmentType.CENTER,
            indent: { size: -289, type: WidthType.DXA }, borders: TABLE_BORDER_NONE
        }));
        globalT1FontSize = 10;
        const isChamber = [...names, cert.EQUIPMENT_ID].some(chamberReport.matches);
        const firstPageFooter = createFooter([
            createSignatureTable(cert, signatureWidths(tpl?.NAME, ...names),
                heatPress ? signatureClearance - 360 : signatureClearance)
        ], heatPress ? 120 : undefined);

        children.push(
            new Paragraph({
                pageBreakBefore: true,
                alignment: AlignmentType.LEFT,
                children: [
                    new TextRun({ text: '16. Kết quả/ ', font: 'Arial', size: isChamber ? 22 : 20, bold: true }),
                    new TextRun({ text: 'Results:', font: 'Arial', size: isChamber ? 22 : 20, bold: true, italics: true }),
                ],
                spacing: { after: (martindale9?.resultsTitleGap ?? 0) * 20, line: 276, lineRule: 'auto' }
            })
        );

        // ─── TABLE 2: Calibration Results Table ───
        const martindaleTables = measurementReport.martindaleTables([tpl?.NAME, ...names], points);
        if (martindaleTables) {
            const pages = measurementReport.martindalePages(martindaleTables, 300, martindaleName);
            pages.forEach((page, index) => {
                if (index > 0) children.push(new Paragraph({
                    pageBreakBefore: true,
                    keepNext: true,
                    spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }
                }));
                children.push(...createResultTables(page.tables, true));
            });
        } else if ([...names, tpl?.NAME].some(measurementReport.isTearingTester)) {
            children.push(...createTearingResults(points));
        } else if (mullenProfile) {
            const { results, extraTables } = createMullenResults(mullenProfile, points);
            for (const { heading, table } of results) {
                children.push(para(measurementReport.labelRuns(heading), { fontSize: 10, bold: true, keepNext: true }), table);
            }
            children.push(...createResultTables(extraTables, true));
        } else if (isChamber) {
            children.push(...createResultTables(chamberReport.tables(points).map((table, index) => ({
                ...table, startOnNewPage: index > 0
            })), true));
        } else if (reportProfile) {
            const tables = measurementReport.tables(reportProfile, measurementReport.filterBySpecRange(reportProfile, points, specs.range));
            if (reportProfile.hydraulic) tables.find(table => table.diameterTable).startOnNewPage = true;
            children.push(...createResultTables(tables, true));
        } else if (ovenData && !balanceData) {
            const ovenResults = measurementReport.ovenTable(ovenData, points);
            children.push(...createResultTables([{
                ...ovenResults,
                weights: [9, 10, 8.5, 10, 11, 10, 10, 11, 10.5, 10],
                headerFontSizes: [9, 9, 7.5]
            }], true));
            children.push(...createOvenRawTables(ovenData));
        } else if (balanceData) {
            // Cân điện tử: 3 bảng Sai lệch chỉ thị / Độ lặp lại / Độ lệch góc
            children.push(...createBalanceResultTables(balanceData));
        } else {
        const t2Rows = [];

        // Table 2 Row 1 (Header) - mathematically aligned with the column width grid
        t2Rows.push(new TableRow({
            height: { value: 770, rule: HeightRule.AT_LEAST },
            tableHeader: true,
            children: [
                new TableCell({
                    children: [
                        para('Thông số', { fontSize: 10, bold: true, alignment: AlignmentType.CENTER, spacing: { before: 20, after: 0 } }),
                        para('Parameter', { fontSize: 10, bold: true, italics: true, alignment: AlignmentType.CENTER, spacing: { before: 0, after: 20 } }),
                    ],
                    columnSpan: 2,
                    width: { size: 3757, type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: { top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID }
                }),
                new TableCell({
                    children: [
                        para('Giá trị đo được', { fontSize: 10, bold: true, characterSpacing: -10, alignment: AlignmentType.CENTER, spacing: { before: 20, after: 0 } }),
                        para('As found value', { fontSize: 10, bold: true, italics: true, characterSpacing: -10, alignment: AlignmentType.CENTER, spacing: { before: 0, after: 20 } }),
                    ],
                    columnSpan: 2,
                    width: { size: 1463, type: WidthType.DXA },
                    margins: { left: 25, right: 25, top: 0, bottom: 0 },
                    verticalAlign: 'center',
                    borders: { top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID }
                }),
                new TableCell({
                    children: [
                        para('ĐKĐBĐ', { fontSize: 10, bold: true, alignment: AlignmentType.CENTER, spacing: { before: 20, after: 0 } }),
                        para('Uncertainty', { fontSize: 10, bold: true, italics: true, alignment: AlignmentType.CENTER, spacing: { before: 0, after: 20 } }),
                    ],
                    columnSpan: 1,
                    width: { size: 1312, type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: { top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID }
                }),
                new TableCell({
                    children: [
                        para('Giá trị tham chiếu', { fontSize: 10, bold: true, alignment: AlignmentType.CENTER, spacing: { before: 20, after: 0 } }),
                        para('Reference Value', { fontSize: 10, bold: true, italics: true, alignment: AlignmentType.CENTER, spacing: { before: 0, after: 20 } }),
                    ],
                    columnSpan: 1,
                    width: { size: 1918, type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: { top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID }
                }),
                new TableCell({
                    children: [
                        para('Dung sai', { fontSize: 10, bold: true, alignment: AlignmentType.CENTER, spacing: { before: 20, after: 0 } }),
                        para('Tolerance', { fontSize: 10, bold: true, italics: true, alignment: AlignmentType.CENTER, spacing: { before: 0, after: 20 } }),
                    ],
                    columnSpan: 2,
                    width: { size: 1207, type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: { top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID }
                }),
                new TableCell({
                    children: [
                        para('Kết luận', { fontSize: 10, bold: true, alignment: AlignmentType.CENTER, spacing: { before: 20, after: 0 } }),
                        para('Conclusion', { fontSize: 10, bold: true, italics: true, alignment: AlignmentType.CENTER, spacing: { before: 0, after: 20 } }),
                    ],
                    columnSpan: 2,
                    width: { size: 1261, type: WidthType.DXA },
                    verticalAlign: 'center',
                    borders: { top: BORDER_GRID, bottom: BORDER_GRID, left: BORDER_GRID, right: BORDER_GRID }
                })
            ]
        }));

        // Table 2 Data Rows
        const hidePointColumn = measurementReport.hideSnaggingCalibrationPoints(points,
            cert.EQUIPMENT_ID, tpl?.NAME, ...names);
        if (points.length === 0) {
            t2Rows.push(new TableRow({
                children: [
                    t2Cell(para('Chưa có dữ liệu', { fontSize: 10, alignment: AlignmentType.CENTER }), 3757, 2),
                    t2Cell(para('–', { fontSize: 10, alignment: AlignmentType.CENTER }), 1463, 2),
                    t2Cell(para('–', { fontSize: 10, alignment: AlignmentType.CENTER }), 1312, 1),
                    t2Cell(para('–', { fontSize: 10, alignment: AlignmentType.CENTER }), 1918, 1),
                    t2Cell(para('–', { fontSize: 10, alignment: AlignmentType.CENTER }), 1207, 2),
                    t2Cell(para('–', { fontSize: 10, alignment: AlignmentType.CENTER }), 1261, 2),
                ]
            }));
        } else {
            const groups = [];
            const groupMap = new Map();
            points.forEach(p => {
                const pn = p.PARAMETER_NAME || '' ;
                let grp = groupMap.get(pn);
                if (!grp) {
                    grp = { name: pn, rows: [] };
                    groupMap.set(pn, grp);
                    groups.push(grp);
                }
                grp.rows.push(p);
            });

            // Draw grouped rows with vertical merges
            groups.forEach(grp => {
                const isMulti = grp.rows.length > 1;
                const groupSize = grp.rows.length;
                
                grp.rows.forEach((p, ri) => {
                    const paramName = p.PARAMETER_NAME || '–';
                    const calPt = String(p.CAL_POINT || '–');
                    const asFound = formatMeasurementDecimals(p.AS_FOUND_VALUE || '–');
                    const unc = formatMeasurementDecimals(p.UNCERTAINTY || '–');
                    const refVal = formatMeasurementDecimals(p.REFERENCE_VALUE || '–');
                    const tol = formatMeasurementDecimals(p.TOLERANCE || '–');
                    const conformity = String(p.CONFORMITY || '–');
                    const exactHeight = getRowHeightForParam(paramName, tpl && tpl.NAME);
                    const pageBreakBefore = false;
                    const keepNext = isMulti && (ri < groupSize - 1);
                    
                    let paramMerge = undefined;
                    
                    if (isMulti) {
                        paramMerge = (ri === 0) ? VerticalMergeType.RESTART : VerticalMergeType.CONTINUE;
                    }
                    
                    if (isMulti) {
                        t2Rows.push(new TableRow({
                            height: { value: exactHeight || 312, rule: HeightRule.AT_LEAST },
                            children: [
                                t2Cell(ri > 0 ? [] : formatParamParagraphs(paramName, hidePointColumn ? 3757 : 2557, AlignmentType.LEFT, pageBreakBefore, keepNext),
                                    hidePointColumn ? 3757 : 2557, hidePointColumn ? 2 : 1, { verticalMerge: paramMerge, keepNext }),
                                ...(hidePointColumn ? [] : [t2Cell([para(calPt, { fontSize: 10, alignment: AlignmentType.CENTER, keepNext })],
                                    1200, 1, { keepNext, margins: { top: 130, bottom: 130, left: 60, right: 60 } })]),
                                t2Cell([para(asFound, { fontSize: 10, alignment: AlignmentType.CENTER, keepNext })], 1463, 2, { keepNext }),
                                t2Cell([para(unc, { fontSize: 10, alignment: AlignmentType.CENTER, keepNext })], 1312, 1, { keepNext }),
                                t2Cell([para(refVal, { fontSize: 10, alignment: AlignmentType.CENTER, keepNext })], 1918, 1, { keepNext }),
                                t2Cell([para(tol, { fontSize: 10, alignment: AlignmentType.CENTER, keepNext })], 1207, 2, { keepNext }),
                                t2Cell([para(conformity, { fontSize: 10, bold: true, alignment: AlignmentType.CENTER, keepNext })], 1261, 2, { keepNext }),
                            ]
                        }));
                    } else {
                        // Single row parameter layout: keep the Cal. Point column the same as multi-point rows
                        t2Rows.push(new TableRow({
                            height: exactHeight ? { value: exactHeight, rule: HeightRule.AT_LEAST } : undefined,
                            children: [
                                t2Cell(formatParamParagraphs(paramName, hidePointColumn ? 3757 : 2557, AlignmentType.LEFT, pageBreakBefore, false),
                                    hidePointColumn ? 3757 : 2557, hidePointColumn ? 2 : 1),
                                ...(hidePointColumn ? [] : [t2Cell([para(calPt, { fontSize: 10, alignment: AlignmentType.CENTER })],
                                    1200, 1, { margins: { top: 130, bottom: 130, left: 60, right: 60 } })]),
                                t2Cell(para(asFound, { fontSize: 10, alignment: AlignmentType.CENTER }), 1463, 2),
                                t2Cell(para(unc, { fontSize: 10, alignment: AlignmentType.CENTER }), 1312, 1),
                                t2Cell(para(refVal, { fontSize: 10, alignment: AlignmentType.CENTER }), 1918, 1),
                                t2Cell(para(tol, { fontSize: 10, alignment: AlignmentType.CENTER }), 1207, 2),
                                t2Cell(para(conformity, { fontSize: 10, bold: true, alignment: AlignmentType.CENTER }), 1261, 2),
                            ]
                        }));
                    }

                    // At the end of the group rows, check if we need to insert Martindale drawing row
                    const isMartindale = tpl && (tpl.NAME || '').toLowerCase().includes('martindale');
                    if (ri === groupSize - 1 && isMartindale && (paramName.includes('Lissajous') || paramName.includes('lissajous'))) {
                        let is60 = false, is24 = false;
                        grp.rows.forEach(row => {
                            const refStr = String(row.REFERENCE_VALUE || '');
                            if (refStr.includes('60.5')) is60 = true;
                            if (refStr.includes('24')) is24 = true;
                        });

                        if (is60) {
                            const img1 = path.join(BASE_DIR, 'public', 'img', 'martindale_1.jpeg');
                            const img2 = path.join(BASE_DIR, 'public', 'img', 'martindale_2.jpeg');
                            const img3 = path.join(BASE_DIR, 'public', 'img', 'martindale_3.jpeg');
                            const img4 = path.join(BASE_DIR, 'public', 'img', 'martindale_4.jpeg');
                            
                            t2Rows.push(new TableRow({
                                children: [
                                    t2Cell([
                                        new Paragraph({
                                            alignment: AlignmentType.CENTER,
                                            spacing: { before: 100, after: 100 },
                                            children: [
                                                new ImageRun({ data: fs.readFileSync(img1), type: getImageType(img1), transformation: { width: 140, height: 140 } }),
                                                new TextRun({ text: "      " }),
                                                new ImageRun({ data: fs.readFileSync(img2), type: getImageType(img2), transformation: { width: 140, height: 140 } })
                                            ]
                                        }),
                                        new Paragraph({
                                            alignment: AlignmentType.CENTER,
                                            spacing: { before: 100, after: 100 },
                                            children: [
                                                new ImageRun({ data: fs.readFileSync(img3), type: getImageType(img3), transformation: { width: 140, height: 140 } }),
                                                new TextRun({ text: "      " }),
                                                new ImageRun({ data: fs.readFileSync(img4), type: getImageType(img4), transformation: { width: 140, height: 140 } })
                                            ]
                                        })
                                    ], 10918, 10)
                                ]
                            }));
                        } else if (is24) {
                            const img5 = path.join(BASE_DIR, 'public', 'img', 'martindale_5.png');
                            t2Rows.push(new TableRow({
                                children: [
                                    t2Cell([
                                        new Paragraph({
                                            alignment: AlignmentType.CENTER,
                                            spacing: { before: 100, after: 100 },
                                            children: [
                                                new ImageRun({ data: fs.readFileSync(img5), type: getImageType(img5), transformation: { width: 160, height: 160 } })
                                            ]
                                        })
                                    ], 10918, 10)
                                ]
                            }));
                        }
                    }
                });
            });
        }

        // Assemble Table 2
        children.push(
            new Table({
                rows: t2Rows,
                width: { size: 10918, type: WidthType.DXA },
                columnWidths: [2557, 1200, 8, 1455, 1312, 1918, 1199, 8, 1253, 8],
                layout: TableLayoutType.FIXED,
                indent: { size: -147, type: WidthType.DXA },
                alignment: AlignmentType.CENTER,
                borders: TABLE_BORDER_GRID
            })
        );

        // Empty small paragraph to prevent Word from merging Table 2 and Table 3
        children.push(
            new Paragraph({
                spacing: { before: 0, after: 0, line: 1 },
                children: [new TextRun({ text: "", size: 2 })]
            })
        );
        } // end non-balance results table

        // ═══════════════════════════════════════════════════════════════
        //  SNAGPOD IMAGE PAGES (matching PDF: pages 4-5 with diagrams)
        // ═══════════════════════════════════════════════════════════════
        const isSnagpod = measurementReport.hasSnagpodDiagrams(cert.EQUIPMENT_ID, tpl?.EQUIPMENT_ID, tpl?.NAME, ...names);
        if (isSnagpod) {
            // Page 4: Snagpod diagrams page
            children.push(new Paragraph({ children: [new PageBreak()] }));
            const snagHexPath = path.join(BASE_DIR, 'public', 'img', 'snagpod_hexagon.png');
            const snagChamberPath = path.join(BASE_DIR, 'public', 'img', 'snagpod_chamber.png');
            const snagPinPath = path.join(BASE_DIR, 'public', 'img', 'snagpod_pin.png');
            
            // Side-by-side table for Hexagon and Chamber
            const hexCellChildren = [];
            const chamberCellChildren = [];
            if (fs.existsSync(snagHexPath)) {
                // maxWidth-only -> chiều cao tự tính theo tỉ lệ gốc (613x587), không bóp méo
                hexCellChildren.push(createImageParagraph(snagHexPath, 220, undefined, 0, 0));
            }
            if (fs.existsSync(snagChamberPath)) {
                // Ảnh dọc 2390x2500: width ~340px -> height ~356px, giữ nguyên tỉ lệ
                chamberCellChildren.push(createImageParagraph(snagChamberPath, 340, undefined, 0, 0));
            }
            
            const imgTableRows = [
                new TableRow({
                    children: [
                        new TableCell({
                            children: hexCellChildren.length > 0 ? hexCellChildren : [new Paragraph({})],
                            width: { size: 4190, type: WidthType.DXA },
                            borders: TABLE_BORDER_NONE,
                            margins: { top: 0, bottom: 0, left: 120, right: 120 },
                            verticalAlign: 'center'
                        }),
                        new TableCell({
                            children: chamberCellChildren.length > 0 ? chamberCellChildren : [new Paragraph({})],
                            width: { size: 7293, type: WidthType.DXA },
                            borders: TABLE_BORDER_NONE,
                            margins: { top: 0, bottom: 0, left: 120, right: 120 },
                            verticalAlign: 'center'
                        })
                    ]
                })
            ];
            
            const imgTable = new Table({
                rows: imgTableRows,
                width: { size: 11483, type: WidthType.DXA },
                columnWidths: [4190, 7293],
                indent: { size: -426, type: WidthType.DXA },
                alignment: AlignmentType.CENTER,
                borders: TABLE_BORDER_NONE
            });
            
            children.push(imgTable);
            
            // Add a small paragraph spacing
            children.push(new Paragraph({ spacing: { before: 200, after: 200 } }));
            
            // Centered Pin bar image below
            if (fs.existsSync(snagPinPath)) {
                // Pin bar 2500x1351: maxWidth 460 -> height ~249px, giữ nguyên tỉ lệ
                children.push(createImageParagraph(snagPinPath, 460, undefined, 0, 0));
            }
        }

        if (isChamber) {
            const { file, width, height, vi, en } = chamberReport.diagram;
            children.push(
                para('', { pageBreakBefore: true, keepNext: true, spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' } }),
                createImageParagraph(path.join(BASE_DIR, 'public', 'img', file), width * 4 / 3, height * 4 / 3, 0, 70),
                para(vi, { fontSize: 10, alignment: AlignmentType.CENTER }),
                para(en, { fontSize: 10, italics: true, alignment: AlignmentType.CENTER,
                    spacing: { before: 0, after: 400 } })
            );
        }

        // ─── TABLE 3: Notes, Disclaimers, and Other Information (completely borderless, 8pt) ───
        const t3Rows = [];
        const pressureTesterNotes = Boolean(reportProfile?.hydraulic || reportProfile?.hydrostatic);
        const notesWidth = pressureTesterNotes ? 11140 : 11483;
        const notesPara = pressureTesterNotes || heatPress
            ? (text, options) => para(text, { ...options, spacing: { before: 0, after: 0, line: heatPress ? 240 : 260, lineRule: 'auto' } })
            : para;
        const notesCell = pressureTesterNotes
            ? (content, width) => t1Cell(content, width, 1, {
                borders: TABLE_BORDER_NONE, margins: { top: 0, bottom: 0, left: 0, right: 0 }
            })
            : bodyCell;

        // Row 1: Ghi chú/ Note:
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara(heatPress ? [{ text: 'Ghi chú/ ' }, { text: 'Note:', italics: true }] : 'Ghi chú/ Note:',
                    { fontSize: 8, bold: true }), notesWidth)
            ]
        }));

        // Row 2: Note 1
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara([
                    { text: '*        Đánh giá theo thông số kỹ thuật của nhà sản xuất/ ', fontSize: 8, bold: true },
                    { text: "Acceptance limit base on Manufacturer's specifications.", fontSize: 8, italics: true }
                ]), notesWidth)
            ]
        }));

        // Row 3: Note 2
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara([
                    { text: '*        Đánh giá theo yêu cầu kỹ thuật của khách hàng/ ', fontSize: 8, bold: true },
                    { text: 'Acceptance limit base on Customer request.', fontSize: 8, italics: true }
                ]), notesWidth)
            ]
        }));

        // Row 4: 17. Thông tin khác
        if (isChamber || pressureTesterNotes) t3Rows.splice(0, 3);
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara([
                    { text: '17. Thông tin khác/ ', fontSize: 8, bold: true },
                    { text: 'Other information:', fontSize: 8, bold: true, italics: true }
                ]), notesWidth)
            ]
        }));

        // Row 5: 17.1 Độ không đảm bảo đo
        t3Rows.push(new TableRow({
            children: [
                notesCell([
                    notesPara([
                        { text: '17.1 Độ không đảm bảo đo ', fontSize: 8, bold: true },
                        { text: '/ Uncertainty:', fontSize: 8, bold: true, italics: true }
                    ]),
                    notesPara([
                        { text: 'Độ không đảm bảo đo là độ không đảm bảo đo mở rộng được tính từ độ không đảm bảo đo chuẩn nhân với hệ số phủ k=2, phân bố chuẩn tương đương với 95% độ tin cậy/ ', fontSize: 8 },
                        { text: 'The reported expanded uncertainty of measurement is stated as the standard uncertainty multiplied by a coverage factor k=2, which for a normal distribution corresponds to a coverage probability of approximately 95%.', fontSize: 8, italics: true }
                    ])
                ], notesWidth)
            ]
        }));

        // Row 6: 17.2 Công bố sự phù hợp
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara([
                    { text: '17.2. Công bố về sự phù hợp ', fontSize: 8, bold: true },
                    { text: '/ Statements of conformity:', fontSize: 8, bold: true, italics: true }
                ]), notesWidth)
            ]
        }));

        // Row 7-10: Conformity levels A, B, C, D
        const confTexts = [
            {
                prefix: '+ A: ',
                vn: 'Kết quả đo khi tính cả độ không đảm bảo đo nằm trong giới hạn cho phép của tiêu chuẩn đánh giá. ',
                en: 'The measurement reported with expanded uncertainty is within tolerance of standards.'
            },
            {
                prefix: '+ B: ',
                vn: 'Kết quả đo khi tính cả độ không đảm bảo đo hoàn toàn nằm ngoài giới hạn cho phép của tiêu chuẩn đánh giá. ',
                en: 'The measurement reported with expanded uncertainty is out of tolerance of standards.'
            },
            {
                prefix: '+ C: ',
                vn: 'Kết quả đo khi tính cả độ không đảm bảo đo có thể nằm ngoài giới hạn cho phép của tiêu chuẩn. Không có kết luận trong trường hợp này. ',
                en: 'The measurement reported with expanded uncertainty may be out of tolerance of standards. There is no conclusion for this measurement. '
            },
            {
                prefix: '+ D: ',
                vn: 'Tiêu chuẩn kỹ thuật không quy định dung sai của thông số đo. ',
                en: 'There is no tolerance stated in technical standard and there is no conclusion for this measurement. '
            }
        ];

        confTexts.forEach(item => {
            t3Rows.push(new TableRow({
                children: [
                    notesCell(notesPara([
                        { text: item.prefix, fontSize: 8, bold: true },
                        { text: item.vn, fontSize: 8 },
                        { text: item.en, break: pressureTesterNotes ? 1 : undefined, fontSize: 8, italics: true }
                    ]), notesWidth)
                ]
            }));
        });

        // Row 11: 17.3 Khác
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara([
                    { text: '17.3 Khác/', fontSize: 8, bold: true },
                    { text: ' Other:', fontSize: 8, bold: true, italics: true }
                ]), notesWidth)
            ]
        }));

        // Row 12: ISO warning
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara([
                    { text: 'Các thông số được đánh dấu (*) là không đạt công nhận ISO/IEC 17025 ', fontSize: 8 },
                    { break: pressureTesterNotes ? 1 : undefined, text: 'The characteristics marked with (*) is not accredited to comply with ISO/IEC 17025', fontSize: 8, italics: true }
                ]), notesWidth)
            ]
        }));

        // Dynamic Row 12b: Marker (C)/(M) note
        let hasMCMark = false;
        if (points && points.length) {
            for (let pi = 0; pi < points.length; pi++) {
                const pn = points[pi] && points[pi].PARAMETER_NAME || '';
                if (/\(([MC])\)/.test(pn)) {
                    hasMCMark = true;
                    break;
                }
            }
        }
        if (hasMCMark) {
            t3Rows.push(new TableRow({
                children: [
                    notesCell(notesPara([
                        { text: 'Các thông số đánh dấu (C) là kết quả hiệu chuẩn, các thông số đánh dấu (M) là kết quả đo thử nghiệm ', fontSize: 8 },
                        { break: pressureTesterNotes ? 1 : undefined, text: 'The characteristics marked with (C) are results of calibration, (M) are results of measurement', fontSize: 8, italics: true }
                    ]), notesWidth)
                ]
            }));
        }

        // Row 13: Empty
        t3Rows.push(new TableRow({
            children: [
                notesCell([], notesWidth)
            ]
        }));

        // Row 14: Legal disclaimer paragraph
        t3Rows.push(new TableRow({
            children: [
                notesCell([
                    notesPara([
                        { text: 'Giấy chứng nhận này không được sao chép dưới bất kỳ hình thức nào nếu không có sự đồng ý bằng văn bản của LabMaster./', fontSize: 8, bold: true },
                        { text: ' This form shall not be reproduced, without the expressed written consent of LabMaster.', fontSize: 8, italics: true }
                    ]),
                    notesPara([
                        { text: 'Phương tiện đo này không được để sử dụng định lượng hàng hóa, dịch vụ trong mua bán, thanh toán, đảm bảo an toàn, bảo vệ sức khỏe cộng đồng, bảo vệ môi trường, trong thanh tra, kiểm tra, giám định tư pháp và trong các hoạt động công vụ khác. Phương tiện đo này không được sử dụng trực tiếp để kiểm định phương tiện đo nhóm 2. ', fontSize: 8 },
                        { break: pressureTesterNotes ? 1 : undefined, text: 'This instrument do not used for quantifying goods, service in trading, payment, safety assurance, social healthcare, protecting the environment, inspection law and in other public service activities. This instrument shall not be used directly for the verification of group 2 instruments.', fontSize: 8, italics: true }
                    ])
                ], notesWidth)
            ]
        }));

        // Row 15: Traceability statement
        t3Rows.push(new TableRow({
            children: [
                notesCell(notesPara([
                    { text: 'Chứng chỉ cung cấp khả năng truy xuất nguồn gốc phép đo theo các tiêu chuẩn quốc gia được công nhận hoặc các phòng thí nghiệm tiêu chuẩn quốc gia được công nhận khác./', fontSize: 8, bold: true },
                    { text: 'This certificate provides traceability of measurement to recognised national standards or other national standards laboratories.', fontSize: 8, italics: true }
                ]), notesWidth)
            ]
        }));

        // Assemble Table 3 (nested inside a single-cell parent table to prevent splitting across pages)
        const notesTable = new Table({
            rows: t3Rows,
            width: { size: notesWidth, type: WidthType.DXA },
            columnWidths: [notesWidth],
            indent: pressureTesterNotes ? { size: -300, type: WidthType.DXA } : undefined,
            borders: TABLE_BORDER_NONE
        });

        const parentNotesRow = new TableRow({
            children: [
                new TableCell({
                    children: [notesTable],
                    width: { size: 11483, type: WidthType.DXA },
                    verticalAlign: martindale9 ? 'top' : undefined,
                    borders: TABLE_BORDER_NONE,
                    margins: { top: 0, bottom: 0, left: 0, right: 0 }
                })
            ]
        });

        const parentNotesTable = new Table({
            rows: [parentNotesRow],
            width: { size: 11483, type: WidthType.DXA },
            columnWidths: [11483],
            indent: { size: -426, type: WidthType.DXA },
            alignment: AlignmentType.CENTER,
            borders: TABLE_BORDER_NONE
        });

        if (pressureTesterNotes) {
            children.push(para('', { spacing: { before: 0, after: 0, line: 320, lineRule: 'exact' } }), notesTable);
        } else {
            children.push(parentNotesTable);
            if (heatPress) {
                children.push(para('', { fontSize: 1, spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' } }));
            }
        }

        // ═══════════════════════════════════════════════════════════════
        //  BUILD DOCUMENT
        // ═══════════════════════════════════════════════════════════════
        const doc = new Document({
            title: `GCN_${cNo}`,
            description: `Giấy Chứng Nhận Hiệu Chuẩn ${cNo}`,
            styles: {
                default: {
                    document: {
                        run: { font, size: 20 }, // 10pt
                        paragraph: { spacing: { after: 0, line: 276, lineRule: 'auto' } }, // tight line spacing
                    }
                }
            },
            sections: [{
                properties: {
                    titlePage: true,
                    page: {
                        size: { width: certificatePageWidth, height: 16840 },
                        margin: { top: 669, bottom: 426, left: certificateSideMargin, right: certificateSideMargin, header: 742, footer: 0 },
                        borders: {
                            pageBorders: { offsetFrom: 'page' },
                            pageBorderTop:    { style: BorderStyle.SINGLE, size: 4, color: 'auto', space: 10 },
                            pageBorderRight:  { style: BorderStyle.SINGLE, size: 4, color: 'auto', space: 10 },
                            pageBorderBottom: { style: BorderStyle.SINGLE, size: 4, color: 'auto', space: 10 },
                            pageBorderLeft:   { style: BorderStyle.SINGLE, size: 4, color: 'auto', space: 10 },
                        }
                    },
                },
                headers: {
                    default: headerCommon,
                    first: headerCommon,
                },
                footers: {
                    default: createFooter(),
                    first: firstPageFooter,
                },
                children: children,
            }],
        });

        const buffer = await Packer.toBuffer(doc);
        if (!opts?.bufferOnly) fs.writeFileSync(OUTPUT_FILE, buffer);
        console.log(`[SUCCESS] Đã xuất: GCN_${SAFE_NAME}.docx (${(buffer.length / 1024).toFixed(1)} KB)`);
        return buffer;

    } catch (err) {
        console.error('LỖI CRITICAL:', err);
        if (require.main === module) process.exit(1);
        else throw err;
    }
}

module.exports = { generateDocx: main };

if (require.main === module) {
    main().then(() => process.exit(0)).catch(() => process.exit(1));
}
