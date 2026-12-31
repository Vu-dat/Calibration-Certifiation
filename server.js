require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const os = require('os');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const standardEquipmentCatalog = require('./public/data/standard_equipment_tbc.json');
// Lazy-load generator modules on demand to eliminate cold-start latency on Vercel
function getGeneratePDF() {
    return require('./generate_pdf').generatePDF;
}
function getGenerateExcel() {
    return require('./generate_excel').generateExcel;
}
function getGenerateDocx() {
    return require('./generate_docx').generateDocx;
}

// Supabase Storage — graceful fallback nếu module không load được (VD: trên Vercel)
let uploadToSupabase, getPublicUrl, isConfigured, BUCKET_NAME;
try {
    const storage = require('./storage');
    uploadToSupabase = storage.uploadToSupabase;
    getPublicUrl = storage.getPublicUrl;
    isConfigured = storage.isConfigured;
    BUCKET_NAME = storage.BUCKET_NAME;
} catch (e) {
    console.warn('⚠️ Không thể load storage module (Supabase Storage không khả dụng):', e.message);
    uploadToSupabase = async () => ({ success: false, reason: 'module_error', error: e.message });
    getPublicUrl = () => null;
    isConfigured = () => false;
    BUCKET_NAME = 'certificates';
}
const fs = require('fs');
const app = express();
const port = process.env.PORT || 18080;

const SALT_ROUNDS = 10;
const IS_PRODUCTION = process.env.NODE_ENV === 'production'
    || process.env.VERCEL_ENV === 'production'
    || process.env.VERCEL_ENV === 'preview'
    || (!!process.env.VERCEL && !process.env.VERCEL_ENV);
const configuredSessionSecret = process.env.SESSION_SECRET || '';
const sessionFallbackMaterial = process.env.SUPABASE_PASSWORD
    || process.env.SUPABASE_DB_URL
    || process.env.DATABASE_URL
    || process.env.POSTGRES_URL
    || process.env.POSTGRES_PRISMA_URL
    || '';
const SESSION_SECRET = configuredSessionSecret.length >= 32
    ? configuredSessionSecret
    : (IS_PRODUCTION && sessionFallbackMaterial
        ? crypto.createHmac('sha256', 'labmaster-session-key-v1').update(sessionFallbackMaterial).digest('hex')
        : (IS_PRODUCTION ? '' : 'local-development-only-session-secret'));
if (IS_PRODUCTION && !configuredSessionSecret && SESSION_SECRET) {
    console.warn('SESSION_SECRET is not configured; a stable signing key is derived from the database credential. Set a dedicated SESSION_SECRET in Vercel.');
}
if (IS_PRODUCTION && !SESSION_SECRET) {
    console.error('SESSION_SECRET and database signing material are missing; login is disabled until secrets are configured.');
}
const SESSION_COOKIE = 'labmaster_session';
const SESSION_MAX_AGE = 8 * 60 * 60;

function signSession(username, expiresAt) {
    if (!SESSION_SECRET) throw new Error('SESSION_SECRET is not configured. Set a secret of at least 32 characters in Vercel Project Settings.');
    const payload = Buffer.from(JSON.stringify({ username, expiresAt })).toString('base64url');
    const signature = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
    return `${payload}.${signature}`;
}

function readSession(req) {
    if (!SESSION_SECRET) return null;
    const raw = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${SESSION_COOKIE}=`));
    if (!raw) return null;
    try {
        const [payload, signature] = decodeURIComponent(raw.slice(SESSION_COOKIE.length + 1)).split('.');
        if (!payload || !signature) return null;
        const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest();
        const actual = Buffer.from(signature, 'base64url');
        if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        return data.username && data.expiresAt > Date.now() ? data : null;
    } catch (_) { return null; }
}

// Database connection (centralized) - Gọi file db.js mới của bạn
const sql = require('./db');
const { standardDueDate, standardCertificateNumber, resolveStoredStandards } = require('./public/standard_report_fields');
const { nextCalibrationDate } = require('./public/measurement_report');
const { lightboxSourceName } = require('./public/measurement_report');
const { resolveEquipmentReportProfile } = require('./equipment_report_profile_defaults');
const snaggingBoxNames = { vi: 'Hộp thử nghiệm xước móc', en: 'Snagging Box' };
const balanceLookup = require('./public/data/balance_matrix.json');

function summarizeStartupError(error) {
    const pending = [error];
    const seen = new Set();
    const parts = [];
    while (pending.length) {
        const current = pending.shift();
        if (!current || seen.has(current)) continue;
        seen.add(current);
        if (Array.isArray(current.errors)) pending.push(...current.errors);
        if (current.cause) pending.push(current.cause);
        const code = current.code ? ` [${current.code}]` : '';
        const message = String(current.message || '').replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://[redacted]');
        if (code || message) parts.push(`${code}${message}`.trim());
    }
    return [...new Set(parts)].join(' | ') || `Unknown database startup error (${error?.name || 'Error'})`;
}

let projectMachinesSchemaPromise = null;
async function ensureProjectMachinesSchema() {
    if (!projectMachinesSchemaPromise) {
        projectMachinesSchemaPromise = sql`CREATE TABLE IF NOT EXISTS PROJECT_MACHINES (
            PROJECT_ID TEXT NOT NULL,
            EQUIPMENT_NAME TEXT NOT NULL,
            EQUIPMENT_ID TEXT,
            TECH TEXT,
            SORT_ORDER INTEGER DEFAULT 0,
            PRIMARY KEY (PROJECT_ID, EQUIPMENT_NAME)
        )`;
    }
    try {
        await projectMachinesSchemaPromise;
    } catch (error) {
        projectMachinesSchemaPromise = null;
        throw error;
    }
}

// Server-side memory cache for read-heavy APIs to eliminate latency bottlenecks
let serverCache = {
    init: null,
    equipmentTemplates: {}, // cache by search query q or 'all'
    projects: {}, // cache by page_limit
    machines: {}, // cache by projectId
    calibrations: {}, // cache by compositeCertNo
    statsSummary: null,
    clock: null
};
const USER_PROFILE_CACHE_TTL_MS = 60 * 1000;
const userProfileCache = new Map();
let certCountPromise = null;

async function getCertCount() {
    if (serverCache.statsSummary) return serverCache.statsSummary.certCount;
    if (!certCountPromise) {
        certCountPromise = sql`SELECT COUNT(*) as cert_count FROM CERTIFICATES`
            .then(rows => {
                const certCount = parseInt(rows[0]?.cert_count, 10) || 0;
                serverCache.statsSummary = { certCount };
                return certCount;
            })
            .finally(() => { certCountPromise = null; });
    }
    return certCountPromise;
}

async function getSessionUser(username) {
    const now = Date.now();
    const cached = userProfileCache.get(username);
    if (cached && cached.expiresAt > now) {
        return cached.promise || cached.user;
    }

    const promise = sql`SELECT USERNAME, FULL_NAME, ROLE FROM USERS WHERE USERNAME = ${username}`
        .then(rows => rows.length ? {
            username: rows[0].username,
            fullName: rows[0].full_name,
            role: rows[0].role,
        } : null)
        .then(user => {
            if (user) userProfileCache.set(username, { user, expiresAt: Date.now() + USER_PROFILE_CACHE_TTL_MS });
            else userProfileCache.delete(username);
            return user;
        })
        .catch(error => {
            userProfileCache.delete(username);
            throw error;
        });
    // Store the in-flight query immediately so parallel requests share it.
    userProfileCache.set(username, { promise, expiresAt: Number.POSITIVE_INFINITY });
    return promise;
}

function invalidateServerCache() {
    serverCache.init = null;
    serverCache.equipmentTemplates = {};
    serverCache.projects = {};
    serverCache.machines = {};
    serverCache.calibrations = {};
    serverCache.statsSummary = null;
    serverCache.clock = null;
}


// Dò tìm IP LAN (ưu tiên không phải 127.0.0.1)
function getLANIP() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return null;
}

// Lấy base URL
function getBaseUrl() {
    if (process.env.PUBLIC_URL) {
        return process.env.PUBLIC_URL.replace(/\/+$/, '');
    }
    const LAN_IP = getLANIP();
    return LAN_IP ? `http://${LAN_IP}:${port}` : `http://localhost:${port}`;
}

const PUB_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,}$/;

function generatePublicToken() {
    return crypto.randomBytes(24).toString('base64url');
}

let publicCertificateSchemaPromise = null;
function ensurePublicCertificateSchema() {
    if (!publicCertificateSchemaPromise) {
        publicCertificateSchemaPromise = sql.unsafe(`
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS PUBLIC_TOKEN TEXT;
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS PDF_URL TEXT;
            CREATE UNIQUE INDEX IF NOT EXISTS idx_certificates_public_token ON CERTIFICATES (PUBLIC_TOKEN) WHERE PUBLIC_TOKEN IS NOT NULL;
        `).catch(error => {
            publicCertificateSchemaPromise = null;
            throw error;
        });
    }
    return publicCertificateSchemaPromise;
}

// Chỉ đọc token hiện có (dùng cho bản xem trước): không ghi DB, không tạo token.
async function getExistingCertificateToken(compositeCertNo) {
    if (!compositeCertNo) return null;
    try {
        const rows = await sql`SELECT PUBLIC_TOKEN FROM CERTIFICATES WHERE CERT_NO = ${compositeCertNo} LIMIT 1`;
        return rows[0]?.public_token || null;
    } catch (error) {
        if (error.code === '42703' || error.code === '42P01') return null;
        throw error;
    }
}

// Tạo token nếu chưa có; token đã có thì giữ nguyên.
async function ensureCertificateToken(compositeCertNo) {
    if (!compositeCertNo) return null;
    await ensurePublicCertificateSchema();
    const rows = await sql`SELECT PUBLIC_TOKEN FROM CERTIFICATES WHERE CERT_NO = ${compositeCertNo} LIMIT 1`;
    if (!rows.length) return null;
    if (rows[0].public_token) return rows[0].public_token;
    const token = generatePublicToken();
    await sql`UPDATE CERTIFICATES SET PUBLIC_TOKEN = ${token} WHERE CERT_NO = ${compositeCertNo} AND (PUBLIC_TOKEN IS NULL OR PUBLIC_TOKEN = '')`;
    const updated = await sql`SELECT PUBLIC_TOKEN FROM CERTIFICATES WHERE CERT_NO = ${compositeCertNo} LIMIT 1`;
    return updated[0]?.public_token || null;
}

async function updateCertificatePdfUrl(compositeCertNo, pdfUrl) {
    await ensurePublicCertificateSchema();
    await sql`UPDATE CERTIFICATES SET PDF_URL = ${pdfUrl} WHERE CERT_NO = ${compositeCertNo}`;
}

function getPublicBaseUrlForQr() {
    if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.trim().replace(/\/+$/, '');
    if (IS_PRODUCTION) {
        throw new Error('Thiếu biến môi trường PUBLIC_URL; không thể tạo liên kết QR công khai.');
    }
    return getBaseUrl();
}

function buildCertificateQrUrl(token) {
    return `${getPublicBaseUrlForQr()}/gcn/${token}`;
}

function sendPublicCertificateNotice(res, status, title, message) {
    res.status(status);
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(`<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f5f7fa;color:#1f2937;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}main{max-width:520px;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px;text-align:center;box-shadow:0 4px 18px rgba(0,0,0,.06)}h1{font-size:20px;margin:0 0 12px}p{margin:0;line-height:1.55;color:#4b5563}</style>
</head><body><main><h1>${title}</h1><p>${message}</p></main></body></html>`);
}

function createExportFilename(certNo, extension) {
    const safeCertNo = String(certNo || 'certificate').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 100);
    return `GCN_${safeCertNo}_${Date.now()}_${crypto.randomBytes(12).toString('hex')}.${extension}`;
}

function requireProductionStorage(res) {
    if (IS_PRODUCTION && !isConfigured()) {
        res.status(503).json({ success: false, message: 'Chưa cấu hình Supabase Storage; không thể lưu chứng từ an toàn.' });
        return false;
    }
    return true;
}

async function persistExport(buffer, filename, contentType) {
    if (!isConfigured()) return null;
    const result = await uploadToSupabase(buffer, filename, contentType);
    if (!result.success) throw new Error(result.error || 'Không thể lưu chứng từ vào Supabase Storage.');
    return result.publicUrl;
}

function normalizeOrigin(value) {
    if (!value) return null;
    try {
        const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;
        return new URL(candidate).origin;
    } catch (_) {
        return null;
    }
}
const allowedOrigins = [
    ...(process.env.APP_ORIGINS || '').split(',').map(value => normalizeOrigin(value.trim())),
    normalizeOrigin(process.env.VERCEL_URL),
    normalizeOrigin(process.env.PUBLIC_URL),
].filter(Boolean);
app.use((req, res, next) => cors({
    origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
        const requestOrigin = normalizeOrigin(`${proto}://${host}`);
        const normalizedOrigin = normalizeOrigin(origin);
        callback(null, !!normalizedOrigin && (allowedOrigins.includes(normalizedOrigin) || normalizedOrigin === requestOrigin));
    },
    credentials: true,
})(req, res, next));
app.use(express.json({ limit: '10mb' }));

