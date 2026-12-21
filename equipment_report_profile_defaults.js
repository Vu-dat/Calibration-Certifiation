'use strict';

const profiles = require('./equipment_report_profiles.json');
const { hydraulicName, hydraulicProfile, profile } = require('./public/measurement_report');

const defaults = new Map([
    [hydraulicName.toLowerCase(), hydraulicProfile],
    ['eq-000018', hydraulicProfile],
    ['tensile strength tester', profiles['Tensile Strength Tester']],
    ['hydrostatic test head', profiles['Hydrostatic Test Head']],
    ['hydrostatic head tester', profiles['Hydrostatic Test Head']],
    ['eq-000020', profiles['Hydrostatic Test Head']],
    ['lightbox', profiles.Lightbox],
    ['eq-000041', profiles.Lightbox],
    ['ruler', profiles.Ruler],
    ['thước thẳng', profiles.Ruler],
    ['eq-000042', profiles.Ruler],
    ['calipers', profiles.Calipers],
    ['digital calipers', profiles.Calipers],
    ['thước kẹp điện tử', profiles.Calipers],
    ['eq-000043', profiles.Calipers],
    ['tủ đèn so màu', profiles.Lightbox],
    ['fabric inspection machine', profiles['Fabric Inspection Machine']],
    ['eq-000038', profiles['Fabric Inspection Machine']],
    ['máy kiểm vải', profiles['Fabric Inspection Machine']],
    ['loading weight', profiles['Loading weight']],
    ['eq-000032', profiles['Loading weight']],
    ['aatcc washing machine', profiles['AATCC Washing Machine']],
    ['eq-000022', profiles['AATCC Washing Machine']],
    ['leather softness tester', profiles['Leather Softness Tester']],
    ['length counter', profiles['Length Counter']],
    ['eq-000039', profiles['Length Counter']],
    ['fabric relaxing machine', profiles['Length Counter']],
    ['eq-000040', profiles['Length Counter']],
    ['máy xả vải', profiles['Length Counter']],
    ['eq-000046', profiles['Shrinkage Template and Scale']],
    ['shrinkage template and scale', profiles['Shrinkage Template and Scale']]
]);

function equipmentReportProfileDefault(...names) {
    for (const name of names) {
        const profile = defaults.get(String(name || '').trim().toLowerCase());
        if (profile) return profile;
    }
    return null;
}

function resolveEquipmentReportProfile(configured, ...names) {
    const fallback = equipmentReportProfileDefault(...names);
    const stored = profile(configured);
    if (fallback?.lightbox) {
        const entries = { ...fallback.catalog.entries, ...stored?.catalog?.entries };
        delete entries['Nguồn sáng'];
        return { ...fallback, catalog: { ...fallback.catalog, entries } };
    }
    if (fallback?.fabricInspection) {
        return { ...fallback, tables: fallback.tables.map(table => table.fabricLighting
            ? { ...table, lightingCatalog: profiles.Lightbox.catalog } : table) };
    }
    if (fallback?.shrinkage || fallback?.lengthCounter || fallback?.calipers) return fallback;
    if (fallback?.tables[0]?.cellPadding && stored?.tables[0]) {
        const { headerFill, heights, cellPadding } = fallback.tables[0];
        return { ...stored, tables: [{ ...stored.tables[0], headerFill, heights, cellPadding }, ...stored.tables.slice(1)] };
    }
    return fallback?.hydrostatic || fallback?.aatccWasher ? fallback : stored || fallback;
}

module.exports = { equipmentReportProfileDefault, resolveEquipmentReportProfile };
