'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../public/measurement_report');
const config = require('../equipment_report_profile_defaults').resolveEquipmentReportProfile(null, 'EQ-000042');
const table = config.tables[0];
const legacy = 'Phạm vi đo/Measurement range: 0–1000 mm';
const rows = report.scaleRows(table, [], 1000).map((row,i) => ({
    ...row, refValue: String(Number(row.found) + [0.12,0.28,0.29][i%3]), conf:'D'
}));

test('Ruler recalculates stale decisions and clears incomplete measurements',()=>{
    const first={...rows[0],refValue:'100,12'};
    assert.equal(report.scaleConclusion(first),'A');
    for(const key of ['unc','tol','found','refValue']) assert.equal(report.scaleConclusion({...first,[key]:''}),'');
    assert.equal(report.scaleConclusion({...first,tol:'Tra bảng dưới'}),'');
    const [result]=report.tables(config,rows);
    assert.deepEqual(result.rows.slice(0,3).map(row=>row.at(-1)),['A','C','B']);
    assert.equal(result.heights[1],720);
    assert.equal(report.normalizeSpecRange(config,legacy),'0–1000 mm');
    assert.equal(report.normalizeSpecRange(null,legacy),legacy);
});

test('Ruler input handler updates the conclusion without saving',()=>{
    const html=require('node:fs').readFileSync(require.resolve('../public/project.html'),'utf8');
    const handler=html.slice(html.indexOf('editor.oninput = event => {',html.indexOf('function renderMeasurementEditor(')));
    const read=html.slice(html.indexOf('function readMeasurementRow('),html.indexOf('function collectMeasurementResults('));
    const section={dataset:{measurementTable:'0'},querySelector:()=>null};
    const fields=Object.entries({found:'100',unc:'0,08',refValue:'',tol:'± 0,20',conf:''})
        .map(([measurementField,value])=>({dataset:{measurementField},value}));
    const row={dataset:{param:table.parameters[0]},querySelector:key=>key.includes('"conf"')?fields[4]:null,
        querySelectorAll:key=>key==='[data-measurement-field]'?fields:[]};
    const editor={};
    require('node:vm').runInNewContext(read+handler.slice(0,handler.indexOf('\n  };')+5),
        {editor,measurementReport:report,activeMeasurementProfile:config,config,tables:[table],editableTables:false,useConformityFormula:false});
    const target=Object.assign(fields[2],{closest:key=>key.includes('table')?section:row,hasAttribute:()=>false});
    for(const [value,expected] of [['100,12','A'],['100,20','C'],['100,30','B'],['','']]){
        target.value=value;
        editor.oninput({target});
        assert.equal(fields[4].value,expected);
    }
});

test('Ruler exports use measured data in PDF and Word',async()=>{
    const dbPath=require.resolve('../db');
    const previous=require.cache[dbPath];
    require.cache[dbPath]={exports:{unsafe:async()=>[]}};
    try {
        const options={certNo:'TEST-RULER',equipmentName:'Ruler',bufferOnly:true,saveToFile:false,
            downloadUrl:'https://example.invalid/test',data:{
                instrumentName:'Thước thẳng',instrumentNameEn:'Ruler',equipmentId:'EQ-000042',
                procedure:'LINEAR-02:2024',refStandard:'ĐLVN 283',specRange:legacy,specResolution:'1 mm',
                customerName:'TEST',calDate:'2026-12-21',points:rows,standards:[]
            }};
        const pdf=await require('../generate_pdf').generatePDF(options);
        const word=await require('../generate_docx').generateDocx(options);
        if(process.env.RULER_PREVIEW) {
            require('fs').writeFileSync('ruler-check.pdf',pdf);
            require('fs').writeFileSync('ruler-check.docx',word);
        }
        assert.equal(pdf.toString('ascii',0,4),'%PDF');
        const zip=await require('jszip').loadAsync(word);
        const xml=await zip.file('word/document.xml').async('string');
        assert.ok(!xml.includes('Measurement range'));
        assert.ok(xml.includes('0–1000 mm'));
        assert.match(xml,/<w:rFonts w:ascii="Arial"[^>]*\/>[^]*?<w:trHeight[^>]*w:val="720"/);
        for(const code of ['A','B','C']) assert.match(xml,new RegExp('>'+code+'</w:t>'));
    } finally {
        if(previous) require.cache[dbPath]=previous;
        else delete require.cache[dbPath];
    }
});