// Static file handler tùy chỉnh — serve từ cả public/ và static/ với Content-Disposition cho file export
app.use((req, res, next) => {
    const reqPath = req.path;
    
    // Chỉ xử lý GET/HEAD (Express tự xử lý body cho HEAD)
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    
    // Map request path → thư mục gốc
    let rootDir = null;
    let safeFile, filePath;
    if (reqPath === '/' || reqPath === '/api' || reqPath.startsWith('/api/')) {
        // API requests — không xử lý ở đây
        return next();
    }
    
    // Xác định root directory dựa trên path prefix
    // Lưu ý: /api/static/ được xử lý bởi route handler riêng (app.get('/api/static/:filename') bên dưới)
    if (reqPath.startsWith('/static/')) {
        rootDir = path.join(__dirname, 'static');
        safeFile = path.basename(reqPath);
        filePath = path.join(rootDir, safeFile);
        if (!fs.existsSync(filePath)) filePath = null;
    } else {
        // public/: files có thể trong thư mục con (css/, js/, fonts/...)
        // → dùng full path, kiểm tra an toàn
        rootDir = path.join(__dirname, 'public');
        const resolved = path.resolve(rootDir, '.' + reqPath);
        const rootResolved = path.resolve(rootDir);
        if (!resolved.startsWith(rootResolved + path.sep) && resolved !== rootResolved) {
            return next(); // directory traversal attempt
        }
        safeFile = path.basename(reqPath);
        filePath = resolved;
        if (!fs.existsSync(filePath)) filePath = null;
    }
    
    if (!filePath) return next();
    const ext = path.extname(safeFile).toLowerCase();
    const buf = fs.readFileSync(filePath);
    const mimeMap = {
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
        '.woff': 'font/woff',
        '.woff2': 'font/woff2',
        '.ttf': 'font/ttf',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.pdf': 'application/pdf',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.json': 'application/json',
    };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    
    // Thêm Content-Disposition: attachment cho file export
    const headers = {
        'Content-Type': contentType,
        'Content-Length': buf.length,
        'Access-Control-Allow-Origin': '*'
    };
    if (ext === '.pdf') {
        headers['Content-Disposition'] = 'inline; filename="' + safeFile + '"';
    } else if (ext === '.docx' || ext === '.xlsx') {
        headers['Content-Disposition'] = 'attachment; filename="' + safeFile + '"';
    }
    
    res.writeHead(200, headers);
    res.end(buf);
});

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Route công khai theo token — không cần đăng nhập, nằm ngoài /api.
app.get('/gcn/:token', async (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!PUB_TOKEN_PATTERN.test(token)) {
        return sendPublicCertificateNotice(res, 404, 'Không tìm thấy giấy chứng nhận',
            'Liên kết không hợp lệ hoặc giấy chứng nhận không tồn tại. Vui lòng kiểm tra lại mã QR.');
    }
    try {
        await ensureDbInitialized();
        await ensurePublicCertificateSchema();
        const rows = await sql`SELECT CERT_NO, PDF_URL FROM CERTIFICATES WHERE PUBLIC_TOKEN = ${token} LIMIT 1`;
        if (!rows.length) {
            return sendPublicCertificateNotice(res, 404, 'Không tìm thấy giấy chứng nhận',
                'Không tìm thấy giấy chứng nhận theo mã QR này. Vui lòng liên hệ đơn vị hiệu chuẩn để được hỗ trợ.');
        }
        const pdfUrlRaw = String(rows[0].pdf_url || '').trim();
        if (!pdfUrlRaw) {
            return sendPublicCertificateNotice(res, 404, 'Giấy chứng nhận chưa phát hành',
                'Giấy chứng nhận này chưa có bản PDF chính thức. Vui lòng liên hệ đơn vị hiệu chuẩn.');
        }
        let target;
        try {
            target = new URL(pdfUrlRaw);
            if (!/^https?:$/i.test(target.protocol)) throw new Error('unsupported protocol');
        } catch (_) {
            return sendPublicCertificateNotice(res, 404, 'Giấy chứng nhận chưa phát hành',
                'Giấy chứng nhận này chưa có bản PDF chính thức. Vui lòng liên hệ đơn vị hiệu chuẩn.');
        }
        let downloadName = '';
        try {
            downloadName = decodeURIComponent(path.posix.basename(target.pathname));
        } catch (_) { downloadName = ''; }
        if (!downloadName || !/\.pdf$/i.test(downloadName)) {
            downloadName = `GCN_${String(rows[0].cert_no || 'chung_nhan').replace(/[^a-zA-Z0-9]/g, '_')}.pdf`;
        }
        target.searchParams.set('download', downloadName);
        return res.redirect(302, target.toString());
    } catch (err) {
        console.error('Public /gcn route error:', err.message);
        return sendPublicCertificateNotice(res, 503, 'Tạm thời không thể tải giấy chứng nhận',
            'Hệ thống đang bận. Vui lòng thử lại sau ít phút.');
    }
});

// Hàm khởi tạo và di chuyển cấu trúc bảng (Migration dữ liệu ban đầu)
async function initDatabaseSchema() {
    try {
        // 1. Tạo các bảng nền móng nếu chưa tồn tại (Dùng SERIAL thay cho AUTOINCREMENT của SQLite)
        await sql`CREATE TABLE IF NOT EXISTS CLOCK (
            ID TEXT PRIMARY KEY,
            KEY_FIELD TEXT,
            NAME TEXT NOT NULL,
            MANUFACTURER TEXT,
            MODEL TEXT,
            SERIAL_NUMBER TEXT,
            GCN TEXT,
            LINK TEXT,
            CAL_DATE TEXT,
            VALIDITY TEXT,
            TYPE TEXT DEFAULT 'standard',
            NOTES TEXT,
            CREATED_AT TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`;

        await sql`CREATE TABLE IF NOT EXISTS PROJECTS (
            ID TEXT PRIMARY KEY, 
            TITLE TEXT, 
            TECH TEXT, 
            STATUS TEXT, 
            CREATED_AT TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`;

        await sql`CREATE TABLE IF NOT EXISTS CUSTOMERS (
            ID TEXT PRIMARY KEY, NAME TEXT, COMPANY TEXT, PHONE TEXT, TAX TEXT, EMAIL TEXT, ADDRESS TEXT, BILLING_ADDRESS TEXT, CONTACT TEXT, NOTE TEXT
        )`;

        await sql`CREATE TABLE IF NOT EXISTS CERTIFICATES (
            CERT_NO TEXT PRIMARY KEY, INSTRUMENT_NAME TEXT, INSTRUMENT_NAME_EN TEXT, MANUFACTURER TEXT, MANUFACTURER_ID TEXT, MODEL TEXT, MODEL_SERIAL TEXT,
            EQUIPMENT_ID TEXT, SERIAL_NUMBER TEXT, CUSTOMER_NAME TEXT, CUSTOMER_ADDRESS TEXT, CAL_DATE TEXT, 
            RE_CAL_DATE TEXT, PROCEDURE TEXT, REF_STANDARD TEXT, TEMP_ENV TEXT, HUMI_ENV TEXT,
            HEAD_OF_LAB TEXT, DIRECTOR TEXT
        )`;

        await sql`CREATE TABLE IF NOT EXISTS CALIBRATION_POINTS (
            ID SERIAL PRIMARY KEY,
            CERT_NO TEXT,
            EQUIPMENT_NAME TEXT,
            PARAMETER_NAME TEXT,
            CAL_POINT TEXT,
            AS_FOUND_VALUE TEXT,
            REFERENCE_VALUE TEXT,
            UNCERTAINTY TEXT,
            TOLERANCE TEXT,
            CONFORMITY TEXT,
            REF_EQUIPMENT TEXT,
            STANDARD_EQUIPMENT TEXT
        )`;

        await sql`CREATE TABLE IF NOT EXISTS CERTIFICATE_STANDARDS (
            ID SERIAL PRIMARY KEY,
            CERT_NO TEXT,
            EQ_CODE TEXT,
            EQ_NAME TEXT,
            STD_CERT_NO TEXT,
            LINK TEXT,
            VALIDITY TEXT
        )`;

        await sql`CREATE TABLE IF NOT EXISTS ACTIVITY_LOGS (
            ID SERIAL PRIMARY KEY,
            USER_NAME TEXT DEFAULT 'Hệ thống / KTV',
            ACTION_TYPE TEXT,
            TARGET_TABLE TEXT,
            TARGET_ID TEXT,
            DESCRIPTION TEXT,
            TIMESTAMP TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`;

        await sql`CREATE TABLE IF NOT EXISTS USERS (
            ID SERIAL PRIMARY KEY,
            USERNAME TEXT UNIQUE,
            PASSWORD TEXT,
            FULL_NAME TEXT,
            ROLE TEXT
        )`;

        await sql`CREATE TABLE IF NOT EXISTS EQUIPMENT_TEMPLATES (
            NAME TEXT PRIMARY KEY,
            MANUFACTURER TEXT,
            NEXT_DUE TEXT,
            EQUIPMENT_ID TEXT,
            PROCEDURE TEXT,
            REF_STANDARD TEXT,
            MODEL TEXT,
            SERIAL_NUMBER TEXT,
            MODEL_SERIAL TEXT,
            MANUFACTURER_ID TEXT,
            SPEC_RANGE TEXT,
            SPEC_RESOLUTION TEXT,
            STANDARDS_USED TEXT,
            NAME_VI TEXT,
            NAME_EN TEXT,
            REPORT_PROFILE JSONB,
            BALANCE_LOOKUP JSONB
        )`;

        await sql`CREATE TABLE IF NOT EXISTS TEMPLATE_POINTS (
            ID SERIAL PRIMARY KEY,
            TEMPLATE_NAME TEXT,
            PARAMETER_NAME TEXT,
            CAL_POINT TEXT,
            AS_FOUND_VALUE TEXT,
            REFERENCE_VALUE TEXT,
            UNCERTAINTY TEXT,
            TOLERANCE TEXT,
            CONFORMITY TEXT,
            STANDARD_EQUIPMENT TEXT
        )`;

        await sql`CREATE TABLE IF NOT EXISTS PROJECT_MACHINES (
            PROJECT_ID TEXT NOT NULL,
            EQUIPMENT_NAME TEXT NOT NULL,
            EQUIPMENT_ID TEXT,
            TECH TEXT,
            SORT_ORDER INTEGER DEFAULT 0,
            PRIMARY KEY (PROJECT_ID, EQUIPMENT_NAME)
        )`;

        console.log("✅ Hệ thống bảng Supabase khởi tạo/đồng bộ cấu trúc thành công.");

        // Thêm cột STD_CERT_NO nếu chưa có (dành cho DB cũ)
        try {
            await sql`ALTER TABLE CERTIFICATE_STANDARDS ADD COLUMN IF NOT EXISTS STD_CERT_NO TEXT`;
            await sql`ALTER TABLE EQUIPMENT_TEMPLATES ADD COLUMN IF NOT EXISTS NAME_VI TEXT`;
            await sql`ALTER TABLE EQUIPMENT_TEMPLATES ADD COLUMN IF NOT EXISTS NAME_EN TEXT`;
        } catch(e) { /* ignore if column already exists */ }

        // Thực hiện nạp dữ liệu mặc định ban đầu
        await migrateOrphanCalibrationPoints();

    } catch (err) {
        console.error("❌ Lỗi nghiêm trọng khi khởi tạo cơ sở dữ liệu:", err.message);
        throw err;
    }
}

// Xử lý dọn dữ liệu mồ côi (Migration logic cũ từ dự án của bạn)
async function migrateOrphanCalibrationPoints() {
    try {
        const orphanCerts = await sql`
            SELECT DISTINCT cp.CERT_NO, c.INSTRUMENT_NAME
            FROM CALIBRATION_POINTS cp
            LEFT JOIN CERTIFICATES c ON cp.CERT_NO = c.CERT_NO
            WHERE cp.EQUIPMENT_NAME IS NULL OR cp.EQUIPMENT_NAME = ''
        `;

        if (!orphanCerts || orphanCerts.length === 0) {
            console.log('✅ Không có dòng CALIBRATION_POINTS cũ cần dọn dẹp.');
            return;
        }

        console.log(`⚠️ Phát hiện ${orphanCerts.length} chứng nhận mồ côi. Đang xử lý...`);
        for (const row of orphanCerts) {
            const certNo = row.cert_no;
            const instrName = row.instrument_name || '';

            if (instrName) {
                await sql`
                    UPDATE CALIBRATION_POINTS 
                    SET EQUIPMENT_NAME = ${instrName} 
                    WHERE CERT_NO = ${certNo} AND (EQUIPMENT_NAME IS NULL OR EQUIPMENT_NAME = '')
                `;
            }
        }
        console.log('✅ Hoàn tất đồng bộ dữ liệu mồ côi trên Cloud.');
    } catch (err) {
        console.error('❌ Lỗi xử lý dọn dẹp dữ liệu cũ:', err.message);
    }
}

// Hàm tiện ích ghi log hoạt động ngầm độc lập
async function logActivity(userName, actionType, targetTable, targetId, description) {
    try {
        await sql`
            INSERT INTO ACTIVITY_LOGS (USER_NAME, ACTION_TYPE, TARGET_TABLE, TARGET_ID, DESCRIPTION)
            VALUES (${userName}, ${actionType}, ${targetTable}, ${targetId}, ${description})
        `;
    } catch (err) {
        console.error("❌ Lỗi ghi log hệ thống:", err.message);
    }
}

// Seed user admin mặc định nếu USERS trống
async function seedDefaultUsers() {
    try {
        // Never reset an existing admin password during startup.
        const adminExists = await sql`SELECT USERNAME FROM USERS WHERE USERNAME = 'admin'`;
        if (adminExists.length > 0) return;
        const initialPassword = process.env.INITIAL_ADMIN_PASSWORD;
        if (!initialPassword || initialPassword.length < 12) {
            throw new Error('Set INITIAL_ADMIN_PASSWORD (at least 12 characters) to provision the first admin account.');
        }
        {
            const hashedPassword = await bcrypt.hash(initialPassword, SALT_ROUNDS);
            await sql`
                INSERT INTO USERS (USERNAME, PASSWORD, FULL_NAME, ROLE)
                VALUES ('admin', ${hashedPassword}, 'Quản trị viên', 'admin')
                ON CONFLICT (USERNAME) DO NOTHING
            `;
            console.log('Created initial admin account from INITIAL_ADMIN_PASSWORD. Remove that environment variable after provisioning.');
        }
    } catch (err) {
        console.error("❌ Lỗi seed user mặc định:", err.message);
        throw err;
    }
}

// Migration cột mới: chạy mỗi lần khởi động để đảm bảo các cột tồn tại
async function runColumnMigrations() {
    try {
        await sql.unsafe(`
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS INSTRUMENT_NAME_EN TEXT;
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS MANUFACTURER_ID TEXT;
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS MODEL_SERIAL TEXT;
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS SPEC_RANGE TEXT;
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS SPEC_RESOLUTION TEXT;
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS PUBLIC_TOKEN TEXT;
            ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS PDF_URL TEXT;
            CREATE UNIQUE INDEX IF NOT EXISTS idx_certificates_public_token ON CERTIFICATES (PUBLIC_TOKEN) WHERE PUBLIC_TOKEN IS NOT NULL;
            ALTER TABLE IF EXISTS EQUIPMENT_TEMPLATES ADD COLUMN IF NOT EXISTS REPORT_PROFILE JSONB;
            
            CREATE TABLE IF NOT EXISTS CALIBRATE_METHOD (
                ID SERIAL PRIMARY KEY,
                STT INTEGER NOT NULL,
                TEN_VN TEXT NOT NULL,
                TEN_EN TEXT,
                MO_TA TEXT,
                PHAM_VI_DO TEXT,
                QUY_TRINH TEXT,
                CMC TEXT,
                SEARCH_TEXT TEXT,
                CREATED_AT TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            
            CREATE INDEX IF NOT EXISTS idx_calibrate_method_search ON CALIBRATE_METHOD (SEARCH_TEXT);
            CREATE INDEX IF NOT EXISTS idx_calibration_points_cert_no ON CALIBRATION_POINTS (CERT_NO);
            CREATE INDEX IF NOT EXISTS idx_calibration_points_cert_no_eq_name ON CALIBRATION_POINTS (CERT_NO, EQUIPMENT_NAME);
            CREATE INDEX IF NOT EXISTS idx_certificate_standards_cert_no ON CERTIFICATE_STANDARDS (CERT_NO);
            CREATE INDEX IF NOT EXISTS idx_template_points_template_name ON TEMPLATE_POINTS (TEMPLATE_NAME);
            CREATE INDEX IF NOT EXISTS idx_projects_created_at ON PROJECTS (CREATED_AT DESC);
            
            -- Indexes to optimize customer searches
            CREATE INDEX IF NOT EXISTS idx_customers_name_lower ON CUSTOMERS (LOWER(NAME));
            CREATE INDEX IF NOT EXISTS idx_customers_company_lower ON CUSTOMERS (LOWER(COMPANY));
            CREATE INDEX IF NOT EXISTS idx_customers_phone_lower ON CUSTOMERS (LOWER(PHONE));
            CREATE INDEX IF NOT EXISTS idx_customers_id_lower ON CUSTOMERS (LOWER(ID));
        `);
        console.log("✅ Khởi chạy migrations & tạo database indexes thành công trong 1 batch.");
    } catch (err) {
        console.error("❌ Migration thất bại:", err.message);
        throw err;
    }
}

