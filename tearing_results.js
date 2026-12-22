'use strict';

const fs = require('fs');
const path = require('path');
const { ImportedXmlComponent } = require('docx');
const measurementReport = require('./public/measurement_report');

function createTearingTable(points) {
    const config = measurementReport.tearingProfile;
    const tables = measurementReport.readTables(config, points);
    // The template has hard-coded and vertically merged labels. Keep values with
    // their own labels when a user moves a reading out of its original slot.
    if (tables.some(table => table.customOrder)) {
        return { customTables: measurementReport.tables(config, points).map(table => ({
            ...table, heights: [850, 740], fontSize: 9
        })) };
    }
    const rows = tables.flatMap(table => table.rows.slice(0, table.tearingSlots.length));
    let rowIndex = 0;
    const tableXml = fs.readFileSync(path.join(__dirname, 'templates', 'tearing-results.xml'), 'utf8')
        .replace(/\{\{(found|unc|refValue|tol|conf)\}\}/g, (_, field) => {
            const value = String(rows[rowIndex]?.[field] ?? '')
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            if (field === 'conf') rowIndex++;
            return value;
        });
    return { table: importResultsTable(tableXml), tables };
}

function importResultsTable(tableXml) {
    // The importer drops whitespace-only runs, including the spaces around (C) and units.
    const spaceMarker = '\uE000';
    const protectedXml = tableXml.replace(/(<w:t(?:\s[^>]*)?>)( +)(<\/w:t>)/g,
        (_, open, spaces, close) => open + spaceMarker.repeat(spaces.length) + close);
    const [table] = ImportedXmlComponent.fromXmlString(protectedXml).root;
    const restoreSpaces = element => {
        if (!Array.isArray(element.root)) return;
        element.root = element.root.map(child => {
            if (typeof child === 'string') return child.replaceAll(spaceMarker, ' ');
            restoreSpaces(child);
            return child;
        });
    };
    restoreSpaces(table);
    return table;
}

const child = (node, name) => node?.root.find(item => item.rootKey === 'w:' + name);
const children = (node, name) => node.root.filter(item => item.rootKey === 'w:' + name);
const attribute = (node, name) => node?.root.find(item => item.rootKey === '_attr')?.root['w:' + name];

function readParagraph(paragraph) {
    const align = attribute(child(child(paragraph, 'pPr'), 'jc'), 'val');
    const lines = [[]];
    for (const run of children(paragraph, 'r')) {
        const props = child(run, 'rPr');
        for (const item of run.root) {
            if (item.rootKey === 'w:br') lines.push([]);
            if (item.rootKey !== 'w:t') continue;
            const text = item.root.filter(value => typeof value === 'string').join('');
            if (text) lines.at(-1).push({
                text,
                size: Number(attribute(child(props, 'sz'), 'val') || 20) / 2,
                bold: Boolean(child(props, 'b')),
                italics: Boolean(child(props, 'i')),
                superscript: attribute(child(props, 'vertAlign'), 'val') === 'superscript'
            });
        }
    }
    return lines.map(runs => ({ runs, align }));
}

function tearingGrid(table) {
    const widths = children(child(table, 'tblGrid'), 'gridCol').map(col => Number(attribute(col, 'w')) / 20);
    const rows = children(table, 'tr').map(row => ({
        height: Number(attribute(child(child(row, 'trPr'), 'trHeight'), 'val') || 425) / 20,
        cells: children(row, 'tc').map(cell => {
            const props = child(cell, 'tcPr');
            const merge = child(props, 'vMerge');
            return {
                columns: Number(attribute(child(props, 'gridSpan'), 'val') || 1),
                merge: merge && (attribute(merge, 'val') || 'continue'),
                shade: attribute(child(props, 'shd'), 'fill'),
                lines: children(cell, 'p').flatMap(readParagraph)
            };
        })
    }));
    return { widths, rows };
}

module.exports = { createTearingTable, importResultsTable, tearingGrid };
