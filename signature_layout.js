'use strict';

// Column widths in twips, taken from the equipment Word templates.
const widthGroups = [
    [[5408, 5063], [
        'Martindale - 3', 'Martindale - 6', 'Martindale - 9',
        'Random Tumble Pilling Tester - 2', 'Random Tumble Pilling Tester - 4'
    ]],
    [[5250, 5208], ['Tearing Tester']],
    [[5229, 5233], [
        'Pneumatic Bursting Strength Tester', 'Hydraulic Bursting Strength Tester',
        'Mullen C Bursting Strength Tester', 'Hydrostatic Test Head', 'Wascator',
        'AATCC Washing Machine', 'Color Fastness to wash tester', 'Miele Washing Machine PWM 906',
        'ISO 6330 Tumble Dryer', 'AATCC Tumble Dryer', 'Oven', 'Temp_hump chamber',
        'Balance', 'Scorch and Submilation Tester', 'Heat press', 'Fusion machine'
    ]],
    [[5410, 5058], [
        'Perspirometer with weight', 'Perspirometer - without weight', 'Weight for Perspirometer',
        'Loading weight', 'pH meter'
    ]],
    [[5236, 5222], ['Leather Softness Tester', 'Shrinkage Template and scale']]
];
const widthsByName = new Map(widthGroups.flatMap(([widths, names]) =>
    names.map(name => [name.toLowerCase(), widths])
));

function signatureWidths(...names) {
    for (const name of names) {
        const key = String(name || '').trim().toLowerCase();
        if (widthsByName.has(key)) return widthsByName.get(key);
    }
    return [5228, 5229];
}

module.exports = { signatureWidths, signatureClearance: 2161, signatureTopGap: 12 };
