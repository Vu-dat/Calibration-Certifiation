'use strict';
const render = require('./generate_quotation');

function check(ok, message) {
    if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function calculate(q) {
    check(q && Array.isArray(q.items) && q.items.length && q.items.length <= 150, 'Cần từ 1 đến 150 dòng.');
    const valid = (s, max = 300) => typeof s === 'string' && s.length <= max;
    check(['customer','address','contact','email','place','location','localContact','payment'].every(k => valid(q[k]))
        && q.customer.trim(), 'Kiểm tra tên khách hàng và các trường thông tin (tối đa 300 ký tự).');
    check(valid(q.ref,40) && /^[A-Za-z0-9_-]+$/.test(q.ref) && /^\d{4}-\d\d-\d\d$/.test(q.date)
        && Number.isFinite(Date.parse(q.date)), 'Kiểm tra số và ngày báo giá.');
    check(Number.isInteger(q.vat) && q.vat >= 0 && q.vat <= 100, 'VAT phải từ 0 đến 100%.');
    let subtotal = 0, count = 0;
    for (const i of q.items) {
        check(i && ['machine','fee'].includes(i.kind) && valid(i.name,120) && i.name.trim()
            && valid(i.spec,500) && valid(i.points,500), 'Kiểm tra tên, thông số và điểm đo.');
        check(Number.isInteger(i.qty) && i.qty > 0 && i.qty <= 500 &&
            Number.isSafeInteger(i.price) && i.price >= 0 && i.price <= 999999999999, 'Kiểm tra số lượng và đơn giá VND.');
        subtotal += i.qty * i.price;
        if (i.kind === 'machine') count += i.qty;
    }
    check(count <= 500 && subtotal < 1e14, 'Vượt giới hạn 500 máy hoặc tổng tiền quá lớn.');
    const tax = Math.round(subtotal * q.vat / 100);
    return { subtotal, tax, total: subtotal + tax };
}

function expand(q) {
    const machines = [];
    for (const item of q.items.filter(i => i.kind === 'machine')) {
        for (let n = 0; n < item.qty; n++) {
            machines.push({ name: item.name + ' [SQ-' + String(machines.length + 1).padStart(3,'0') + ']',
                spec: item.spec, points: item.points });
        }
    }
    return machines;
}

let schema;
async function ensureSchema(sql) {
    schema ||= sql`CREATE TABLE IF NOT EXISTS quotations (
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL, state TEXT NOT NULL, payload JSONB NOT NULL,
        author TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY(project_id,revision)
    )`.execute();
    try { await schema; } catch (e) { schema = null; throw e; }
}

function register(app, sql) {
    const path = '/api/projects/:id/quotation';
    const route = handler => async (req,res) => {
        if (!req.user?.username) return res.status(401).json({error:'Vui lòng đăng nhập để sử dụng báo giá.'});
        res.set('Cache-Control','no-store');
        try { await ensureSchema(sql); await handler(req,res); }
        catch (err) {
            if (!err.status) console.error('Quotation',err);
            res.status(err.status || 500).json({error:err.status ? err.message : 'Không xử lý được báo giá.'});
        }
    };
    app.get(path, route(async (req,res) => {
        const rows = await sql`SELECT revision, state, payload FROM quotations
            WHERE project_id = ${req.params.id} ORDER BY revision DESC`;
        res.json(rows);
    }));
    app.post(path + '/pdf', route(async (req,res) => {
        const q = req.body;
        const pdf = await render(q, calculate(q));
        res.type('application/pdf').attachment(q.ref+'.pdf').send(pdf);
    }));
    app.post(path, route(async (req,res) => {
        const {payload:q, revision, state} = req.body;
        calculate(q);
        check(['draft','sent','confirmed'].includes(state), 'Trạng thái không hợp lệ.');
        const id = req.params.id;
        await sql.begin(async tx => {
            await tx`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
            const [project] = await tx`SELECT id FROM projects WHERE id=${id} FOR UPDATE`;
            check(project, 'Không tìm thấy dự án.');
            const [last] = await tx`SELECT revision,state FROM quotations WHERE project_id=${id} ORDER BY revision DESC LIMIT 1`;
            check((last?.revision || 0) === revision && last?.state !== 'confirmed', 'Báo giá đã thay đổi hoặc đã chốt. Hãy mở lại.');
            if (state === 'confirmed') {
                const machines = expand(q);
                check(machines.length, 'Cần ít nhất một thiết bị để bàn giao.');
                const templates = await tx`SELECT name,equipment_id FROM equipment_templates`;
                const ids = new Map(templates.map(t=>[t.name,t.equipment_id]));
                const [existing] = await tx`SELECT max(sort_order) AS pos FROM project_machines WHERE project_id=${id}`;
                const rows = machines.map((m,index) => {
                    const key = m.name.replace(/ \[SQ-\d+\]$/, '');
                    check(ids.has(key), 'Hãy chọn thiết bị trong danh mục: ' + key);
                    return {project_id:id,equipment_name:m.name,equipment_id:ids.get(key),sort_order:(existing.pos || 0)+index+1};
                });
                await tx`INSERT INTO project_machines ${tx(rows,'project_id','equipment_name','equipment_id','sort_order')}`;
            }
            await tx`INSERT INTO quotations(project_id,revision,state,payload,author)
                VALUES(${id},${revision+1},${state},${tx.json(q)},${req.user.username})`;
        });
        res.json({revision:revision+1});
    }));
}
module.exports = {register,calculate,expand,ensureSchema};
