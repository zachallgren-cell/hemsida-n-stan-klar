import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDatabase,adminId,staffId,otherId} from './helpers/planning-db.mjs';
test('ADM-07 full workflow: blocks, assignment, collision, versioned acknowledgement, reminders, flags, history',async()=>{
 const c=await planningDatabase();const {db,rpc,admin,staff,other,day,job}=c;
 try{
 const id=await job();
 const all=await staff(()=>rpc('staff_save_unavailability',[day(3),true]));
 let plan=await admin(()=>rpc('staff_planning'));assert.equal(plan.blocks.length,1);assert.equal(plan.blocks[0].all_day,true);
 await assert.rejects(admin(()=>rpc('admin_assign_staff_job',[id,staffId])),/blockering/);
 await staff(()=>rpc('staff_delete_unavailability',[all]));
 const partial=await staff(()=>rpc('staff_save_unavailability',[day(3),false,'11:00','13:00']));
 await assert.rejects(admin(()=>rpc('admin_assign_staff_job',[id,staffId])),/blockering/);
 await staff(()=>rpc('staff_delete_unavailability',[partial]));
 const adjacent=await staff(()=>rpc('staff_save_unavailability',[day(3),false,'12:00','13:00']));
 await admin(()=>rpc('admin_assign_staff_job',[id,staffId]));
 plan=await staff(()=>rpc('staff_planning'));let a=plan.assignments[0];assert.equal(a.confirmed_at,null);assert.equal(a.status,'assigned');assert.equal(plan.notifications[0].kind,'assigned');
 assert.equal((await staff(()=>db.query('select * from staff_list_jobs()'))).rows.some(j=>j.id===id&&j.my_assignment_status==='assigned'),true);
 const overlapping=await job(3,'11:00',60);
 await assert.rejects(admin(()=>rpc('admin_assign_staff_job',[overlapping,staffId])),/överlappar|överlappande/);
 await assert.rejects(staff(()=>rpc('staff_claim_job',[overlapping])),/överlappar|överlappande/);
 await assert.rejects(staff(()=>rpc('staff_release_job',[id])),/Kontakta Martin/);
 await assert.rejects(other(()=>rpc('staff_confirm_assignment',[a.id,1])),/bekräftas/);
 await staff(()=>rpc('staff_confirm_assignment',[a.id,1]));
 await staff(()=>rpc('staff_confirm_assignment',[a.id,1]));
 assert.ok((await staff(()=>rpc('staff_planning'))).assignments[0].confirmed_at);
 // A later block is retained without removing an assignment, and becomes a planner conflict.
 await staff(()=>rpc('staff_save_unavailability',[day(3),false,'10:30','11:00']));
 plan=await admin(()=>rpc('staff_planning'));assert.equal(plan.assignments[0].conflict,true);assert.equal(plan.assignments[0].id,a.id);
 await admin(()=>rpc('admin_update_staff_schedule',[id,1,day(4),'10:00',120]));
 plan=await staff(()=>rpc('staff_planning'));a=plan.assignments[0];assert.equal(a.schedule_version,2);assert.equal(a.confirmed_at,null);assert.equal(a.reminder_at,null);assert.equal(a.flagged_at,null);assert.ok(plan.notifications.find(n=>n.kind==='changed'));
 await assert.rejects(staff(()=>rpc('staff_confirm_assignment',[a.id,1])),e=>e.code==='40001');
 await assert.rejects(admin(()=>rpc('admin_update_staff_schedule',[id,1,day(5),'10:00',120])),e=>e.code==='40001');
 await db.query("update staff_job_assignments set confirmation_requested_at=now()-interval '23 hours' where id=$1",[a.id]);
 await db.exec('select private.staff_refresh_reminders()');assert.equal((await db.query("select count(*)::int as n from staff_notifications where kind='reminder'")).rows[0].n,0);
 await db.query("update staff_job_assignments set confirmation_requested_at=now()-interval '25 hours' where id=$1",[a.id]);
 await db.exec('select private.staff_refresh_reminders();select private.staff_refresh_reminders()');
 plan=await staff(()=>rpc('staff_planning'));assert.ok(plan.assignments[0].reminder_at);assert.equal(plan.assignments[0].flagged_at,null);assert.equal(plan.notifications.filter(n=>n.kind==='reminder').length,1);
 await db.query("update staff_job_assignments set confirmation_requested_at=now()-interval '49 hours' where id=$1",[a.id]);
 await db.exec('select private.staff_refresh_reminders();select private.staff_refresh_reminders()');
 plan=await admin(()=>rpc('staff_planning'));assert.ok(plan.assignments[0].flagged_at);assert.equal(plan.notifications.filter(n=>n.kind==='escalated').length,1);assert.equal(plan.assignments[0].staff_user_id,staffId);
 await staff(()=>rpc('staff_confirm_assignment',[a.id,2]));
 plan=await admin(()=>rpc('staff_planning'));assert.equal(plan.notifications.filter(n=>n.kind==='escalated').length,0);
 const versions=(await db.query('select * from staff_assignment_versions where assignment_id=$1 order by schedule_version',[a.id])).rows;
 assert.equal(versions.length,2);assert.ok(versions.every(v=>v.confirmed_at&&v.confirmed_by===staffId));assert.notEqual(versions[0].scheduled_start,versions[1].scheduled_start);
 await admin(()=>rpc('admin_update_staff_schedule',[id,2,day(5),'10:00',120]));
 plan=await staff(()=>rpc('staff_planning'));assert.equal(plan.assignments[0].schedule_version,3);assert.equal(plan.assignments[0].reminder_at,null);assert.equal(plan.assignments[0].flagged_at,null);
 await staff(()=>rpc('staff_delete_unavailability',[adjacent]));
 }finally{await db.close();}
});
test('ADM-07 access boundaries, rolling horizon, server-side local time and all-day DST intervals',async()=>{
 const c=await planningDatabase();const {db,rpc,admin,staff,other,day,job}=c;
 try{
 const id=await job();const block=await staff(()=>rpc('staff_save_unavailability',[day(2),true]));
 for(const [uid,aal,role] of [[null,null,'anon'],[adminId,'aal1','authenticated']]){
 await assert.rejects(c.as(uid,aal,()=>rpc('staff_planning'),role));
 await assert.rejects(c.as(uid,aal,()=>rpc('staff_save_unavailability',[day(2),true]),role));
 }
 await assert.rejects(other(()=>rpc('staff_delete_unavailability',[block])));
 for(const d of [day(-1),day(56)])await assert.rejects(staff(()=>rpc('staff_save_unavailability',[d,true])),/åtta veckor/);
 await assert.rejects(staff(()=>rpc('staff_save_unavailability',[day(2),false,'13:00','12:00'])));
 await assert.rejects(staff(()=>rpc('admin_assign_staff_job',[id,staffId])));
 await assert.rejects(staff(()=>rpc('admin_update_staff_schedule',[id,1,day(2),'10:00',120])));
 await assert.rejects(admin(()=>rpc('admin_update_staff_schedule',[id,1,day(2),'10:00',null])));
 await admin(()=>rpc('admin_assign_staff_job',[id,staffId]));
 assert.equal((await other(()=>rpc('staff_planning'))).jobs.length,0);assert.equal((await other(()=>rpc('staff_planning'))).blocks.length,0);
 for(const table of ['staff_unavailability','staff_assignment_versions','staff_notifications'])await assert.rejects(staff(()=>db.query(`select * from ${table}`)));
 await assert.rejects(admin(()=>db.exec('update staff_job_assignments set confirmed_at=now()')));
 await assert.rejects(staff(()=>db.exec('insert into staff_unavailability(staff_user_id,starts_at,ends_at,all_day) values(null,now(),now(),true)')));
 const b=(await db.query("select (starts_at at time zone 'Europe/Stockholm')::text as s,(ends_at at time zone 'Europe/Stockholm')::text as e from staff_unavailability where id=$1",[block])).rows[0];assert.equal(b.s,day(2)+' 00:00:00');assert.equal(b.e,day(3)+' 00:00:00');
 // Calendar midnight boundaries must span 23/25 real hours at DST, never fixed 24-hour days.
 const dst=(await db.query("select extract(epoch from (('2027-03-29'::timestamp at time zone 'Europe/Stockholm')-('2027-03-28'::timestamp at time zone 'Europe/Stockholm')))/3600 as spring,extract(epoch from (('2027-11-01'::timestamp at time zone 'Europe/Stockholm')-('2027-10-31'::timestamp at time zone 'Europe/Stockholm')))/3600 as autumn")).rows[0];assert.equal(Number(dst.spring),23);assert.equal(Number(dst.autumn),25);
 // Missing acknowledgement still escalates if the shift has already started; cancelled shifts do not.
 const past=await job(-1);await admin(()=>rpc('admin_assign_staff_job',[past,otherId]));
 await db.query("update staff_job_assignments set confirmation_requested_at=now()-interval '49 hours' where job_id=$1",[past]);
 await db.exec('select private.staff_refresh_reminders();select private.staff_refresh_reminders()');
 let late=await admin(()=>rpc('staff_planning'));assert.equal(late.notifications.filter(n=>n.job_id===past&&n.kind==='escalated').length,1);
 await admin(()=>rpc('admin_set_staff_job_status',[past,'cancelled']));late=await admin(()=>rpc('staff_planning'));assert.equal(late.notifications.filter(n=>n.job_id===past).length,0);
 // Adjacent shifts permitted, changing an assigned shift into another shift rejected.
 const second=await job(3,'12:00');await admin(()=>rpc('admin_assign_staff_job',[second,staffId]));
 await assert.rejects(admin(()=>rpc('admin_update_staff_schedule',[second,1,day(3),'11:00',120])),/överlappar/);
 }finally{await db.close();}
});