let dbInitPromise = null;
async function ensureDbInitialized() {
    if (global._dbInitialized) return;
    if (!dbInitPromise) {
        dbInitPromise = (async () => {
            try {
                // 1. Kiểm tra xem bảng USERS đã tồn tại chưa FIRST để tránh chạy phần init/seed mất thời gian
                const checkTable = await sql`
                    SELECT EXISTS (
                        SELECT FROM information_schema.tables 
                        WHERE table_schema = 'public' 
                        AND table_name = 'users'
                    )
                `;
                
                const exists = checkTable[0] && checkTable[0].exists;
                if (exists) {
                    global._dbInitialized = true;
                    console.log("✅ Supabase đã được khởi tạo trước đó. Chạy migrations cột mới (nếu có) trong background...");
                    // Chạy migrations trong background để tránh block request đầu tiên/cold start
                    runColumnMigrations().catch(err => {
                        console.error("❌ Background migration thất bại:", err.message);
                    });
                    return;
                }

                // 2. Nếu chưa có bảng USERS, chạy đầy đủ quy trình init/migration đồng bộ
                console.log("🚀 Bảng users chưa tồn tại. Khởi tạo schema mới...");
                await runColumnMigrations();
                await initDatabaseSchema();
                await seedDefaultUsers();
            } catch (err) {
                dbInitPromise = null; // Reset để thử lại ở request tiếp theo nếu lỗi
                throw err;
            }
        })();
    }
    return dbInitPromise;
}

// Tra cứu dữ liệu hiệu chuẩn Balance đã trích xuất từ Balance.xlsx.
app.get('/api/balance-lookup', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

    let storedLookup;
    try {
        const [template] = await sql`
            SELECT balance_lookup FROM equipment_templates
            WHERE name = 'Balance' AND equipment_id = 'EQ-000037'
        `;
        storedLookup = template?.balance_lookup;
    } catch (error) {
        if (error.code !== '42703' && error.code !== '42P01') {
            console.warn('Balance lookup database unavailable:', error.code || error.message);
        }
    }
    const source = storedLookup || balanceLookup;
    const sourceMatrix = source.sourceMatrices || {};
    const publicMatrix = Object.fromEntries(
        Object.entries(source).filter(([key, value]) => key !== 'sourceMatrices' && Array.isArray(value))
    );
    const resolution = String(req.query.resolution || '').trim();

    if (!resolution) {
        return res.json({ matrix: publicMatrix, sourceMatrix, source: storedLookup ? 'database' : 'workbook' });
    }
    if (!Object.prototype.hasOwnProperty.call(publicMatrix, resolution)) {
        return res.status(404).json({
            success: false,
            error: `Không có dữ liệu cho độ chia "${resolution}"`,
            resolutions: Object.keys(publicMatrix)
        });
    }

    let entries = publicMatrix[resolution];
    if (req.query.maxLabel !== undefined) {
        const maxLabel = String(req.query.maxLabel).trim();
        entries = entries.filter(entry => entry.maxLabel === maxLabel);
    } else if (req.query.max !== undefined) {
        const max = Number(req.query.max);
        if (Number.isFinite(max)) entries = entries.filter(entry => entry.maxNumeric === max);
    }
    return res.json(entries);
});

