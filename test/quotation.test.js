'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {calculate, expand,register} = require('../quotation');
const render = require('../generate_quotation');
const sample = {
    ref:'LAB-SQ10243',date:'2026-12-19',customer:'CÔNG TY TRÁCH NHIỆM HỮU HẠN THỜI TRANG STAR',
    address:'Lô CN - B4, Khu công nghiệp Phú Nghĩa, Xã Phú Nghĩa, TP Hà Nội',
    place:'CÔNG TY TRÁCH NHIỆM HỮU HẠN THỜI TRANG STAR',location:'Hà Nội',
    contact:'',localContact:'',email:'',payment:'30 days after delivery',vat:8,
    items:[
        {kind:'machine',name:'Oven',points:'Temperature',spec:'--',qty:3,price:1600000},
        {kind:'machine',name:'Timer',points:'',spec:'--',qty:3,price:800000},
        {kind:'fee',name:'Chi phí đi lại',points:'',spec:'--',qty:1,price:3000000}
    ]
};
test('VAT and machine handoff',()=>{
    assert.deepEqual(calculate(sample),{subtotal:10200000,tax:816000,total:11016000});
    const machines=expand(sample);
    assert.equal(machines.length,6);
    assert.equal(new Set(machines.map(m=>m.name)).size,6);
    assert.equal(machines[2].points,'Temperature');
    assert.ok(machines.every(m=>!('price' in m)));
    for(const invalid of [{price:-1},{qty:1.5},{qty:0},{price:''}])
        assert.throws(()=>calculate({...sample,items:[{...sample.items[0],...invalid}]}));
});
test('quotation endpoints require login',async()=>{
    const handlers=[];
    const route=(_,h)=>handlers.push(h);
    register({get:route,post:route},null);
    assert.equal(handlers.length,3);
    for(const handler of handlers) await handler({},{status(code){assert.equal(code,401);return {json(){}};}});
});
test('confirm once, reject stale edits and preserve previous revisions',async()=>{
    const revisions=[], machines=[];
    let save;
    function sql(parts,...args) {
        if (!parts.raw) return parts;
        const query=parts.join('?').trim().toLowerCase();
        if(query.startsWith('create table')) return {execute:()=>Promise.resolve()};
        if(query.startsWith('select pg_advisory')) return [];
        if(query.startsWith('select id from projects')) return [{id:'PRJ-1'}];
        if(query.startsWith('select revision,state')) return revisions.slice(-1);
        if(query.startsWith('select name,equipment_id')) return [{name:'Oven',equipment_id:'A'},{name:'Timer',equipment_id:'B'}];
        if(query.startsWith('select max')) return [{pos:2}];
        if(query.startsWith('insert into project_machines')) return machines.push(...args[0]);
        if(query.startsWith('insert into quotations')) return revisions.push({revision:args[1],state:args[2]});
        throw Error(query);
    }
    sql.json=q=>q;
    sql.begin=fn=>fn(sql);
    register({get(){},post(path,fn){if(path.endsWith('/quotation')) save=fn;}},sql);
    async function run(revision,state,role='user'){
        let code=200;
        await save({params:{id:'PRJ-1'},user:{role,username:role},body:{revision,state,payload:sample}},
            {set(){},status(n){code=n;return this;},json(){}});
        return code;
    }
    assert.equal(await run(0,'draft'),200);
    assert.equal(await run(0,'confirmed'),400);
    assert.equal(await run(1,'sent','sale'),200);
    assert.equal(await run(2,'draft','admin'),200);
    assert.equal(await run(3,'confirmed'),200);
    assert.equal(await run(4,'confirmed'),400);
    assert.equal(machines.length,6);
    assert.equal(machines[0].sort_order,3);
    assert.equal(revisions.length,4);
});
test('render bilingual PDF and repeated headers',async()=>{
    for(const n of [1,15]) {
        const q={...sample,items:Array(n).fill(sample.items).flat()};
        const pdf=await render(q,calculate(q));
        assert.equal(pdf.toString('ascii',0,4),'%PDF');
        const pages=pdf.toString('latin1').match(/\/Type \/Page\b/g).length;
        assert.ok(n===1?pages===1:pages>1);
        if(process.env.QUOTE_PREVIEW) require('fs').writeFileSync('sq-test-'+n+'.pdf',pdf);
    }
});
