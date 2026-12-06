const sql=require('./db');
(async()=>{
 const template=await sql`SELECT name,report_profile IS NOT NULL AS has_profile FROM equipment_templates WHERE equipment_id='EQ-000015'`;
 const points=await sql`SELECT parameter_name,cal_point,as_found_value,conformity FROM template_points WHERE template_name IN (SELECT name FROM equipment_templates WHERE equipment_id='EQ-000015') ORDER BY id LIMIT 12`;
 const saved=await sql`SELECT DISTINCT p.cal_point,p.as_found_value,p.reference_value,p.uncertainty,p.tolerance,p.conformity FROM calibration_points p JOIN certificates c ON c.cert_no=p.cert_no WHERE c.equipment_id='EQ-000015' AND (p.parameter_name ILIKE '%opposite parallel faces%' OR p.parameter_name ILIKE '%depth of snagging box%') ORDER BY p.cal_point`;
 console.log(JSON.stringify({template,saved}));
})().catch(e=>{console.error(e.code||e.message);process.exitCode=1}).finally(()=>sql.end({timeout:1}));
