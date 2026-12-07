'use strict';

const fs = require('fs');
const path = require('path');
const measurementReport = require('./public/measurement_report');
const { importResultsTable } = require('./tearing_results');

const rowPattern = /<w:tr(?=[\s>])[\s\S]*?<\/w:tr>/g;
const cellPattern = /<w:tc(?=[\s>])[\s\S]*?<\/w:tc>/g;
const textPattern = /<w:t(?=[\s>])[^>]*>[\s\S]*?<\/w:t>/g;
const escapeXml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function fillRow(template, values) {
    let column = 0;
    return template.replace(cellPattern, cell => {
        const value = escapeXml(values[column++]);
        let first = true;
        const text = '<w:t xml:space="preserve">' + value + '</w:t>';
        const filled = cell.replace(textPattern, () => {
            if (!first) return '';
            first = false;
            return text;
        });
        if (!first) return filled;
        return filled.replace('</w:p>', '<w:r>' + text + '</w:r></w:p>');
    });
}

function populateGrid(template, rows) {
    const firstRow = template.indexOf('<w:tr>');
    return importResultsTable(template.slice(0, firstRow) + rows.join('') + '</w:tbl>');
}

function createMullenResults(config, points) {
    const source = fs.readFileSync(path.join(__dirname, 'templates', 'mullen-results.xml'), 'utf8');
    const [pressureTemplate, foilTemplate] = source.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g);
    const [header, gauge200, ...pressureBody] = pressureTemplate.match(rowPattern);
    const gauge60 = pressureBody[9];
    const pressureRows = [pressureBody.slice(0, 9), pressureBody.slice(10)];
    const [foilHeader, ...foilRows] = foilTemplate.match(rowPattern);
    const tables = measurementReport.tables(config, points);
    const pressure = tables.filter((_, index) => measurementReport.isMullenPressure(config.tables[index].parameters[0]));
    const foil = tables.find((_, index) => config.tables[index].mullenFoil);
    const units = new Set(pressure.map(group => group.headers[0][2].toLowerCase()));
    const sharedUnit = pressure[0]?.headers[0][2];
    const results = [];
    if (pressure.length) {
        const headerUnit = units.size !== 1 ? '' : /^psi$/i.test(sharedUnit) ? 'Psi' : sharedUnit;
        const rows = [header.replace(/>Psi<\/w:t>/g, '>' + escapeXml(headerUnit) + '</w:t>')];
        for (const group of pressure) {
            const gauge = group.heading.match(/Pressure Gauge\s+(.+?)(?=\s*\(|$)/i)?.[1].trim() || '';
            const is60 = /^60\s+psi$/i.test(gauge);
            const caption = is60 ? gauge60 : /^200\s+psi$/i.test(gauge) || !gauge ? gauge200
                : gauge200.replace(/200 Psi/g, () => escapeXml(gauge));
            const serial = /S\/N\s*:\s*([^)]*)/i.exec(group.heading)?.[1].trim();
            let heading = serial && /[^.…\s]/.test(serial)
                ? caption.replace(/S\/N:[.…]+/g, () => 'S/N:' + escapeXml(serial)) : caption;
            if (units.size > 1) {
                heading = heading.replace('</w:p>', '<w:r><w:t xml:space="preserve"> (' +
                    escapeXml(group.headers[0][2]) + ')</w:t></w:r></w:p>');
            }
            const formats = pressureRows[is60 ? 1 : 0];
            rows.push(heading, ...group.rows.map((row, index) => fillRow(formats[index] || formats.at(-1), row)));
        }
        results.push({ heading: '16.1 Áp suất / Pressure (M):', table: populateGrid(pressureTemplate, rows) });
    }
    if (foil) {
        const rows = [foilHeader, ...foil.rows.map((row, index) => fillRow(foilRows[index] || foilRows.at(-1), row))];
        results.push({ heading: foil.heading, table: populateGrid(foilTemplate, rows) });
    }
    const extraTables = tables.filter(table => !pressure.includes(table) && table !== foil);
    return { results, extraTables };
}

module.exports = { createMullenResults };