test('ADM-07 migration preserves existing assignment identity and time-report linkage; booking sync invalidates only the current acknowledgement',async()=>{
 const {workOrderDatabase}=await import('./helpers/work-order-db.mjs');
 const {readFile}=await import('node:fs/promises');const c=await workOrderDatabase();
 const admin=fn=>c.as(adminId,'aal2',fn),staff=fn=>c.as(staffId,'aal1',fn);
 try{
 await c.insert();const id=await admin(()=>c.rpc('admin_upsert_staff_job_from_booking',['1',null,120,1]));
 await admin(()=>c.rpc('admin_assign_staff_job',[id,staffId]));
 const assignment=(await c.db.query('select * from staff_job_assignments where job_id=$1',[id])).rows[0];
 await c.db.query('insert into staff_time_entries(job_id,staff_user_id,started_at,ended_at) values($1,$2,now()-interval \'1 hour\',now())',[id,staffId]);
 await c.db.exec(await readFile(new URL('../supabase/migrations/20261128120026_adm07_staff_availability.sql',import.meta.url),'utf8'));
 const detail=await staff(()=>c.rpc('staff_get_job',[id]));assert.equal(detail.assignmentId,assignment.id);assert.equal(detail.scheduleVersion,1);assert.equal(detail.confirmedAt,null);assert.equal(detail.assignmentSource,'admin');
 await staff(()=>c.rpc('staff_confirm_assignment',[assignment.id,1]));
 let listed=(await staff(()=>c.db.query('select * from staff_list_jobs()'))).rows.find(j=>j.id===id);assert.ok(listed.my_confirmed_at);
 await c.db.exec("update bookings set booking_time='14:00' where id=1");
 const changed=await staff(()=>c.rpc('staff_get_job',[id]));assert.equal(changed.scheduleVersion,2);assert.equal(changed.confirmedAt,null);assert.equal(changed.assignmentId,assignment.id);
 listed=(await staff(()=>c.db.query('select * from staff_list_jobs()'))).rows.find(j=>j.id===id);assert.equal(listed.my_confirmed_at,null);
 assert.equal((await c.db.query('select job_id,staff_user_id from staff_time_entries')).rows[0].job_id,id);
 const history=(await c.db.query('select * from staff_assignment_versions where assignment_id=$1 order by schedule_version',[assignment.id])).rows;assert.equal(history.length,2);assert.ok(history[0].confirmed_at);assert.equal(history[1].confirmed_at,null);
 // No public/anonymous execution of privileged entrypoints or trigger helpers.
 const forbidden=(await c.db.query("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proname in ('staff_planning','staff_confirm_assignment','staff_save_unavailability','staff_delete_unavailability','admin_update_staff_schedule','staff_assignment_guard','staff_assignment_notice','staff_schedule_guard','staff_schedule_changed','staff_refresh_reminders') and has_function_privilege('anon',p.oid,'execute')")).rows;assert.deepEqual(forbidden,[]);
 }finally{await c.db.close();}
});