// Middleware để đảm bảo cơ sở dữ liệu luôn được khởi tạo trước khi xử lý bất kỳ API nào
// ensureDbInitialized() đã được chạy khi server start (local), middleware này đảm bảo init cả trên Vercel serverless
app.use('/api', async (req, res, next) => {
    try {
        if (req.path === '/auth/logout') return next();
        await ensureDbInitialized();
        if (req.path === '/debug/health') return next();
        if (req.path === '/auth/login' || req.path === '/auth/register' || req.path === '/auth/logout') return next();
        if (!IS_PRODUCTION && !/^\/(?:projects\/[^/]+\/quotation|sale-quotes)(?:\/|$)/i.test(req.path)) {
            req.user = { username: 'local-dev', fullName: 'Local Developer', role: 'admin' };
            return next();
        }
        const session = readSession(req);
        if (!session) return res.status(401).json({ success: false, message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
        const user = await getSessionUser(session.username);
        if (!user) return res.status(401).json({ success: false, message: 'Tài khoản không còn tồn tại.' });
        req.user = user;
        next();
    } catch (err) {
        console.error("❌ Lỗi khởi tạo cơ sở dữ liệu:", err);
        res.status(500).json({ success: false, error: "Lỗi khởi tạo cơ sở dữ liệu: " + err.message });
    }
});

// Endpoint để phục vụ file tĩnh cho Vercel Serverless
app.get('/api/static/:filename', (req, res) => {
    const filename = req.params.filename;
    const safeFilename = path.basename(filename);
    const tmpPath = path.join(require('os').tmpdir(), safeFilename);
    const localStaticPath = path.join(__dirname, 'static', safeFilename);
    
    let filePath = null;
    if (fs.existsSync(tmpPath)) {
        filePath = tmpPath;
    } else if (fs.existsSync(localStaticPath)) {
        filePath = localStaticPath;
    }
    
    if (!filePath) return res.status(404).send('File not found');
    
    const buf = fs.readFileSync(filePath);
    const ext = path.extname(safeFilename).toLowerCase();
    const mimeMap = {
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.pdf': 'application/pdf',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
    const contentType = mimeMap[ext] || 'application/octet-stream';
    
    if (ext === '.pdf') {
        res.writeHead(200, {
            'Content-Disposition': 'inline; filename="' + safeFilename + '"',
            'Content-Type': contentType,
            'Content-Length': buf.length,
        });
        return res.end(buf);
    }
    if (ext === '.docx' || ext === '.xlsx') {
        res.writeHead(200, {
            'Content-Disposition': 'attachment; filename="' + safeFilename + '"',
            'Content-Type': contentType,
            'Content-Length': buf.length,
            'Access-Control-Allow-Origin': '*'
        });
    } else {
        res.writeHead(200, {
            'Content-Type': contentType,
            'Content-Length': buf.length,
            'Access-Control-Allow-Origin': '*'
        });
    }
    res.end(buf);
});

// Debug endpoint (tạm thời) — kiểm tra kết nối DB trên Vercel
// Combined /api/init endpoint — trả về tất cả dữ liệu cần thiết cho frontend trong 1 request
app.get('/api/init', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        if (serverCache.init) {
            return res.json(serverCache.init);
        }
        const [projectsResult, certCountResult, templatesResult, allPointsResult] = await Promise.all([
            sql`SELECT COUNT(*) as total,
                       COUNT(*) FILTER (WHERE status = 'In Progress') as progress,
                       COUNT(*) FILTER (WHERE status = 'Finished') as finished
                FROM PROJECTS`,
            sql`SELECT COUNT(*) as cert_count FROM CERTIFICATES`,
            sql`SELECT * FROM EQUIPMENT_TEMPLATES ORDER BY equipment_id ASC`,
            sql`SELECT * FROM TEMPLATE_POINTS ORDER BY ID ASC`
        ]);

        // Group points by TEMPLATE_NAME in-memory
        const pointsByTemplate = {};
        for (const p of allPointsResult) {
            const tName = p.template_name;
            if (!pointsByTemplate[tName]) {
                pointsByTemplate[tName] = [];
            }
            pointsByTemplate[tName].push({
                ID: p.id,
                TEMPLATE_NAME: p.template_name,
                PARAMETER_NAME: p.parameter_name,
                CAL_POINT: p.cal_point,
                AS_FOUND_VALUE: p.as_found_value,
                REFERENCE_VALUE: p.reference_value,
                UNCERTAINTY: p.uncertainty,
                TOLERANCE: p.tolerance,
                CONFORMITY: p.conformity,
                STANDARD_EQUIPMENT: p.standard_equipment
            });
        }

        // Map templates using the in-memory grouped points
        const templates = templatesResult.map((t) => {
            const formPoints = pointsByTemplate[t.name] || [];
            return {
                NAME: t.name,
                NAME_VI: t.equipment_id === 'EQ-000009' ? snaggingBoxNames.vi : t.name_vi,
                NAME_EN: t.equipment_id === 'EQ-000009' ? snaggingBoxNames.en : t.name_en || t.name,
                MANUFACTURER: t.manufacturer,
                NEXT_DUE: t.next_due,
                EQUIPMENT_ID: t.equipment_id,
                PROCEDURE: t.procedure,
                REF_STANDARD: t.ref_standard,
                MODEL: t.model,
                SERIAL_NUMBER: t.serial_number,
                MODEL_SERIAL: t.model_serial,
                MANUFACTURER_ID: t.manufacturer_id,
                SPEC_RANGE: t.spec_range,
                SPEC_RESOLUTION: t.spec_resolution,
                STANDARDS_USED: t.standards_used,
                REPORT_PROFILE: resolveEquipmentReportProfile(t.report_profile, t.name, t.equipment_id),
                formPoints: formPoints
            };
        });

        // Map clock rows to uppercase keys
        const clockData = standardEquipmentCatalog;

        serverCache.init = {
            projects: {
                total: parseInt(projectsResult[0].total),
                progress: parseInt(projectsResult[0].progress),
                finished: parseInt(projectsResult[0].finished)
            },
            certCount: parseInt(certCountResult[0].cert_count) || 0,
            templates: templates,
            standards: clockData
        };
        serverCache.statsSummary = { certCount: parseInt(certCountResult[0].cert_count) || 0 };
        res.json(serverCache.init);
    } catch (err) {
        console.error('❌ /api/init error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/debug/health', async (req, res) => {
    try {
        await sql`SELECT 1`;
        await ensureCustomersSchema();
        await sql`SELECT ID FROM CUSTOMERS LIMIT 0`;
        res.json({ status: 'ok', database: 'connected', customers: 'ready' });
    } catch (err) {
        console.error('Database health check failed:', err.message);
        res.status(503).json({ status: 'unavailable', database: 'unavailable', customers: 'unavailable' });
    }
});

// ================= API CRUD CHO BẢNG CLOCK =================

app.get(['/api/clock', '/api/clock/workbook'], (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(standardEquipmentCatalog);
});

app.get('/api/clock/search', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const q = (req.query.q || '').toString().trim();
    try {
        const allClocks = standardEquipmentCatalog;
        if (!q) {
            return res.json(allClocks.slice(0, 15));
        }

        const normalize = (str) => (str || '').toString().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
        const qNorm = normalize(q);
        const qL = q.toLowerCase();

        const results = allClocks
            .map(r => {
                const idNorm = normalize(r.ID);
                const nameNorm = normalize(r.NAME);
                const manuNorm = normalize(r.MANUFACTURER);
                const modelNorm = normalize(r.MODEL);
                const snNorm = normalize(r.SERIAL_NUMBER);
                const keyNorm = normalize(r.KEY_FIELD);

                const idL = (r.ID || '').toLowerCase();
                const nameL = (r.NAME || '').toLowerCase();

                let relevance = 999;
                if (idL === qL || nameL === qL || idNorm === qNorm || nameNorm === qNorm) relevance = 0;
                else if (idL.startsWith(qL) || idNorm.startsWith(qNorm)) relevance = 1;
                else if (nameL.startsWith(qL) || nameNorm.startsWith(qNorm)) relevance = 2;
                else if (idNorm.includes(qNorm) || nameNorm.includes(qNorm)) relevance = 3;
                else if (manuNorm.includes(qNorm) || modelNorm.includes(qNorm) || snNorm.includes(qNorm) || keyNorm.includes(qNorm)) relevance = 4;

                return { item: r, relevance };
            })
            .filter(x => x.relevance < 999)
            .sort((a, b) => a.relevance - b.relevance || (a.item.NAME || '').localeCompare(b.item.NAME || ''))
            .map(x => x.item)
            .slice(0, 20);

        res.json(results);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/clock/add', async (req, res) => {
    invalidateServerCache();
    const b = req.body || {};
    const id = (b.EQUIPMENT_ID || b.id || b.ID || '').toString().trim();
    const name = (b.NAME || b.name || '').toString().trim();

    if (!id || !name) {
        return res.status(400).json({ success: false, message: "Thiếu Mã thiết bị (ID) hoặc Tên thiết bị chuẩn!" });
    }

    try {
        await sql`
            INSERT INTO CLOCK (ID, KEY_FIELD, NAME, MANUFACTURER, MODEL, SERIAL_NUMBER, GCN, LINK, CAL_DATE, VALIDITY, TYPE)
            VALUES (
                ${id}, ${b.KEY_FIELD || b.key_field || ''}, ${name}, ${b.MANUFACTURER || b.manufacturer || ''},
                ${b.MODEL || b.model || ''}, ${b.SERIAL_NUMBER || b.serial_number || ''}, ${b.GCN || b.gcn || ''},
                ${b.LINK || b.link || ''}, ${b.CAL_DATE || b.cal_date || ''}, ${b.VALIDITY || b.validity || '1900-12-31'},
                ${b.TYPE || b.type || 'standard'}
            )
            ON CONFLICT (ID) DO UPDATE SET
                KEY_FIELD = EXCLUDED.KEY_FIELD, NAME = EXCLUDED.NAME, MANUFACTURER = EXCLUDED.MANUFACTURER,
                MODEL = EXCLUDED.MODEL, SERIAL_NUMBER = EXCLUDED.SERIAL_NUMBER, GCN = EXCLUDED.GCN,
                LINK = EXCLUDED.LINK, CAL_DATE = EXCLUDED.CAL_DATE, VALIDITY = EXCLUDED.VALIDITY, TYPE = EXCLUDED.TYPE
        `;
        logActivity("Hệ thống / KTV", "CREATE", "CLOCK", id, `Thêm mới thiết bị chuẩn: ${name}`);
        res.json({ success: true, message: "Thêm mới thiết bị chuẩn thành công!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/clock', async (req, res) => {
    invalidateServerCache();
    const b = req.body || {};
    const id = b.id || b.ID || b.EQUIPMENT_ID;
    const name = b.name || b.NAME;

    if (!id || !name) {
        return res.status(400).json({ success: false, message: "Thiếu mã định danh (ID) hoặc tên thiết bị!" });
    }

    try {
        await sql`
            INSERT INTO CLOCK (ID, KEY_FIELD, NAME, MANUFACTURER, MODEL, SERIAL_NUMBER, GCN, LINK, CAL_DATE, VALIDITY, TYPE)
            VALUES (
                ${id}, ${b.key_field || b.KEY_FIELD || ''}, ${name}, ${b.manufacturer || b.MANUFACTURER || ''},
                ${b.model || b.MODEL || ''}, ${b.serial_number || b.SERIAL_NUMBER || ''}, ${b.gcn || b.GCN || ''},
                ${b.link || b.LINK || ''}, ${b.cal_date || b.CAL_DATE || ''}, ${b.validity || b.VALIDITY || ''},
                ${b.type || b.TYPE || 'standard'}
            )
            ON CONFLICT (ID) DO UPDATE SET
                KEY_FIELD = EXCLUDED.KEY_FIELD, NAME = EXCLUDED.NAME, MANUFACTURER = EXCLUDED.MANUFACTURER,
                MODEL = EXCLUDED.MODEL, SERIAL_NUMBER = EXCLUDED.SERIAL_NUMBER, GCN = EXCLUDED.GCN,
                LINK = EXCLUDED.LINK, CAL_DATE = EXCLUDED.CAL_DATE, VALIDITY = EXCLUDED.VALIDITY, TYPE = EXCLUDED.TYPE
        `;
        logActivity("Hệ thống / KTV", "UPDATE", "CLOCK", id, `Cập nhật thiết bị chuẩn trong bảng CLOCK: ${name}`);
        res.json({ success: true, message: "Lưu thông tin thiết bị chuẩn thành công!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/clock/bulk', async (req, res) => {
    invalidateServerCache();
    const items = req.body;
    if (!Array.isArray(items)) {
        return res.status(400).json({ success: false, message: "Dữ liệu gửi lên không phải là mảng!" });
    }

    try {
        for (const item of items) {
            const finalId = item.code || `EQ-${item.stt}`;
            const nameLower = (item.name || '').toLowerCase();
            const type = (nameLower.includes('nhiệt') || nameLower.includes('temp')) ? 'temperature' : 'standard';
            
            await sql`
                INSERT INTO CLOCK (ID, KEY_FIELD, NAME, MANUFACTURER, MODEL, SERIAL_NUMBER, GCN, LINK, CAL_DATE, VALIDITY, TYPE)
                VALUES (${finalId}, ${item.key || ''}, ${item.name || ''}, ${item.nsx || ''}, ${item.model || ''}, ${item.serial || ''}, ${item.gcn || ''}, ${item.lienKet || ''}, ${item.calDate || ''}, ${item.nextDate || ''}, ${type})
                ON CONFLICT (ID) DO UPDATE SET
                    KEY_FIELD = EXCLUDED.KEY_FIELD, NAME = EXCLUDED.NAME, MANUFACTURER = EXCLUDED.MANUFACTURER, MODEL = EXCLUDED.MODEL, SERIAL_NUMBER = EXCLUDED.SERIAL_NUMBER, GCN = EXCLUDED.GCN, LINK = EXCLUDED.LINK, CAL_DATE = EXCLUDED.CAL_DATE, VALIDITY = EXCLUDED.VALIDITY, TYPE = EXCLUDED.TYPE
            `;
        }
        logActivity("Hệ thống", "IMPORT", "CLOCK", "ALL", `Đã import hàng loạt ${items.length} thiết bị vào bảng CLOCK`);
        res.json({ success: true, message: `Đã đồng bộ ${items.length} thiết bị vào Database thành công!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/clock/:id', async (req, res) => {
    invalidateServerCache();
    const id = req.params.id;
    try {
        await sql`DELETE FROM CLOCK WHERE ID = ${id}`;
        logActivity("Quản trị viên", "DELETE", "CLOCK", id, `Đã xóa thiết bị chuẩn ID: ${id}`);
        res.json({ success: true, message: "Xóa thiết bị chuẩn thành công!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ================= API CHO BẢNG CALIBRATE_METHOD =================

// Hàm map hàng DB (key thường) → key IN HOA cho frontend
function mapCalibrateMethodRow(r) {
    return {
        ID: r.id,
        STT: r.stt,
        TEN_VN: r.ten_vn,
        TEN_EN: r.ten_en,
        MO_TA: r.mo_ta,
        PHAM_VI_DO: r.pham_vi_do,
        QUY_TRINH: r.quy_trinh,
        CMC: r.cmc,
        SEARCH_TEXT: r.search_text,
        CREATED_AT: r.created_at
    };
}

app.get('/api/calibrate-method', async (req, res) => {
    try {
        const rowsDb = await sql`SELECT * FROM CALIBRATE_METHOD ORDER BY STT ASC`;
        res.json(rowsDb.map(mapCalibrateMethodRow));
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Tìm kiếm thông minh phục vụ autocomplete khi user nhập tên thiết bị (giống /api/clock/search)
app.get('/api/calibrate-method/search', async (req, res) => {
    const q = (req.query.q || '').toString().trim();
    try {
        if (!q) {
            const rowsDb = await sql`SELECT * FROM CALIBRATE_METHOD ORDER BY STT ASC LIMIT 10`;
            return res.json(rowsDb.map(mapCalibrateMethodRow));
        }

        const queryStr = `%${q}%`;
        const rowsDb = await sql`
            SELECT *,
                CASE
                    WHEN LOWER(TEN_VN) = LOWER(${q}) OR LOWER(TEN_EN) = LOWER(${q}) THEN 0
                    WHEN LOWER(TEN_VN) LIKE LOWER(${queryStr}) OR LOWER(TEN_EN) LIKE LOWER(${queryStr}) THEN 1
                    ELSE 2
                END AS RELEVANCE
            FROM CALIBRATE_METHOD
            WHERE LOWER(TEN_VN) LIKE LOWER(${queryStr})
               OR LOWER(TEN_EN) LIKE LOWER(${queryStr})
               OR LOWER(SEARCH_TEXT) LIKE LOWER(${queryStr})
               OR LOWER(QUY_TRINH) LIKE LOWER(${queryStr})
            ORDER BY RELEVANCE ASC, STT ASC
            LIMIT 15
        `;
        res.json(rowsDb.map(mapCalibrateMethodRow));
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ================= API QUẢN LÝ DỰ ÁN =================

const quotation = require('./quotation');
quotation.register(app, sql);
require('./sale_quotes').register(app, sql);
app.get('/api/projects', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 10;
        const offset = (page - 1) * limit;
        const cacheKey = `${page}_${limit}`;
        if (serverCache.projects[cacheKey]) {
            const cachedProjects = serverCache.projects[cacheKey];
            if (cachedProjects.certCount !== undefined) return res.json(cachedProjects);
            // Older in-process prewarm payloads may not include the combined count.
            cachedProjects.certCount = await getCertCount();
            return res.json(cachedProjects);
        }

        const [rowsDb, statsResult, certCount] = await Promise.all([
            sql`SELECT * FROM PROJECTS ORDER BY CREATED_AT DESC LIMIT ${limit} OFFSET ${offset}`,
            sql`
                SELECT 
                    COUNT(*) as total,
                    COUNT(*) FILTER (WHERE status = 'In Progress') as progress,
                    COUNT(*) FILTER (WHERE status = 'Finished') as finished
                FROM PROJECTS
            `,
            getCertCount()
        ]);

        const rows = rowsDb.map(r => ({
            ID: r.id,
            TITLE: r.title,
            TECH: r.tech,
            STATUS: r.status,
            CREATED_AT: r.created_at
        }));
        serverCache.projects[cacheKey] = {
            data: rows, 
            total: parseInt(statsResult[0].total),
            progress: parseInt(statsResult[0].progress),
            finished: parseInt(statsResult[0].finished),
            certCount,
            page: page, 
            limit: limit 
        };
        res.json(serverCache.projects[cacheKey]);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/projects', async (req, res) => {
    invalidateServerCache();
    let { id, title, tech, status } = req.body;

    try {
        let finalId = id;
        let isNew = false;
        if (!finalId) {
            isNew = true;
            const lastRow = await sql`SELECT ID FROM PROJECTS WHERE ID LIKE 'PRJ-%' ORDER BY ID DESC LIMIT 1`;
            let nextNum = 1;
            if (lastRow.length > 0 && lastRow[0].id) {
                const parts = lastRow[0].id.split('-');
                const lastNum = parseInt(parts[1]);
                if (!isNaN(lastNum)) nextNum = lastNum + 1;
            }
            finalId = `PRJ-${String(nextNum).padStart(6, '0')}`;
        }

        const action = isNew ? "CREATE" : "UPDATE";
        const desc = isNew ? `Tạo mới dự án: "${title}"` : `Cập nhật trạng thái dự án "${title}" thành [${status}]`;

        await sql`
            INSERT INTO PROJECTS (ID, TITLE, TECH, STATUS) 
            VALUES (${finalId}, ${title}, ${tech}, ${status})
            ON CONFLICT (ID) DO UPDATE SET TITLE = EXCLUDED.TITLE, TECH = EXCLUDED.TECH, STATUS = EXCLUDED.STATUS
        `;

        logActivity(tech || "Hệ thống / KTV", action, "PROJECTS", finalId, desc).catch(e => console.warn('Lỗi log:', e.message));
        res.json({ success: true, ID: finalId });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/projects/:id', async (req, res) => {
    invalidateServerCache();
    const id = req.params.id;
    try {
        const row = await sql`SELECT TITLE FROM PROJECTS WHERE ID = ${id}`;
        const title = row.length > 0 ? row[0].title : "Không rõ tên";
        
        await sql.begin(async tx => {
            await tx`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
            await tx`DELETE FROM PROJECT_MACHINES WHERE PROJECT_ID = ${id}
                AND EQUIPMENT_NAME ~ ${' \\[SQ-[0-9]+\\]$'}`;
            await tx`DELETE FROM PROJECTS WHERE ID = ${id}`;
        });
        logActivity("Quản trị viên", "DELETE", "PROJECTS", id, `Đã xóa dự án: "${title}"`);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ================= API HIỆU CHUẨN & WORKSPACE =================

app.delete('/api/calibration/:certNo', async (req, res) => {
    invalidateServerCache();
    const certNo = req.params.certNo;
    const eqName = req.query.equipment_name || '';
    const compositeCertNo = eqName ? `${certNo}_${eqName}` : certNo;
    try {
        await Promise.all([
            sql`DELETE FROM CERTIFICATES WHERE CERT_NO = ${compositeCertNo} OR (CERT_NO = ${certNo} AND INSTRUMENT_NAME = ${eqName})`,
            sql`DELETE FROM CALIBRATION_POINTS WHERE CERT_NO = ${compositeCertNo} OR (CERT_NO = ${certNo} AND EQUIPMENT_NAME = ${eqName})`,
            sql`DELETE FROM CERTIFICATE_STANDARDS WHERE CERT_NO = ${compositeCertNo}`
        ]);
        if (/ \[SQ-\d+\]$/.test(eqName)) {
            await sql`DELETE FROM project_machines WHERE project_id=${'PRJ-'+certNo} AND equipment_name=${eqName}`;
        }
        logActivity("KTV", "DELETE", "CERTIFICATES", compositeCertNo, `Đã xóa dữ liệu hiệu chuẩn của máy ${eqName} trong chứng nhận ${certNo}`);
        res.json({ success: true, message: "Đã xóa dữ liệu hiệu chuẩn thành công!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/calibration/clone/:srcCertNo/:destCertNo', async (req, res) => {
    invalidateServerCache();
    const { srcCertNo, destCertNo } = req.params;
    try {
        const certs = await sql`
            SELECT * FROM CERTIFICATES 
            WHERE CERT_NO = ${srcCertNo} OR CERT_NO LIKE ${srcCertNo + '_%'}
        `;
        
        for (const cert of certs) {
            let newCertNo = destCertNo;
            if (cert.cert_no.includes('_')) {
                const parts = cert.cert_no.split('_');
                parts[0] = destCertNo;
                newCertNo = parts.join('_');
            }
            
            await sql`
                INSERT INTO CERTIFICATES 
                (CERT_NO, INSTRUMENT_NAME, INSTRUMENT_NAME_EN, MANUFACTURER, MANUFACTURER_ID, MODEL, MODEL_SERIAL, EQUIPMENT_ID, SERIAL_NUMBER, CUSTOMER_NAME, CUSTOMER_ADDRESS, CAL_DATE, RE_CAL_DATE, PROCEDURE, REF_STANDARD, TEMP_ENV, HUMI_ENV, HEAD_OF_LAB, DIRECTOR, SPEC_RANGE, SPEC_RESOLUTION)
                VALUES (${newCertNo}, ${cert.instrument_name || ''}, ${cert.instrument_name_en || ''}, ${cert.manufacturer || ''}, ${cert.manufacturer_id || ''}, ${cert.model || ''}, ${cert.model_serial || ''}, ${cert.equipment_id || ''}, ${cert.serial_number || ''}, ${cert.customer_name || ''}, ${cert.customer_address || ''}, ${cert.cal_date || ''}, ${nextCalibrationDate(cert.cal_date)}, ${cert.procedure || ''}, ${cert.ref_standard || ''}, ${cert.temp_env || ''}, ${cert.humi_env || ''}, ${cert.head_of_lab || ''}, ${cert.director || ''}, ${cert.spec_range || ''}, ${cert.spec_resolution || ''})
                ON CONFLICT (CERT_NO) DO UPDATE SET 
                    INSTRUMENT_NAME = EXCLUDED.INSTRUMENT_NAME, INSTRUMENT_NAME_EN = EXCLUDED.INSTRUMENT_NAME_EN, MANUFACTURER = EXCLUDED.MANUFACTURER, MANUFACTURER_ID = EXCLUDED.MANUFACTURER_ID, MODEL = EXCLUDED.MODEL, MODEL_SERIAL = EXCLUDED.MODEL_SERIAL, EQUIPMENT_ID = EXCLUDED.EQUIPMENT_ID, SERIAL_NUMBER = EXCLUDED.SERIAL_NUMBER, CUSTOMER_NAME = EXCLUDED.CUSTOMER_NAME, CUSTOMER_ADDRESS = EXCLUDED.CUSTOMER_ADDRESS, CAL_DATE = EXCLUDED.CAL_DATE, RE_CAL_DATE = EXCLUDED.RE_CAL_DATE, PROCEDURE = EXCLUDED.PROCEDURE, REF_STANDARD = EXCLUDED.REF_STANDARD, TEMP_ENV = EXCLUDED.TEMP_ENV, HUMI_ENV = EXCLUDED.HUMI_ENV, HEAD_OF_LAB = EXCLUDED.HEAD_OF_LAB, DIRECTOR = EXCLUDED.DIRECTOR, SPEC_RANGE = EXCLUDED.SPEC_RANGE, SPEC_RESOLUTION = EXCLUDED.SPEC_RESOLUTION
            `;
            
            const points = await sql`SELECT * FROM CALIBRATION_POINTS WHERE CERT_NO = ${cert.cert_no}`;
            await sql`DELETE FROM CALIBRATION_POINTS WHERE CERT_NO = ${newCertNo}`;
            if (points.length > 0) {
                const ptRows = points.map(p => ({
                    cert_no: newCertNo,
                    equipment_name: p.equipment_name || '',
                    parameter_name: p.parameter_name || '',
                    cal_point: p.cal_point || '',
                    as_found_value: p.as_found_value || '',
                    reference_value: p.reference_value || '',
                    uncertainty: p.uncertainty || '',
                    tolerance: p.tolerance || '',
                    conformity: p.conformity || '',
                    ref_equipment: p.ref_equipment || '',
                    standard_equipment: p.standard_equipment || ''
                }));
                await sql`
                    INSERT INTO CALIBRATION_POINTS ${
                        sql(ptRows, 'cert_no', 'equipment_name', 'parameter_name', 'cal_point', 'as_found_value', 'reference_value', 'uncertainty', 'tolerance', 'conformity', 'ref_equipment', 'standard_equipment')
                    }
                `;
            }
            
            const standards = await sql`SELECT * FROM CERTIFICATE_STANDARDS WHERE CERT_NO = ${cert.cert_no}`;
            await sql`DELETE FROM CERTIFICATE_STANDARDS WHERE CERT_NO = ${newCertNo}`;
            if (standards.length > 0) {
                const stdRows = standards.map(s => ({
                    cert_no: newCertNo,
                    eq_code: s.eq_code || '',
                    eq_name: s.eq_name || '',
                    std_cert_no: standardCertificateNumber(s.std_cert_no, cert.cert_no, cert.equipment_id),
                    link: s.link || '',
                    validity: standardDueDate(s.validity)
                }));
                await sql`
                    INSERT INTO CERTIFICATE_STANDARDS ${
                        sql(stdRows, 'cert_no', 'eq_code', 'eq_name', 'std_cert_no', 'link', 'validity')
                    }
                `;
            }
        }
        res.json({ success: true, message: "Duplicate calibration data successfully!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/calibration/:certNo', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const certNo = req.params.certNo;
    const eqName = req.query.equipment_name || '';
    const compositeCertNo = eqName ? `${certNo}_${eqName}` : certNo;


    try {
        const certRows = await sql`
            SELECT * FROM CERTIFICATES 
            WHERE CERT_NO = ${compositeCertNo} 
               OR (CERT_NO = ${certNo} AND (
                   ${eqName} = '' OR INSTRUMENT_NAME = ${eqName} OR INSTRUMENT_NAME_EN = ${eqName}
                   OR EXISTS (SELECT 1 FROM CALIBRATION_POINTS p WHERE p.CERT_NO = ${certNo} AND p.EQUIPMENT_NAME = ${eqName})
               ))
            ORDER BY 
                CASE 
                    WHEN CERT_NO = ${compositeCertNo} THEN 1 
                    ELSE 2 
                END ASC 
            LIMIT 1
        `;

        if (certRows.length === 0) {
            const resp = { success: true, dataExists: false, cert: null, points: [], standards: [] };
            return res.json(resp);
        }

        const targetCertNo = certRows[0].cert_no;

        const [pointsRows, standardsRows] = await Promise.all([
            sql`SELECT * FROM CALIBRATION_POINTS WHERE CERT_NO = ${targetCertNo} ORDER BY ID ASC`,
            sql`SELECT * FROM CERTIFICATE_STANDARDS WHERE CERT_NO = ${targetCertNo} ORDER BY ID ASC`
        ]);

        const toUpperKeys = (obj) => obj ? Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.toUpperCase(), v])) : null;

        const certificate = toUpperKeys(certRows[0]);
        const standards = await resolveStoredStandards(certificate, standardsRows.map(toUpperKeys), eqName);
        const resp = { 
            success: true,
            dataExists: true,
            cert: certificate,
            points: pointsRows.map(toUpperKeys), 
            standards
        };
        res.json(resp);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/calibration/save', async (req, res) => {
    const data = req.body;
    const currentWorker = req.body.currentUser || "Hệ thống / KTV";

    if (!data.certNo) {
        return res.status(400).json({ success: false, error: "Thiếu số chứng nhận (certNo)!" });
    }

    const certNo = data.certNo;
    const eqName = data.equipmentName || data.equipment_name || '';
    const compositeCertNo = eqName ? `${certNo}_${eqName}` : certNo;

    try {
        await saveCalibrationDataToDBHelper(data, data.certNo);
        serverCache.projects = {};
        serverCache.statsSummary = null;
        await logActivity(currentWorker, "UPDATE", "CERTIFICATES", data.certNo, `Cập nhật số liệu kết quả đo cho thiết bị ${data.instrumentName || ''} (Mã chuẩn: ${data.equipmentId || ''})`);
        res.json({ success: true, message: "Dữ liệu hiệu chuẩn đã được ghi nhận vào SQL ổn định!" });
    } catch (err) {
        console.error("❌ Lỗi lưu dữ liệu hiệu chuẩn:", err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ================= API MẪU THIẾT BỊ =================

async function getEquipmentTemplatesHelper(req, res) {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        const searchTerm = req.query.q ? `%${req.query.q.toLowerCase()}%` : null;
        const cacheKey = searchTerm || 'all';
        if (req.query.fresh !== '1' && serverCache.equipmentTemplates[cacheKey]) {
            return res.json(serverCache.equipmentTemplates[cacheKey]);
        }

        const whereClause = searchTerm 
            ? sql`WHERE LOWER(name) LIKE ${searchTerm} OR LOWER(name_vi) LIKE ${searchTerm}
                OR LOWER(name_en) LIKE ${searchTerm} OR LOWER(equipment_id) LIKE ${searchTerm}
                OR LOWER(manufacturer) LIKE ${searchTerm} OR LOWER(model) LIKE ${searchTerm}
                OR (equipment_id = 'EQ-000009' AND LOWER(${snaggingBoxNames.vi}::text) LIKE ${searchTerm})`
            : sql``;

        const templates = await sql`SELECT * FROM EQUIPMENT_TEMPLATES ${whereClause} ORDER BY equipment_id ASC`;

        if (templates.length === 0) return res.json([]);

        // Optimize: Fetch all template points for these templates in a single query using = ANY()
        const templateNames = templates.map(t => t.name || t.NAME);
        const points = await sql`
            SELECT * FROM TEMPLATE_POINTS 
            WHERE TEMPLATE_NAME = ANY(${templateNames}) 
            ORDER BY ID ASC
        `;

        // Group points by TEMPLATE_NAME in-memory
        const pointsByTemplate = {};
        for (const p of points) {
            const tName = p.template_name;
            if (!pointsByTemplate[tName]) {
                pointsByTemplate[tName] = [];
            }
            pointsByTemplate[tName].push({
                ID: p.id,
                TEMPLATE_NAME: p.template_name,
                PARAMETER_NAME: p.parameter_name,
                CAL_POINT: p.cal_point,
                AS_FOUND_VALUE: p.as_found_value,
                REFERENCE_VALUE: p.reference_value,
                UNCERTAINTY: p.uncertainty,
                TOLERANCE: p.tolerance,
                CONFORMITY: p.conformity,
                STANDARD_EQUIPMENT: p.standard_equipment
            });
        }

        for (let template of templates) {
            const templateName = template.name || template.NAME;
            const formPoints = pointsByTemplate[templateName] || [];
            if (template.equipment_id === 'EQ-000009') {
                template.name_vi = snaggingBoxNames.vi;
                template.name_en = snaggingBoxNames.en;
            }

            // Map sang key IN HOA cho frontend cũ nhận diện đúng
            template.NAME = template.name;
            template.NAME_VI = template.name_vi;
            template.NAME_EN = template.name_en || template.name;
            template.MANUFACTURER = template.manufacturer;
            template.NEXT_DUE = template.next_due;
            template.EQUIPMENT_ID = template.equipment_id;
            template.PROCEDURE = template.procedure;
            template.REF_STANDARD = template.ref_standard;
            template.MODEL = template.model;
            template.SERIAL_NUMBER = template.serial_number;
            template.MODEL_SERIAL = template.model_serial;
            template.MANUFACTURER_ID = template.manufacturer_id;
            template.SPEC_RANGE = template.spec_range;
            template.SPEC_RESOLUTION = template.spec_resolution;
            template.STANDARDS_USED = template.standards_used;
            template.REPORT_PROFILE = resolveEquipmentReportProfile(template.report_profile, templateName, template.equipment_id);
            template.formPoints = formPoints;
        }
        serverCache.equipmentTemplates[cacheKey] = templates;
        res.json(templates);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
}

app.get('/api/equipment-templates/lightbox/sources', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const [row] = await sql`
            SELECT report_profile FROM equipment_templates WHERE name = 'Lightbox' AND equipment_id = 'EQ-000041'
        `;
        if (!row) return res.status(404).json({ success: false, error: 'Không tìm thấy mẫu Lightbox.' });
        res.json({ success: true, entries: resolveEquipmentReportProfile(row.report_profile, 'Lightbox').catalog.entries });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/equipment-templates/lightbox/sources', async (req, res) => {
    const input = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
    if (!input || input.length > 80 || /^(?:__proto__|constructor|prototype|Nguồn sáng)$/i.test(input)) {
        return res.status(400).json({ success: false, error: 'Tên nguồn sáng không hợp lệ.' });
    }
    try {
        const name = await sql.begin(async tx => {
            const [row] = await tx`
                SELECT name, report_profile FROM equipment_templates
                WHERE equipment_id = 'EQ-000041' AND name = 'Lightbox' FOR UPDATE
            `;
            if (!row) return null;
            const profile = resolveEquipmentReportProfile(row.report_profile, 'Lightbox');
            const source = lightboxSourceName(profile.catalog, input);
            if (!Object.hasOwn(profile.catalog.entries, source)) profile.catalog.entries[source] = [];
            await tx`UPDATE equipment_templates SET report_profile = ${tx.json(profile)} WHERE name = ${row.name}`;
            return source;
        });
        if (!name) return res.status(404).json({ success: false, error: 'Không tìm thấy mẫu Lightbox.' });
        invalidateServerCache();
        res.json({ success: true, name });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/equipment-templates', async (req, res) => {
    await getEquipmentTemplatesHelper(req, res);
});

app.get('/api/equipment', async (req, res) => {
    await getEquipmentTemplatesHelper(req, res);
});

app.post('/api/equipment', async (req, res) => {
    invalidateServerCache();
    try {
        const { equipment_id, standard_name, manufacturer, due_date, procedure, ref_standard, points, model, serial_number, model_serial, manufacturer_id, spec_range, spec_resolution, standards_used, name_vi, name_en, nameEn, instrumentNameEn } = req.body;

        if (!equipment_id || !standard_name) {
            return res.status(400).json({ success: false, message: "Thiếu mã nhận diện hoặc tên thiết bị chuẩn!" });
        }

        const englishName = name_en || nameEn || instrumentNameEn || '';

        await sql.begin(async tx => {
            await tx`
                INSERT INTO EQUIPMENT_TEMPLATES (NAME, MANUFACTURER, NEXT_DUE, EQUIPMENT_ID, PROCEDURE, REF_STANDARD, MODEL, SERIAL_NUMBER, MODEL_SERIAL, MANUFACTURER_ID, SPEC_RANGE, SPEC_RESOLUTION, STANDARDS_USED, NAME_VI, NAME_EN)
                VALUES (${standard_name}, ${manufacturer || ''}, ${due_date || ''}, ${equipment_id}, ${procedure || ''}, ${ref_standard || ''}, ${model || ''}, ${serial_number || ''}, ${model_serial || ''}, ${manufacturer_id || ''}, ${spec_range || ''}, ${spec_resolution || ''}, ${standards_used || ''}, ${name_vi || ''}, ${englishName})
                ON CONFLICT (NAME) DO UPDATE SET
                    MANUFACTURER = EXCLUDED.MANUFACTURER,
                    NEXT_DUE = EXCLUDED.NEXT_DUE,
                    EQUIPMENT_ID = EXCLUDED.EQUIPMENT_ID,
                    PROCEDURE = EXCLUDED.PROCEDURE,
                    REF_STANDARD = EXCLUDED.REF_STANDARD,
                    MODEL = COALESCE(${model ?? null}, EQUIPMENT_TEMPLATES.MODEL),
                    SERIAL_NUMBER = COALESCE(${serial_number ?? null}, EQUIPMENT_TEMPLATES.SERIAL_NUMBER),
                    MODEL_SERIAL = COALESCE(${model_serial ?? null}, EQUIPMENT_TEMPLATES.MODEL_SERIAL),
                    MANUFACTURER_ID = COALESCE(${manufacturer_id ?? null}, EQUIPMENT_TEMPLATES.MANUFACTURER_ID),
                    SPEC_RANGE = COALESCE(${spec_range ?? null}, EQUIPMENT_TEMPLATES.SPEC_RANGE),
                    SPEC_RESOLUTION = COALESCE(${spec_resolution ?? null}, EQUIPMENT_TEMPLATES.SPEC_RESOLUTION),
                    STANDARDS_USED = COALESCE(${standards_used ?? null}, EQUIPMENT_TEMPLATES.STANDARDS_USED),
                    NAME_VI = EXCLUDED.NAME_VI,
                    NAME_EN = COALESCE(NULLIF(EXCLUDED.NAME_EN, ''), EQUIPMENT_TEMPLATES.NAME_EN)
            `;

            await tx`DELETE FROM TEMPLATE_POINTS WHERE TEMPLATE_NAME = ${standard_name}`;

            if (points && points.length > 0) {
                const ptRows = points.map(p => ({
                    template_name: standard_name,
                    parameter_name: p.parameter || p.parameterName || '',
                    cal_point: p.value || p.calPoint || '',
                    as_found_value: p.asFoundValue || '',
                    reference_value: p.referenceValue || p.refValue || '',
                    uncertainty: p.uncertainty || '',
                    tolerance: p.tolerance || '',
                    conformity: p.conformity || '',
                    standard_equipment: p.standardEquipment || ''
                }));
                await tx`
                    INSERT INTO TEMPLATE_POINTS ${
                        tx(ptRows, 'template_name', 'parameter_name', 'cal_point', 'as_found_value', 'reference_value', 'uncertainty', 'tolerance', 'conformity', 'standard_equipment')
                    }
                `;
            }
        });

        invalidateServerCache();
        logActivity("Hệ thống / KTV", "UPDATE", "EQUIPMENT_TEMPLATES", equipment_id, `Lưu mẫu thiết bị: ${standard_name}`).catch(e => console.warn('Lỗi log:', e.message));
        return res.json({ success: true, message: `Thiết bị chuẩn "${standard_name}" đã được lưu thành công!` });
    } catch (err) {
        return res.status(500).json({ success: false, message: "Lỗi xử lý API nội bộ.", error: err.message });
    }
});

app.delete('/api/equipment-templates/:name', async (req, res) => {
    invalidateServerCache();
    const name = req.params.name;
    try {
        await sql`DELETE FROM TEMPLATE_POINTS WHERE TEMPLATE_NAME = ${name}`;
        await sql`DELETE FROM EQUIPMENT_TEMPLATES WHERE NAME = ${name}`;
        logActivity("Hệ thống", "DELETE", "EQUIPMENT_TEMPLATES", name, `Đã xóa mẫu thiết bị: ${name}`);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ================= API QUẢN LÝ KHÁCH HÀNG =================

let customersSchemaPromise = null;
function ensureCustomersSchema() {
    if (!customersSchemaPromise) {
        customersSchemaPromise = (async () => {
            await sql`CREATE TABLE IF NOT EXISTS CUSTOMERS (
                ID TEXT PRIMARY KEY,
                NAME TEXT,
                COMPANY TEXT,
                PHONE TEXT,
                TAX TEXT,
                EMAIL TEXT,
                ADDRESS TEXT,
                BILLING_ADDRESS TEXT,
                CONTACT TEXT,
                NOTE TEXT
            )`;
            await sql.unsafe(`
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS NAME TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS COMPANY TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS PHONE TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS TAX TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS EMAIL TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS ADDRESS TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS BILLING_ADDRESS TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS CONTACT TEXT;
                ALTER TABLE CUSTOMERS ADD COLUMN IF NOT EXISTS NOTE TEXT;
            `);
        })().catch(err => {
            customersSchemaPromise = null;
            throw err;
        });
    }
    return customersSchemaPromise;
}

app.get('/api/customers', async (req, res) => {
    try {
        await ensureCustomersSchema();
        res.setHeader('Cache-Control', 'private, no-store');
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 15;
        const offset = (page - 1) * limit;

        const searchTerm = req.query.q ? `%${req.query.q.toLowerCase()}%` : null;

        const whereClause = searchTerm 
            ? sql`WHERE LOWER(name) LIKE ${searchTerm} OR LOWER(company) LIKE ${searchTerm} OR LOWER(phone) LIKE ${searchTerm} OR LOWER(id) LIKE ${searchTerm}`
            : sql``;

        const rowsDb = await sql`
            SELECT * FROM CUSTOMERS 
            ${whereClause}
            ORDER BY ID DESC 
            LIMIT ${limit} OFFSET ${offset}
        `;
        
        const totalCountResult = await sql`SELECT COUNT(*) FROM CUSTOMERS ${whereClause}`;
        const total = parseInt(totalCountResult[0].count);

        const rows = rowsDb.map(r => ({
            ID: r.id,
            NAME: r.name,
            COMPANY: r.company,
            PHONE: r.phone,
            TAX: r.tax,
            EMAIL: r.email,
            ADDRESS: r.address,
            BILLING_ADDRESS: r.billing_address,
            CONTACT: r.contact,
            NOTE: r.note
        }));

        // Also get VIP count for stats, respecting search filter if present
        const vipCountResult = await sql`SELECT COUNT(*) FROM CUSTOMERS ${whereClause} ${searchTerm ? sql`AND` : sql`WHERE`} UPPER(NOTE) LIKE '%VIP%'`;
        const vipCount = parseInt(vipCountResult[0].count);

        res.json({ data: rows, total: total, vipCount: vipCount, page: page, limit: limit });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/customers', async (req, res) => {
    invalidateServerCache();
    let { id, name, company, phone, tax, email, address, billing_address, contact, note } = req.body;

    if (!name || !company || !phone) {
        return res.status(400).json({ success: false, error: "Thiếu thông tin bắt buộc: Tên đại diện, Công ty, Số điện thoại" });
    }

    try {
        await ensureCustomersSchema();
        let finalId = id;
        if (!finalId) {
            const lastRow = await sql`SELECT ID FROM CUSTOMERS WHERE ID LIKE 'CUST-%' ORDER BY ID DESC LIMIT 1`;
            let nextNum = 1;
            if (lastRow.length > 0 && lastRow[0].id) {
                const match = lastRow[0].id.match(/CUST-(\d+)/);
                if (match) nextNum = parseInt(match[1]) + 1;
            }
            finalId = `CUST-${String(nextNum).padStart(6, '0')}`;
        }

        const isNew = (!id);
        const action = isNew ? "CREATE" : "UPDATE";
        const desc = isNew ? `Thêm mới đối tác: "${name.trim()}" (${company.trim()})` : `Cập nhật thông tin đối tác: "${name.trim()}" (${finalId})`;

        await sql`
            INSERT INTO CUSTOMERS (ID, NAME, COMPANY, PHONE, TAX, EMAIL, ADDRESS, BILLING_ADDRESS, CONTACT, NOTE)
            VALUES (${finalId}, ${name.trim()}, ${company.trim()}, ${phone.trim()}, ${(tax || '').trim()}, ${(email || '').trim()}, ${(address || '').trim()}, ${(billing_address || '').trim()}, ${(contact || '').trim()}, ${(note || '').trim()})
            ON CONFLICT (ID) DO UPDATE SET NAME = EXCLUDED.NAME, COMPANY = EXCLUDED.COMPANY, PHONE = EXCLUDED.PHONE, TAX = EXCLUDED.TAX, EMAIL = EXCLUDED.EMAIL, ADDRESS = EXCLUDED.ADDRESS, BILLING_ADDRESS = EXCLUDED.BILLING_ADDRESS, CONTACT = EXCLUDED.CONTACT, NOTE = EXCLUDED.NOTE
        `;

        logActivity("Hệ thống / KTV", action, "CUSTOMERS", finalId, desc);
        return res.json({ success: true, ID: finalId, message: isNew ? "Thêm khách hàng thành công" : "Cập nhật thành công" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/customers/:id', async (req, res) => {
    invalidateServerCache();
    const id = req.params.id;
    try {
        await ensureCustomersSchema();
        const row = await sql`SELECT NAME, COMPANY FROM CUSTOMERS WHERE ID = ${id}`;
        const info = row.length > 0 ? `${row[0].name || ''} - ${row[0].company || ''}` : id;

        const result = await sql`DELETE FROM CUSTOMERS WHERE ID = ${id} RETURNING *`;
        if (result.length === 0) return res.status(404).json({ success: false, error: "Không tìm thấy khách hàng" });

        logActivity("Quản trị viên", "DELETE", "CUSTOMERS", id, `Đã xóa hồ sơ: ${info}`);
        res.json({ success: true, message: `Đã xóa thành công khách hàng ${id}` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/customers/search', async (req, res) => {
    const q = (req.query.q || '').toString().trim().toLowerCase();
    if (!q) {
        // Return top 10 recently added customers if no query
        const rowsDb = await sql`SELECT * FROM CUSTOMERS ORDER BY ID DESC LIMIT 10`;
        const rows = rowsDb.map(r => ({
            ID: r.id, NAME: r.name, COMPANY: r.company, PHONE: r.phone, TAX: r.tax, EMAIL: r.email, ADDRESS: r.address, BILLING_ADDRESS: r.billing_address, CONTACT: r.contact, NOTE: r.note
        }));
        return res.json(rows);
    }

    try {
        const queryStr = `%${q}%`;
        const rowsDb = await sql`
            SELECT *,
                CASE
                    WHEN LOWER(ID) = ${q} OR LOWER(NAME) = ${q} THEN 0
                    WHEN LOWER(ID) LIKE ${queryStr} OR LOWER(NAME) LIKE ${queryStr} THEN 1
                    ELSE 2
                END AS RELEVANCE
            FROM CUSTOMERS
            WHERE LOWER(ID) LIKE ${queryStr}
               OR LOWER(NAME) LIKE ${queryStr}
               OR LOWER(COMPANY) LIKE ${queryStr}
               OR LOWER(PHONE) LIKE ${queryStr}
            ORDER BY RELEVANCE ASC, NAME ASC
            LIMIT 15
        `;
        const rows = rowsDb.map(r => ({ ID: r.id, NAME: r.name, COMPANY: r.company, PHONE: r.phone, TAX: r.tax, EMAIL: r.email, ADDRESS: r.address, BILLING_ADDRESS: r.billing_address, CONTACT: r.contact, NOTE: r.note }));
        res.json(rows);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ================= NHẬT KÝ & THỐNG KÊ =================

app.get('/api/audit-logs', async (req, res) => {
    try {
        const rowsDb = await sql`SELECT * FROM ACTIVITY_LOGS ORDER BY TIMESTAMP DESC LIMIT 200`;
        const rows = rowsDb.map(r => ({
            ID: r.id,
            USER_NAME: r.user_name,
            ACTION_TYPE: r.action_type,
            TARGET_TABLE: r.target_table,
            TARGET_ID: r.target_id,
            DESCRIPTION: r.description,
            TIMESTAMP: r.timestamp
        }));
        res.json(rows);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/stats/summary', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        if (serverCache.statsSummary) {
            return res.json(serverCache.statsSummary);
        }
        serverCache.statsSummary = { certCount: await getCertCount() };
        res.json(serverCache.statsSummary);
    } catch (err) {
        res.status(500).json({ success: false });
    }
});

// Tạo thư mục static (dùng try-catch cho Vercel serverless read-only filesystem)
const staticDir = path.join(__dirname, 'static');
try {
    if (!fs.existsSync(staticDir)) fs.mkdirSync(staticDir, { recursive: true });
} catch (e) {
    console.warn('⚠️ Không thể tạo thư mục static (Vercel read-only?):', e.message);
}

let calibrationRawSchema;
function ensureCalibrationRawSchema() {
    calibrationRawSchema ||= sql`ALTER TABLE CERTIFICATES ADD COLUMN IF NOT EXISTS RAW_DATA JSONB`.catch(error => {
        calibrationRawSchema = null;
        throw error;
    });
    return calibrationRawSchema;
}

// Hàm helper xuất file đồng bộ cơ sở dữ liệu trước khi xử lý
async function saveCalibrationDataToDBHelper(data, cert_no) {
    const eqName = data.equipmentName || data.equipment_name || '';
    const compositeCertNo = eqName ? `${cert_no}_${eqName}` : cert_no;

    const rawData = data.raw_data || data.balanceRawData || data.ovenRawData;
    if (rawData) await ensureCalibrationRawSchema();
    await sql.begin(async tx => {
        await tx`
            INSERT INTO CERTIFICATES
            (CERT_NO, INSTRUMENT_NAME, INSTRUMENT_NAME_EN, MANUFACTURER, MANUFACTURER_ID, MODEL, MODEL_SERIAL, EQUIPMENT_ID, SERIAL_NUMBER, CUSTOMER_NAME, CUSTOMER_ADDRESS, CAL_DATE, RE_CAL_DATE, PROCEDURE, REF_STANDARD, TEMP_ENV, HUMI_ENV, HEAD_OF_LAB, DIRECTOR, SPEC_RANGE, SPEC_RESOLUTION)
            VALUES (${compositeCertNo}, ${data.instrumentName || data.instrument_name || ''}, ${data.instrumentNameEn || data.instrument_name_en || ''}, ${data.manufacturer || ''}, ${data.manufacturerId || data.manufacturer_id || ''}, ${data.model || ''}, ${data.modelSerial || data.model_serial || ''}, ${data.equipmentId || data.equipment_id || ''}, ${data.serialNumber || data.serial_number || ''}, ${data.customerName || data.customer_name || ''}, ${data.customerAddress || data.customer_address || ''}, ${data.calDate || data.cal_date || ''}, ${nextCalibrationDate(data.calDate || data.cal_date)}, ${data.procedure || ''}, ${data.refStandard || data.ref_standard || ''}, ${data.tempEnv || data.temp_env || ''}, ${data.humiEnv || data.humi_env || ''}, ${data.headOfLab || data.head_of_lab || ''}, ${data.director || ''}, ${data.specRange || ''}, ${data.specResolution || ''})
            ON CONFLICT (CERT_NO) DO UPDATE SET INSTRUMENT_NAME = EXCLUDED.INSTRUMENT_NAME, INSTRUMENT_NAME_EN = EXCLUDED.INSTRUMENT_NAME_EN, MANUFACTURER = EXCLUDED.MANUFACTURER, MANUFACTURER_ID = EXCLUDED.MANUFACTURER_ID, MODEL = EXCLUDED.MODEL, MODEL_SERIAL = EXCLUDED.MODEL_SERIAL, EQUIPMENT_ID = EXCLUDED.EQUIPMENT_ID, SERIAL_NUMBER = EXCLUDED.SERIAL_NUMBER, CUSTOMER_NAME = EXCLUDED.CUSTOMER_NAME, CUSTOMER_ADDRESS = EXCLUDED.CUSTOMER_ADDRESS, CAL_DATE = EXCLUDED.CAL_DATE, RE_CAL_DATE = EXCLUDED.RE_CAL_DATE, PROCEDURE = EXCLUDED.PROCEDURE, REF_STANDARD = EXCLUDED.REF_STANDARD, TEMP_ENV = EXCLUDED.TEMP_ENV, HUMI_ENV = EXCLUDED.HUMI_ENV, HEAD_OF_LAB = EXCLUDED.HEAD_OF_LAB, DIRECTOR = EXCLUDED.DIRECTOR, SPEC_RANGE = EXCLUDED.SPEC_RANGE, SPEC_RESOLUTION = EXCLUDED.SPEC_RESOLUTION
        `;

        if (rawData) {
            await tx`UPDATE CERTIFICATES SET RAW_DATA = ${tx.json(rawData)} WHERE CERT_NO = ${compositeCertNo}`;
        }
        await tx`DELETE FROM CALIBRATION_POINTS WHERE CERT_NO = ${compositeCertNo}`;
        const points = data.points || [];
        if (points.length > 0) {
            const ptRows = points.map(p => {
                const standardVal = p.refEq || p.standardEquipment || p.standard_equipment || '';
                const refValValue = p.referenceValue || p.refValue || p.reference_value || '';
                return {
                    cert_no: compositeCertNo,
                    equipment_name: eqName,
                    parameter_name: p.parameterName || p.param || '',
                    cal_point: p.calPoint || p.point || '',
                    as_found_value: p.asFoundValue || p.found || '',
                    reference_value: refValValue,
                    uncertainty: p.uncertainty || p.unc || '',
                    tolerance: p.tolerance || p.tol || '',
                    conformity: p.conformity || p.conf || '',
                    ref_equipment: standardVal,
                    standard_equipment: standardVal
                };
            });
            await tx`
                INSERT INTO CALIBRATION_POINTS ${
                    tx(ptRows, 'cert_no', 'equipment_name', 'parameter_name', 'cal_point', 'as_found_value', 'reference_value', 'uncertainty', 'tolerance', 'conformity', 'ref_equipment', 'standard_equipment')
                }
            `;
        }

        await tx`DELETE FROM CERTIFICATE_STANDARDS WHERE CERT_NO = ${compositeCertNo}`;
        const stds = await resolveStoredStandards({
            CERT_NO: compositeCertNo,
            EQUIPMENT_ID: data.equipmentId || data.equipment_id,
            INSTRUMENT_NAME: data.instrumentName || data.instrument_name,
            INSTRUMENT_NAME_EN: data.instrumentNameEn || data.instrument_name_en
        }, data.standards || [], data.equipmentName);
        if (stds.length > 0) {
            const stdRows = stds.map(s => ({
                cert_no: compositeCertNo,
                eq_code: s.EQ_CODE,
                eq_name: s.EQ_NAME,
                std_cert_no: s.STD_CERT_NO,
                link: s.LINK,
                validity: s.VALIDITY
            }));
            await tx`
                INSERT INTO CERTIFICATE_STANDARDS ${
                    tx(stdRows, 'cert_no', 'eq_code', 'eq_name', 'std_cert_no', 'link', 'validity')
                }
            `;
        }

    });
    serverCache.projects = {};
    serverCache.machines = {};
    serverCache.statsSummary = null;
}

// ================= EXPORT CHỨNG NHẬN =================

app.post('/api/calibration/export-pdf', async (req, res) => {
    const data = req.body;
    const cert_no = data.cert_no || data.certNo;
    const isPreview = req.query.preview === '1' || req.query.preview === 'true' || req.headers['x-preview'] === '1';

    if (!cert_no) return res.status(400).json({ success: false, message: "Thiếu số chứng nhận cert_no!" });

    try {
        const eqName = data.equipmentName || data.equipment_name || '';
        const compositeCertNo = eqName ? `${cert_no}_${eqName}` : cert_no;
        if (!isPreview && !requireProductionStorage(res)) return;
        const fileName = isConfigured() ? createExportFilename(compositeCertNo, 'pdf') : `GCN_${compositeCertNo.replace(/[^a-zA-Z0-9]/g, "_")}.pdf`;
        
        // Bản chính thức: lưu dữ liệu rồi tạo token nếu chưa có (token cũ không đổi).
        // Bản xem trước: không ghi DB, không tạo token; chỉ đọc token hiện có để in QR.
        if (!isPreview) await saveCalibrationDataToDBHelper(data, cert_no);
        const publicToken = isPreview
            ? await getExistingCertificateToken(compositeCertNo)
            : await ensureCertificateToken(compositeCertNo);
        if (!isPreview && !publicToken) throw new Error('Không thể tạo mã công khai cho giấy chứng nhận.');
        const downloadUrl = publicToken ? buildCertificateQrUrl(publicToken) : '';

        const generatePDF = getGeneratePDF();
        const pdfBuffer = await generatePDF({ 
            certNo: compositeCertNo, 
            downloadUrl, 
            equipmentName: eqName, 
            accreditedMethods: data.accreditedMethods || [],
            data: data,
            saveToFile: !isPreview && !isConfigured()
        });

        let fileUrl = null;
        if (!isPreview && isConfigured()) {
            fileUrl = await persistExport(pdfBuffer, fileName, 'application/pdf');
            // Chỉ cập nhật PDF_URL sau khi upload thành công.
            await updateCertificatePdfUrl(compositeCertNo, fileUrl);
        }

        // Hỗ trợ trả về nhị phân trực tiếp (Blob Stream) cho browser - cực nhanh, không qua Base64
        if (req.headers.accept === 'application/pdf' || req.query.format === 'blob') {
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
            return res.send(pdfBuffer);
        }

        const base64 = pdfBuffer.toString('base64');
        
        // Lấy public URL của Supabase trước (tính toán offline nhanh chóng)
        
        
        // Fallback: dùng local URL nếu chưa/không cấu hình Supabase
        if (!fileUrl) {
            const requestBaseUrl = req.protocol + '://' + req.get('host');
            const fileUrlPath = process.env.VERCEL ? `/api/static/${fileName}` : `/static/${fileName}`;
            fileUrl = `${requestBaseUrl}${fileUrlPath}`;
        }

        logActivity("Hệ thống / KTV", "EXPORT_PDF", "CERTIFICATES", compositeCertNo, `Xuất PDF: ${fileName}`);
        res.json({ 
            success: true, 
            message: `Đã xuất thành công ${fileName}`, 
            file_url: fileUrl,
            base64: base64,
            filename: fileName,
            mimeType: 'application/pdf'
        });
    } catch (err) {
        console.error('EXPORT-PDF ERROR STACK:', err.stack);
        res.status(500).json({ success: false, error: 'Không thể xuất PDF. Vui lòng thử lại hoặc liên hệ quản trị viên.' });
    }
});

app.get('/api/calibration/export-pdf/:certNo', async (req, res) => {
    const cert_no = req.params.certNo;
    const eqName = req.query.equipment_name || '';
    const compositeCertNo = eqName ? `${cert_no}_${eqName}` : cert_no;
    if (!requireProductionStorage(res)) return;
    const fileName = isConfigured() ? createExportFilename(compositeCertNo, 'pdf') : `GCN_${compositeCertNo.replace(/[^a-zA-Z0-9]/g, "_")}.pdf`;

    try {
        const publicToken = await ensureCertificateToken(compositeCertNo);
        if (!publicToken) throw new Error('Không tìm thấy dữ liệu chứng nhận để tạo mã công khai.');
        const downloadUrl = buildCertificateQrUrl(publicToken);

        const generatePDF = getGeneratePDF();
        const pdfBuffer = await generatePDF({ certNo: compositeCertNo, downloadUrl, equipmentName: eqName });
        const base64 = pdfBuffer.toString('base64');
        let fileUrl = isConfigured() ? await persistExport(pdfBuffer, fileName, 'application/pdf') : null;
        // Chỉ cập nhật PDF_URL sau khi upload thành công.
        if (fileUrl) await updateCertificatePdfUrl(compositeCertNo, fileUrl);
        if (!fileUrl) {
            const requestBaseUrl = req.protocol + '://' + req.get('host');
            const fileUrlPath = process.env.VERCEL ? `/api/static/${fileName}` : `/static/${fileName}`;
            fileUrl = `${requestBaseUrl}${fileUrlPath}`;
        }
        res.json({
            success: true,
            pdf_url: fileUrl || (process.env.VERCEL ? `/api/static/${fileName}` : `/static/${fileName}`),
            file_url: fileUrl,
            base64: base64,
            filename: fileName,
            mimeType: 'application/pdf'
        });
    } catch (err) {
        console.error('GET EXPORT-PDF ERROR:', err.stack);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/calibration/export-excel', async (req, res) => {
    const data = req.body;
    const cert_no = data.cert_no || data.certNo;

    if (!cert_no) return res.status(400).json({ success: false, message: "Thiếu số chứng nhận cert_no!" });

    try {
        const eqName = data.equipmentName || data.equipment_name || '';
        const compositeCertNo = eqName ? `${cert_no}_${eqName}` : cert_no;
        if (!requireProductionStorage(res)) return;
        const fileName = isConfigured() ? createExportFilename(compositeCertNo, 'xlsx') : `GCN_${compositeCertNo.replace(/[^a-zA-Z0-9]/g, "_")}.xlsx`;

        await saveCalibrationDataToDBHelper(data, cert_no);

        const generateExcel = getGenerateExcel();
        await generateExcel({ certNo: compositeCertNo, filename: fileName, equipmentName: eqName, accreditedMethods: data.accreditedMethods || [], data: data });

        const outputDir = process.env.VERCEL ? require('os').tmpdir() : path.join(__dirname, 'static');
        const filePath = path.join(outputDir, fileName);
        let base64 = null;
        let fileUrl = null;
        if (!fs.existsSync(filePath)) throw new Error('Excel generator did not create the export file.');
        {
            const buf = fs.readFileSync(filePath);
            base64 = buf.toString('base64');
            
            if (isConfigured()) fileUrl = await persistExport(buf, fileName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        }
        
        // Fallback: dùng local URL nếu chưa/không cấu hình Supabase
        if (!fileUrl) {
            const requestBaseUrl = req.protocol + '://' + req.get('host');
            const fileUrlPath = process.env.VERCEL ? `/api/static/${fileName}` : `/static/${fileName}`;
            fileUrl = `${requestBaseUrl}${fileUrlPath}`;
        }

        logActivity("Hệ thống / KTV", "EXPORT_EXCEL", "CERTIFICATES", cert_no, `Xuất Excel: ${fileName}`);
        res.json({ 
            success: true, 
            message: `Đã xuất thành công ${fileName}`, 
            file_url: fileUrl,
            base64: base64,
            filename: fileName,
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/calibration/export-docx', async (req, res) => {
    const data = req.body;
    const cert_no = data.cert_no || data.certNo;
    const preview = req.query.preview === '1';
    const eqName = data.equipmentName || data.equipment_name || '';
    const { isTearingTester, isMullenTester } = require('./public/measurement_report');
    const templatePreview = preview && [eqName, data.instrumentNameEn, data.instrument_name_en]
        .some(name => isTearingTester(name) || isMullenTester(name));

    if (!cert_no) return res.status(400).json({ success: false, message: "Thiếu số chứng nhận cert_no!" });
    if (preview && process.platform !== 'win32' && !templatePreview) {
        return res.status(503).json({ error: 'Xem trước Word trong trang cần máy chủ Windows có Microsoft Word.' });
    }

    try {
        const compositeCertNo = eqName ? `${cert_no}_${eqName}` : cert_no;
        if (!preview && !requireProductionStorage(res)) return;
        const safeCert = String(compositeCertNo).replace(/[^a-zA-Z0-9]/g, '_').slice(0, 100);
        const version = crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 24);
        const fileName = data.wordArtifactId ? `GCN_${safeCert}_${version}.docx` :
            isConfigured() ? createExportFilename(compositeCertNo, 'docx') : `GCN_${safeCert}.docx`;

        // Bản xem trước: không ghi DB, không tạo token; chỉ đọc token hiện có.
        // Bản chính thức: lưu dữ liệu rồi tạo token nếu chưa có. Xuất Word không ghi đè PDF_URL.
        if (!preview) await saveCalibrationDataToDBHelper(data, cert_no);
        const publicToken = preview
            ? await getExistingCertificateToken(compositeCertNo)
            : await ensureCertificateToken(compositeCertNo);
        const downloadUrl = publicToken ? buildCertificateQrUrl(publicToken) : '';

        const generateDocx = getGenerateDocx();
        const docxBuffer = await generateDocx({ certNo: compositeCertNo, filename: fileName, downloadUrl, equipmentName: eqName, accreditedMethods: data.accreditedMethods || [], data, bufferOnly: preview });
        if (preview) {
            const { renderWordPreview } = require('./render_word_preview');
            let pdf;
            if (process.platform === 'win32') {
                try {
                    pdf = await renderWordPreview(docxBuffer);
                } catch (error) {
                    if (!templatePreview) throw error;
                }
            }
            if (!pdf && templatePreview) {
                pdf = await getGeneratePDF()({
                    certNo: compositeCertNo, downloadUrl, equipmentName: eqName,
                    accreditedMethods: data.accreditedMethods || [], data, saveToFile: false
                });
            }
            res.setHeader('Cache-Control', 'private, no-store');
            return res.type('application/pdf').send(pdf);
        }
        const base64 = docxBuffer.toString('base64');
        let fileUrl = isConfigured()
            ? await persistExport(docxBuffer, fileName, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
            : null;
        
        // Fallback: dùng local URL nếu chưa/không cấu hình Supabase
        if (!fileUrl) {
            const requestBaseUrl = req.protocol + '://' + req.get('host');
            const fileUrlPath = process.env.VERCEL ? `/api/static/${fileName}` : `/static/${fileName}`;
            fileUrl = `${requestBaseUrl}${fileUrlPath}`;
        }

        logActivity("Hệ thống / KTV", "EXPORT_DOCX", "CERTIFICATES", cert_no, `Xuất Word: ${fileName}`);
        res.json({ 
            success: true, 
            message: `Đã xuất thành công ${fileName}`, 
            file_url: fileUrl,
            base64: base64,
            filename: fileName,
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        });
    } catch (err) {
        console.error('Word export failed:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ================= API THÔNG TIN SERVER & LOGIN =================

app.get('/api/server/info', (req, res) => {
    res.json({ baseUrl: getBaseUrl(), lanIp: getLANIP(), port: port, publicUrl: process.env.PUBLIC_URL || null });
});

// ================= AUTH — LOGIN & REGISTER =================

app.post('/api/auth/register', async (req, res) => {
    let { username, password } = req.body;
    if (IS_PRODUCTION) return res.status(403).json({ success: false, message: 'Tài khoản production do quản trị viên tạo.' });
    if (!username || !password) {
        return res.status(400).json({ success: false, message: "Vui lòng nhập tên đăng nhập và mật khẩu!" });
    }
    username = username.trim().toLowerCase();
    if (username.length < 3) {
        return res.status(400).json({ success: false, message: "Tên đăng nhập phải có ít nhất 3 ký tự!" });
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(username)) {
        return res.status(400).json({ success: false, message: "Tên đăng nhập chỉ được chứa chữ cái, số, dấu gạch dưới và dấu gạch ngang!" });
    }
    if (typeof password !== 'string' || password.length < 12) {
        return res.status(400).json({ success: false, message: "Mật khẩu phải có ít nhất 12 ký tự!" });
    }
    try {
        const existing = await sql`SELECT USERNAME FROM USERS WHERE USERNAME = ${username}`;
        if (existing.length > 0) {
            return res.status(409).json({ success: false, message: "Tên đăng nhập đã tồn tại!" });
        }
        const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
        await sql`
            INSERT INTO USERS (USERNAME, PASSWORD, FULL_NAME, ROLE)
            VALUES (${username}, ${hashedPassword}, ${username}, 'user')
        `;
        logActivity(username, "REGISTER", "USERS", username, `Tài khoản mới đăng ký: ${username}`);
        res.json({ success: true, message: "Đăng ký tài khoản thành công!" });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/auth/login', async (req, res) => {
    let { username, password } = req.body;
    if (!SESSION_SECRET) {
        return res.status(503).json({
            success: false,
            message: 'Cấu hình phiên đăng nhập chưa hoàn tất. Hãy đặt SESSION_SECRET (ít nhất 32 ký tự) hoặc cấu hình biến kết nối PostgreSQL trên Vercel.',
        });
    }
    if (!username || !password) {
        return res.status(400).json({ success: false, message: "Vui lòng nhập tên đăng nhập và mật khẩu!" });
    }
    username = username.trim().toLowerCase();
    if (IS_PRODUCTION && username === 'admin' && password === 'admin') {
        return res.status(401).json({ success: false, message: 'Tài khoản admin đang dùng mật khẩu mặc định. Hãy đổi mật khẩu trước khi đăng nhập production.' });
    }
    try {
        const rows = await sql`SELECT * FROM USERS WHERE USERNAME = ${username}`;
        if (rows.length === 0) {
            return res.status(401).json({ success: false, message: "Tài khoản hoặc mật khẩu không chính xác!" });
        }
        const user = rows[0];
        const passwordMatch = await bcrypt.compare(password, user.password);
        if (!passwordMatch) {
            return res.status(401).json({ success: false, message: "Tài khoản hoặc mật khẩu không chính xác!" });
        }
        const expiresAt = Date.now() + SESSION_MAX_AGE * 1000;
        res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(signSession(user.username, expiresAt))}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}${IS_PRODUCTION ? '; Secure' : ''}`);
        logActivity(user.full_name || username, "LOGIN", "USERS", username, `Đăng nhập hệ thống`);
        res.json({ success: true, user: { username: user.username, fullName: user.full_name, role: user.role } });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${IS_PRODUCTION ? '; Secure' : ''}`);
    res.json({ success: true });
});

// ================= AUTH — USER MANAGEMENT (ADMIN ONLY) =================

// Admin permissions are derived from the verified server-side session.
async function requireAdmin(req, res) {
    if (!req.user) {
        res.status(401).json({ success: false, message: "Thiếu thông tin xác thực!" });
        return null;
    }
    if (req.user.role !== 'admin') {
        res.status(403).json({ success: false, message: "Bạn không có quyền thực hiện thao tác này!" });
        return null;
    }
    return true;
}

// GET: Lấy danh sách users (admin only)
app.get('/api/auth/users', async (req, res) => {
    const authorized = await requireAdmin(req, res);
    if (!authorized) return;
    try {
        const rowsDb = await sql`SELECT ID, USERNAME, FULL_NAME, ROLE FROM USERS ORDER BY USERNAME ASC`;
        const users = rowsDb.map(u => ({
            ID: u.id,
            USERNAME: u.username,
            FULL_NAME: u.full_name,
            ROLE: u.role
        }));
        res.json({ success: true, users: users });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST: Admin tạo user mới (admin only)
app.post('/api/auth/users', async (req, res) => {
    const authorized = await requireAdmin(req, res);
    if (!authorized) return;
    let { username, password, full_name, role } = req.body;
    if (!username || !password) {
        return res.status(400).json({ success: false, message: "Vui lòng nhập tên đăng nhập và mật khẩu!" });
    }
    username = username.trim().toLowerCase();
    if (username.length < 3) {
        return res.status(400).json({ success: false, message: "Tên đăng nhập phải có ít nhất 3 ký tự!" });
    }
    if (typeof password !== 'string' || password.length < 12) {
        return res.status(400).json({ success: false, message: "Mật khẩu must be at least 12 characters." });
    }
    try {
        const existing = await sql`SELECT USERNAME FROM USERS WHERE USERNAME = ${username}`;
        if (existing.length > 0) {
            return res.status(409).json({ success: false, message: "Tên đăng nhập đã tồn tại!" });
        }
        const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
        const safeRole = ['admin','user','sale'].includes(role) ? role : 'user';
        const displayName = full_name || username;
        const result = await sql`
            INSERT INTO USERS (USERNAME, PASSWORD, FULL_NAME, ROLE)
            VALUES (${username}, ${hashedPassword}, ${displayName}, ${safeRole})
            RETURNING ID
        `;
        logActivity(req.user.username, "CREATE", "USERS", result[0]?.id?.toString() || username, `Admin tạo tài khoản: ${username} (${safeRole})`);
        res.json({ success: true, message: `Tạo tài khoản ${username} thành công!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// PUT: Admin cập nhật thông tin user (admin only)
app.put('/api/auth/users/:id', async (req, res) => {
    const authorized = await requireAdmin(req, res);
    if (!authorized) return;
    const userId = req.params.id;
    let { full_name, role, password } = req.body;
    try {
        const target = await sql`SELECT USERNAME FROM USERS WHERE ID = ${userId}`;
        if (target.length === 0) {
            return res.status(404).json({ success: false, message: "Không tìm thấy người dùng!" });
        }
        const username = target[0].username;
        
        if (role !== undefined && role !== '' && !['admin','user','sale'].includes(role)) {
            return res.status(400).json({ success: false, message: "Role không hợp lệ!" });
        }
        
        let updateFields = [];
        let updateValues = [];
        let idx = 1;

        if (full_name !== undefined) {
            updateFields.push(`FULL_NAME = $${idx++}`);
            updateValues.push(full_name);
        }
        if (role !== undefined) {
            updateFields.push(`ROLE = $${idx++}`);
            updateValues.push(role);
        }
        if (password !== undefined && password !== '') {
            if (typeof password !== 'string' || password.length < 12) {
                return res.status(400).json({ success: false, message: 'Password must be at least 12 characters.' });
            }
            const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
            updateFields.push(`PASSWORD = $${idx++}`);
            updateValues.push(hashedPassword);
        }

        if (updateFields.length > 0) {
            const query = `UPDATE USERS SET ${updateFields.join(', ')} WHERE ID = $${idx}`;
            updateValues.push(userId);
            await sql.unsafe(query, updateValues);
            userProfileCache.delete(username);
        }

        logActivity(req.user.username, "UPDATE", "USERS", userId, `Cập nhật thông tin user: ${username}`);
        res.json({ success: true, message: `Cập nhật user ${username} thành công!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/auth/users/:id', async (req, res) => {
    const authorized = await requireAdmin(req, res);
    if (!authorized) return;
    const userId = req.params.id;
    try {
        // Không cho xóa chính admin
        const target = await sql`SELECT USERNAME FROM USERS WHERE ID = ${userId}`;
        if (target.length === 0) {
            return res.status(404).json({ success: false, message: "Không tìm thấy người dùng!" });
        }
        if (target[0].username === 'admin') {
            return res.status(403).json({ success: false, message: "Không thể xóa tài khoản admin mặc định!" });
        }
        await sql`DELETE FROM USERS WHERE ID = ${userId}`;
        userProfileCache.delete(target[0].username);
        logActivity(req.user.username, "DELETE", "USERS", userId, `Đã xóa người dùng: ${target[0].username}`);
        res.json({ success: true, message: `Đã xóa người dùng ${target[0].username} thành công!` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/projects/:id', async (req, res) => {
    const projectId = req.params.id;
    try {
        const rows = await sql`
            SELECT p.*, e.NAME as EQUIPMENT_NAME 
            FROM PROJECTS p
            LEFT JOIN EQUIPMENT_TEMPLATES e ON p.ID = e.EQUIPMENT_ID
            WHERE p.ID = ${projectId}
        `;
        if (rows.length === 0) return res.status(404).json({ success: false, message: "Không tìm thấy dự án!" });
        const row = rows[0];
        const mappedRow = {
            ID: row.id,
            TITLE: row.title,
            TECH: row.tech,
            STATUS: row.status,
            CREATED_AT: row.created_at,
            EQUIPMENT_NAME: row.equipment_name
        };
        res.json({ success: true, data: mappedRow });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/projects/:id/machines', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const projectId = req.params.id;
    const certNo = projectId.startsWith('PRJ-') ? projectId.slice(4) : projectId;
    try {
        await ensureProjectMachinesSchema();
        const rows = await sql`
            SELECT machine_name, equipment_id, tech
            FROM (
                SELECT EQUIPMENT_NAME AS machine_name, EQUIPMENT_ID AS equipment_id, TECH AS tech, SORT_ORDER AS sort_order
                FROM PROJECT_MACHINES WHERE PROJECT_ID = ${projectId}
                UNION
                SELECT CASE
                    WHEN POSITION('_' IN CERT_NO) > 0
                        THEN SUBSTRING(CERT_NO FROM POSITION('_' IN CERT_NO) + 1)
                    ELSE INSTRUMENT_NAME
                END AS machine_name, NULL::TEXT AS equipment_id, NULL::TEXT AS tech, 999999 AS sort_order
                FROM CERTIFICATES
                WHERE CERT_NO = ${certNo}
                   OR LEFT(CERT_NO, LENGTH(${certNo}) + 1) = ${certNo + '_'}
                UNION ALL
                SELECT EQUIPMENT_NAME AS machine_name, NULL::TEXT AS equipment_id, NULL::TEXT AS tech, 999999 AS sort_order
                FROM CALIBRATION_POINTS
                WHERE CERT_NO = ${certNo}
                   OR LEFT(CERT_NO, LENGTH(${certNo}) + 1) = ${certNo + '_'}
            ) AS project_machines
            WHERE machine_name IS NOT NULL AND BTRIM(machine_name) <> ''
            ORDER BY sort_order, machine_name
        `;
        const machinesByName = new Map();
        for (const row of rows) {
            if (!machinesByName.has(row.machine_name)) {
                machinesByName.set(row.machine_name, {
                    name: row.machine_name, equipmentId: row.equipment_id || '', tech: row.tech || ''
                });
            }
        }
        const machineNames = [...machinesByName.values()];
        if (machineNames.some(m => / \[SQ-\d+\]$/.test(m.name))) {
            await quotation.ensureSchema(sql);
            const [approved] = await sql`SELECT payload FROM quotations WHERE project_id=${projectId} AND state='confirmed'`;
            if (approved) {
                const q = approved.payload;
                for (const {name, points, spec} of quotation.expand(q)) {
                    const machine = machinesByName.get(name);
                    if (machine) machine.scope = {points, spec, customer:q.customer, address:q.address,
                        place:q.place, location:q.location, contact:q.localContact};
                }
            }
        }
        res.json({ success: true, machines: machineNames });
    } catch (err) {
        console.error(`Failed to load machines for project ${projectId}:`, err.message);
        res.status(500).json({ success: false, machines: [], error: err.message });
    }
});

app.post('/api/projects/:id/machines', async (req, res) => {
    const projectId = req.params.id;
    const machines = req.body?.machines;
    if (!Array.isArray(machines)) return res.status(400).json({ success: false, error: 'Danh sách thiết bị không hợp lệ.' });
    try {
        await ensureProjectMachinesSchema();
        await sql.begin(async tx => {
            await tx`SELECT pg_advisory_xact_lock(hashtext(${projectId}))`;
            // A stale project tab must not erase newly handed over equipment.
            // Individual removals go through DELETE /api/calibration/:certNo.
            await tx`DELETE FROM PROJECT_MACHINES WHERE PROJECT_ID = ${projectId}
                AND EQUIPMENT_NAME !~ ${' \\[SQ-[0-9]+\\]$'}`;
            for (let i = 0; i < machines.length; i++) {
                const item = typeof machines[i] === 'string' ? { name: machines[i] } : machines[i];
                const name = String(item?.name || '').trim();
                if (!name) continue;
                if (/ \[SQ-\d+\]$/.test(name)) {
                    await tx`UPDATE project_machines SET tech=${String(item.tech || '')}, sort_order=${i}
                        WHERE project_id=${projectId} AND equipment_name=${name}`;
                    continue;
                }
                await tx`INSERT INTO PROJECT_MACHINES (PROJECT_ID, EQUIPMENT_NAME, EQUIPMENT_ID, TECH, SORT_ORDER)
                    VALUES (${projectId}, ${name}, ${String(item.equipmentId || '')}, ${String(item.tech || '')}, ${i})
                    ON CONFLICT (PROJECT_ID, EQUIPMENT_NAME) DO UPDATE SET EQUIPMENT_ID=EXCLUDED.EQUIPMENT_ID, TECH=EXCLUDED.TECH, SORT_ORDER=EXCLUDED.SORT_ORDER`;
            }
        });
        delete serverCache.machines[projectId];
        res.json({ success: true, count: machines.length });
    } catch (err) {
        console.error(`Failed to save machines for project ${projectId}:`, err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

async function prewarmServerCache() {
    console.log('⚡ [Cache Prewarm] Bắt đầu làm nóng toàn bộ bộ nhớ đệm máy chủ...');
    const t0 = Date.now();
    try {
        const [templatesResult, allPointsResult, rowsDb15, statsResult, certCountResult] = await Promise.all([
            sql`SELECT * FROM EQUIPMENT_TEMPLATES ORDER BY equipment_id ASC`,
            sql`SELECT * FROM TEMPLATE_POINTS ORDER BY ID ASC`,
            sql`SELECT * FROM PROJECTS ORDER BY CREATED_AT DESC LIMIT 15 OFFSET 0`,
            sql`
                SELECT 
                    COUNT(*) as total,
                    COUNT(*) FILTER (WHERE status = 'In Progress') as progress,
                    COUNT(*) FILTER (WHERE status = 'Finished') as finished
                FROM PROJECTS
            `,
            sql`SELECT COUNT(*) as cert_count FROM CERTIFICATES`
        ]);

        // 1. Group points for templates
        const pointsByTemplate = {};
        for (const p of allPointsResult) {
            const tName = p.template_name;
            if (!pointsByTemplate[tName]) pointsByTemplate[tName] = [];
            pointsByTemplate[tName].push({
                ID: p.id,
                TEMPLATE_NAME: p.template_name,
                PARAMETER_NAME: p.parameter_name,
                CAL_POINT: p.cal_point,
                AS_FOUND_VALUE: p.as_found_value,
                REFERENCE_VALUE: p.reference_value,
                UNCERTAINTY: p.uncertainty,
                TOLERANCE: p.tolerance,
                CONFORMITY: p.conformity,
                STANDARD_EQUIPMENT: p.standard_equipment
            });
        }

        const templates = templatesResult.map(t => ({
            NAME: t.name,
            NAME_VI: t.equipment_id === 'EQ-000009' ? snaggingBoxNames.vi : t.name_vi,
            NAME_EN: t.equipment_id === 'EQ-000009' ? snaggingBoxNames.en : t.name_en || t.NAME_EN || t.name,
            MANUFACTURER: t.manufacturer,
            NEXT_DUE: t.next_due,
            EQUIPMENT_ID: t.equipment_id,
            PROCEDURE: t.procedure,
            REF_STANDARD: t.ref_standard,
            MODEL: t.model,
            SERIAL_NUMBER: t.serial_number,
            MODEL_SERIAL: t.model_serial,
            MANUFACTURER_ID: t.manufacturer_id,
            SPEC_RANGE: t.spec_range,
            SPEC_RESOLUTION: t.spec_resolution,
            STANDARDS_USED: t.standards_used,
            REPORT_PROFILE: resolveEquipmentReportProfile(t.report_profile, t.name, t.equipment_id),
            formPoints: pointsByTemplate[t.name] || []
        }));

        serverCache.equipmentTemplates['all'] = templates;

        // 2. Map clock standards
        const clockData = standardEquipmentCatalog;
        serverCache.clock = clockData;

        // 3. Projects page 1
        const rows15 = rowsDb15.map(r => ({
            ID: r.id,
            TITLE: r.title,
            TECH: r.tech,
            STATUS: r.status,
            CREATED_AT: r.created_at
        }));

        const totalProjects = parseInt(statsResult[0].total) || 0;
        const progressCount = parseInt(statsResult[0].progress) || 0;
        const finishedCount = parseInt(statsResult[0].finished) || 0;
        serverCache.statsSummary = { certCount: parseInt(certCountResult[0].cert_count) || 0 };

        serverCache.projects['1_15'] = {
            data: rows15,
            total: totalProjects,
            progress: progressCount,
            finished: finishedCount,
            certCount: parseInt(certCountResult[0].cert_count) || 0,
            page: 1,
            limit: 15
        };
        serverCache.projects['1_10'] = {
            data: rows15.slice(0, 10),
            total: totalProjects,
            progress: progressCount,
            finished: finishedCount,
            certCount: parseInt(certCountResult[0].cert_count) || 0,
            page: 1,
            limit: 10
        };

        // 4. Init endpoint
        serverCache.init = {
            projects: {
                total: totalProjects,
                progress: progressCount,
                finished: finishedCount
            },
            certCount: parseInt(certCountResult[0].cert_count) || 0,
            templates: templates,
            standards: clockData
        };

        console.log(`⚡ [Cache Prewarm] Hoàn tất nạp sẵn toàn bộ RAM trong ${Date.now() - t0} ms! Lần đầu tải trang sẽ phản hồi dưới 2ms.`);
    } catch (err) {
        console.warn('⚠️ Lỗi trong quá trình prewarm cache:', err.message);
    }
}

// Khởi tạo DB ngay khi server start (thay vì đợi request đầu tiên)
async function startServer() {
    try {
        await ensureDbInitialized();
        console.log('✅ Database initialized at startup.');
        if (!process.env.PUBLIC_URL) {
            const baseForWarn = getBaseUrl();
            console.warn('⚠️ PUBLIC_URL chưa được cấu hình. QR code sẽ dùng địa chỉ LAN (' + baseForWarn + '), không hoạt động từ WAN. Vui lòng set biến môi trường PUBLIC_URL (ví dụ: https://labmaster.vn) để QR hoạt động toàn cầu.');
        }
        
        // Cảnh báo nếu chưa cấu hình Supabase Storage
        if (!isConfigured()) {
            console.warn('⚠️ SUPABASE_URL và SUPABASE_SERVICE_KEY chưa được cấu hình. File export sẽ chỉ được lưu local và phục vụ qua /api/static/, không hoạt động ổn định trên Vercel serverless!');
        } else {
            const supabaseUrl = process.env.SUPABASE_URL;
            console.log('✅ Supabase Storage đã sẵn sàng. File export sẽ được upload lên bucket "' + BUCKET_NAME + '" tại ' + supabaseUrl + '.');
        }

        // Tải trước và làm nóng toàn bộ Cache vào RAM để phản hồi tức thì 0ms cho mọi request đầu tiên
        prewarmServerCache().catch(err => console.warn('Cache prewarm failed:', err.message));
    } catch (err) {
        console.error('❌ Database init at startup failed:', summarizeStartupError(err));
        // Không throw - để middleware fallback xử lý
    }
    
    app.listen(port, () => {
        console.log(`[LabMaster Enterprise OS] Backend API Cloud đang chạy mượt mà tại cổng: http://localhost:${port}`);
    });
}

// Export app for Vercel serverless, or listen directly for local dev
if (require.main === module) {
    startServer();
}

module.exports = app;
