'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const install = require('../public/hydro-rows');
const report = require('../public/measurement_report');
const profile = require('../equipment_report_profiles.json')['Hydrostatic Test Head'];

test('Hydro: move complete rows, cancel a drag, reorder by keyboard and export in DOM order', t => {
    const listeners = {};
    const listen = (key, fn) => {
        const previous = listeners[key];
        listeners[key] = event => { previous?.(event); fn(event); };
    };
    const globals = {
        window: { addEventListener: listen }, document: { addEventListener: listen },
        requestAnimationFrame: () => 1, cancelAnimationFrame() {}
    };
    for (const [key,value] of Object.entries(globals)) {
        global[key] = value;
        t.after(() => { delete global[key]; });
    }
    const editor = {
        addEventListener: listen, contains: row => rows.includes(row),
        dispatchEvent(event){assert.equal(event.type,'change'); saves++;},
        setPointerCapture() {}, hasPointerCapture: () => false
    };
    const body = {
        getBoundingClientRect: () => ({ top:100, bottom:220 }),
        querySelectorAll: () => rows,
        insertBefore(row, next) {
            rows.splice(rows.indexOf(row),1);
            rows.splice(next ? rows.indexOf(next) : rows.length,0,row);
        }
    };
    let saves = 0;
    const rows = [10,20,30].map(n => ({
        parentElement:body, classList:{add(){}, remove(){}}, style:{removeProperty(){}},
        value: {param:profile.tables[0].parameters[0],point:String(n),refValue:String(n),found:String(n+1),conf:'C'},
        get nextElementSibling(){return rows[rows.indexOf(this)+1] || null;},
        get previousElementSibling(){return rows[rows.indexOf(this)-1] || null;},
        getBoundingClientRect(){return {top:100+rows.indexOf(this)*40,height:40};},
        matches:()=>true, querySelector:()=>({focus(){}})
    }));
    install(editor);
    const order = () => rows.map(row=>row.value.refValue).join(',');
    const last = rows[2];
    const event = { target:{closest:()=>({closest:()=>last})}, preventDefault(){}, stopPropagation(){},
        button:0,isPrimary:true,pointerId:2,clientY:200 };
    listeners.pointerdown(event);
    listeners.pointermove({...event,clientY:110});
    assert.equal(order(),'30,10,20');
    listeners.keydown({...event,key:'Escape'});
    assert.equal(order(),'10,20,30');
    assert.equal(saves,0);
    listeners.pointerdown(event);
    listeners.pointermove({...event,clientY:110});
    listeners.pointerup({...event,clientY:110});
    assert.equal(order(),'30,10,20');
    listeners.keydown({...event,key:'ArrowDown'});
    assert.equal(order(),'10,30,20');
    assert.equal(saves,2);
    const saved = JSON.parse(JSON.stringify(rows.map(row=>row.value)));
    const [result] = report.tables(profile,saved);
    assert.deepEqual(result.rows.map(row=>row.slice(0,2)),[['10','11'],['30','31'],['20','21']]);
});

test('Oven keeps each sensor number paired with its own average',()=>{
    const table={setPoint:'50',avg:[51,52,53,54,55,56,57,58,59],positionOrder:[8,0,1,2,3,4,5,6,7]};
    const result=report.ovenTable({tables:[table]},[]);
    assert.deepEqual(result.rows.slice(0,2).map(row=>row.slice(2,4)),[['9','59.0'],['1','51.0']]);
    assert.deepEqual(report.ovenPositions({positionOrder:[2,2]}),[0,1,2,3,4,5,6,7,8]);
});

test('Tearing exports moved labels and values together',()=>{
    const {createTearingTable}=require('../tearing_results');
    const slots=report.tearingProfile.tables[2].tearingSlots;
    const points=slots.map((slot,i)=>({...slot,found:String(i+10)})).reverse();
    const result=createTearingTable(points);
    assert.deepEqual(result.customTables[2].rows.map(row=>row.slice(0,2)),points.map(p=>[p.point,p.found]));
});

test('Balance reorders load, reading, tolerance and uncertainty together',()=>{
    const html=require('node:fs').readFileSync(require.resolve('../public/project.html'),'utf8');
    const fn=html.slice(html.indexOf('function syncResultOrder('),html.indexOf('function newLoadcellRows('));
    const data={indication:[1,2].map(load=>({load,indicated:String(load+10),tolerance:load/10,uncertainty:load/100}))};
    const body={id:'bal-indication-body',rows:[{dataset:{load:'2'}},{dataset:{load:'1'}}]};
    require('node:vm').runInNewContext(fn+';syncResultOrder(row)',{
        row:{parentElement:body,dataset:{}},window:{_balanceData:data},syncBalanceToCalibrationTable(){}
    });
    assert.deepEqual(Array.from(data.indication,i=>i.indicated),['12','11']);
    assert.deepEqual([...data.testPoints],[2,1]);
    assert.deepEqual([...data.tolerances],[0.2,0.1]);
    assert.deepEqual([...data.uncertainties],[0.02,0.01]);
});
