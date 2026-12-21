'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const report=require('../public/measurement_report');
const {resolveEquipmentReportProfile}=require('../equipment_report_profile_defaults');
const config=resolveEquipmentReportProfile(null,'EQ-000043');
const points=config.tables.flatMap((t,i)=>(i===2?[10]:[1,2,5,10,20,50,100,150,200]).map(n=>({
    param:t.parameters[0],point:String(n),refValue:String(n),found:(n+[0.01,0.06,0.03][i]).toFixed(2).replace('.',','),
    tol:'± 0,03',unc:'0,02',conf:'D',refEq:t.standard
})));
const standards=['Gauge block grade 0','Venier micrometer','Pin gauge set'].map((name,i)=>({
    name,id:config.tables[i].standard,certNo:'KT3-01293BDD5/7',trace:'QUATEST III',due:'2026-12-31'
}));
const custom=['Đo sâu','Đo bậc'].flatMap((name,index)=>{
    const id=report.shrinkageCustomTable+index;
    return [{param:report.shrinkageTableName,point:id,refValue:name},
        {...points[0],param:id,point:''},{...points[1],param:id,point:''}];
});
test('Calipers editor requires a title and handles adding, deleting and restoring tables',()=>{
    const html=require('node:fs').readFileSync(require.resolve('../public/project.html'),'utf8');
    const input={value:'  ',focus(){this.focused=true;}};
    const editor={querySelector:()=>input};
    const context={measurementReport:report,config,points,crypto:require('node:crypto'),
        document:{getElementById:id=>id==='measurement-results-editor'?editor:{}},
        escHtml:String,printLabelHtml:String,tensileActionCell:()=>'',showToast(){},confirm:()=>true,
        updateRowCount(){},storeCalibrationDraft(){},activeMeasurementProfile:null};
    context.collectMeasurementResults=()=>[...points,...context.activeMeasurementProfile.layoutPoints];
    require('node:vm').runInNewContext(html.slice(html.indexOf('function renderMeasurementEditor('),
        html.indexOf('function newLoadcellRows('))+'\nrenderMeasurementEditor(config,points);',context);
    const click=(action,index=0)=>editor.onclick({target:{closest:()=>({
        dataset:{shrinkageAction:action,tableId:config.tables[0].parameters[0]},
        closest:()=>({dataset:{measurementTable:index}})
    })}});
    click('add');
    assert.ok(input.focused);
    assert.equal(context.activeMeasurementProfile.tables.length,3);
    input.value='16.9 Đo sâu';
    click('add');
    assert.match(editor.innerHTML,/16\.4 Đo sâu/);
    input.value='Đo bậc';
    click('add');
    assert.match(editor.innerHTML,/16\.5 Đo bậc/);
    click('remove',3);
    assert.match(editor.innerHTML,/16\.4 Đo bậc/);
    click('remove',0);
    assert.match(editor.innerHTML,/16\.3 Đo bậc/);
    click('restore');
    assert.match(editor.innerHTML,/16\.4 Đo bậc/);
});

test('Calipers keeps custom rows, restores hidden tables and renumbers headings',()=>{
    const all=[...points,...custom];
    const hidden={param:report.shrinkageHiddenTable,point:config.tables[1].parameters[0]};
    const reduced=report.filterBySpecRange(config,[...all,hidden],'0–150 mm');
    const tables=report.tables(config,reduced);
    assert.equal(tables.length,4);
    assert.equal(tables[2].heading,'16.3 Đo sâu');
    assert.deepEqual(tables[2].rows.map(r=>r.at(-1)),['A','A']);
    assert.equal(tables[3].heading,'16.4 Đo bậc');
    const restored=report.tables(config,reduced.filter(r=>r!==hidden));
    assert.equal(restored[1].rows.length,8);
    assert.equal(restored[4].heading,'16.5 Đo bậc');
});
for(const max of [150,200]) test('Calipers '+max+' mm — range, conclusions and exports',async()=>{
    const specRange='Phạm vi đo/Measurement range: 0–'+max+' mm';
    assert.equal(report.normalizeSpecRange(config,specRange),'0–'+max+' mm');
    const tables=report.tables(config,report.filterBySpecRange(config,points,specRange));
    assert.deepEqual(tables.map(t=>t.rows.length),max===150?[8,8,1]:[9,9,1]);
    assert.deepEqual(tables.map(t=>t.rows[0][5]),['A','B','C']);
    assert.deepEqual(tables[0].weights,tables[2].weights);
    assert.equal(report.tables(config,[{...points[0],found:''}])[0].rows[0][5],'');
    assert.equal(report.tables(config,[{...points[0],refValue:''}])[0].rows[0][5],'');
    const dbPath=require.resolve('../db');
    const previous=require.cache[dbPath];
    require.cache[dbPath]={exports:{unsafe:async()=>[]}};
    try {
        const opts={certNo:'TEST-CALIPERS-'+max,equipmentName:'Calipers',bufferOnly:true,saveToFile:false,
            downloadUrl:'https://example.invalid/test',data:{instrumentName:'Thước kẹp điện tử',instrumentNameEn:'Digital Calipers',
            equipmentId:'EQ-000043',procedure:'LINEAR-01:2024',refStandard:'ĐLVN 119',specRange,specResolution:'0,01 mm',
            customerName:'TEST',calDate:'2026-12-21',points,standards}};
        const pdf=await require('../generate_pdf').generatePDF(opts);
        const word=await require('../generate_docx').generateDocx(opts);
        if(process.env.CALIPERS_PREVIEW) {
            require('fs').writeFileSync('calipers-'+max+'.pdf',pdf);
            require('fs').writeFileSync('calipers-'+max+'.docx',word);
        }
        assert.equal(pdf.toString('ascii',0,4),'%PDF');
        const zip=await require('jszip').loadAsync(word);
        const xml=await zip.file('word/document.xml').async('string');
        assert.ok(!xml.includes('Measurement range'));
        assert.ok(xml.includes('0–'+max+' mm'));
        for(const code of ['A','B','C']) assert.ok(xml.includes('>'+code+'</w:t>'));
        for(const n of [1,2,3]) assert.ok(xml.includes('16.'+n));
        const grids=[...xml.matchAll(/<w:tblGrid>(.*?)<\/w:tblGrid>/g)].map(m=>m[1]).filter(g=>g.split('<w:gridCol ').length===7);
        assert.equal(grids.length,3);
        assert.equal(new Set(grids).size,1);
        assert.equal((xml.match(/w:before="360"/g)||[]).length,2);
        if(max===200){
            opts.data.points=[...points,...custom];
            const extended=await require('../generate_docx').generateDocx(opts);
            const extendedPdf=await require('../generate_pdf').generatePDF(opts);
            const customXml=await (await require('jszip').loadAsync(extended)).file('word/document.xml').async('string');
            assert.ok(customXml.includes('16.4 Đo sâu') && customXml.includes('16.5 Đo bậc'));
            assert.equal((customXml.match(/w:before="360"/g)||[]).length,4);
            if(process.env.CALIPERS_PREVIEW){
                require('fs').writeFileSync('calipers-extra.docx',extended);
                require('fs').writeFileSync('calipers-extra.pdf',extendedPdf);
            }
        }
    } finally {
        if(previous) require.cache[dbPath]=previous;
        else delete require.cache[dbPath];
    }
});
