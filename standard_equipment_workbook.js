'use strict';

const path = require('node:path');
const ExcelJS = require('exceljs');

const workbookPath = path.join(__dirname, 'Data Project Calibration Certificate', 'Standard Equipment database.xlsx');

function cellText(cell) {
    const raw = cell.value;
    const value = raw?.result ?? raw;
    if (value instanceof Date) {
        const date = value.toISOString().slice(0, 10);
        return date === '1900-12-31' ? '' : date;
    }
    return cell.text.trim();
}

async function readStandardEquipmentWorkbook() {
    const workbook = await new ExcelJS.Workbook().xlsx.readFile(workbookPath);
    const sheet = workbook.getWorksheet('TBC');
    const columns = new Map();
    sheet.getRow(1).eachCell(cell => columns.set(cell.text.trim(), cell.col));
    const fields = {
        STT: 'STT', KEY_FIELD: 'KEY', ID: 'CODE', NAME: 'NAME',
        MANUFACTURER: 'NSX', MODEL: 'MODEL', SERIAL_NUMBER: 'SERIAL',
        GCN: 'GCN', LINK: 'LIÊN KẾT CHUẨN', CAL_DATE: 'NGÀY HIỆU CHUẨN', VALIDITY: 'Next cal date'
    };
    for (const label of Object.values(fields)) {
        if (!columns.has(label)) throw new Error(`Missing TBC column: ${label}`);
    }
    const rows = [];
    sheet.eachRow((row, index) => {
        if (index === 1 || !cellText(row.getCell(columns.get('CODE')))) return;
        rows.push(Object.fromEntries(Object.entries(fields).map(([key, label]) =>
            [key, cellText(row.getCell(columns.get(label)))])));
    });
    return rows;
}

module.exports = { readStandardEquipmentWorkbook };

if (require.main === module) {
    const fs = require('node:fs/promises');
    const destination = path.join(__dirname, 'public', 'data', 'standard_equipment_tbc.json');
    readStandardEquipmentWorkbook()
        .then(async rows => {
            await fs.writeFile(destination, JSON.stringify(rows, null, 2) + '\n', 'utf8');
            console.log(`Exported ${rows.length} TBC equipment rows.`);
        })
        .catch(error => {
            console.error(error);
            process.exitCode = 1;
        });
}
