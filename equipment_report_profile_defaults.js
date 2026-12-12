'use strict';

const profiles = require('./equipment_report_profiles.json');
const { hydraulicName, hydraulicProfile } = require('./public/measurement_report');

const defaults = new Map([
    [hydraulicName.toLowerCase(), hydraulicProfile],
    ['eq-000018', hydraulicProfile],
    ['tensile strength tester', profiles['Tensile Strength Tester']],
    ['hydrostatic test head', profiles['Hydrostatic Test Head']],
    ['aatcc washing machine', profiles['AATCC Washing Machine']],
    ['leather softness tester', profiles['Leather Softness Tester']],
    ['shrinkage template and scale', profiles['Shrinkage Template and Scale']]
]);

function equipmentReportProfileDefault(...names) {
    for (const name of names) {
        const profile = defaults.get(String(name || '').trim().toLowerCase());
        if (profile) return profile;
    }
    return null;
}

module.exports = { equipmentReportProfileDefault };
