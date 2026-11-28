import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDatabase, staffId} from './helpers/planning-db.mjs';

test('Passförslag räknar om tiden på plats och använder verifierad restid utan att gissa', async () => {
  const {db, admin, staff, rpc, insert, day} = await planningDatabase();
  try {
    await insert(1);
    await insert(2);
    await db.query("update bookings set booking_date=$1 where id in (1,2)", [day(3)]);
    await db.exec("update bookings set booking_time='08:00',address='Startvägen 1' where id=2");
    await admin(() => rpc('work_order_set_time_rule', ['En våning', 'Invändig + utvändig', 10, 20, 20]));
    const proposal = people => admin(() => rpc('admin_staff_shift_proposal', ['1', people]));
    assert.equal((await proposal(1)).onsite, 140);
    assert.equal((await proposal(2)).onsite, 70);
    assert.equal((await proposal(2)).travel, null);
    await db.exec("insert into capacity_routes(origin,destination,minutes) values('startvägen 1','testvägen 1',25)");
    assert.equal((await proposal(3)).travel, 25);

    const config = {baseMinutes:20, heightLimit:1.8, staff:2, buffer:20,
      base:{'Invändig + utvändig':16}, opening:{inward:0}, muntins:{no:0}, height:{below:0},
      approved:['base:Invändig + utvändig','opening:inward','muntins:no','height:below']};
    const groups = [{count:20,scope:'Invändig + utvändig',opening:'inward',muntins:'no',height:'below',access:'accessible'}];
    await db.query('update bookings set window_groups=$1::jsonb, capacity_estimate=capacity_calculate($1::jsonb,2,$2::jsonb) where id=1', [JSON.stringify(groups),JSON.stringify(config)]);
    assert.equal((await proposal(null)).people, 2);
    assert.equal((await proposal(2)).onsite, 180);
    assert.equal((await proposal(4)).onsite, 100);
    await db.exec("update booking_work_orders set manual_minutes=95,travel_minutes=15 where booking_id='1'");
    assert.equal((await proposal(4)).onsite, 95);
    assert.equal((await proposal(4)).travel, 15);
    await assert.rejects(staff(() => rpc('admin_staff_shift_proposal', ['1',2])), /Admin AAL2/);
    await assert.rejects(admin(() => rpc('admin_create_staff_shift', ['1',70,null,2])), /restid/);
  } finally { await db.close(); }
});

test('Skapat pass använder restid före ankomst för blockering, dubbelbokning och kvittens', async () => {
  const {db, admin, staff, rpc, insert, day, job} = await planningDatabase();
  try {
    await insert();
    await db.query("update bookings set booking_date=$1 where id=1", [day(3)]);
    const shift = await admin(() => rpc('admin_create_staff_shift', ['1', 70, 25, 2]));
    assert.equal((await db.query("select travel_minutes from booking_work_orders where booking_id='1'")).rows[0].travel_minutes, 25);
    const block = await staff(() => rpc('staff_save_unavailability', [day(3),false,'09:40','09:55']));
    const assign = id => admin(() => rpc('admin_assign_staff_job', [id,staffId]));
    await assert.rejects(assign(shift), /blockering/);
    await staff(() => rpc('staff_delete_unavailability', [block]));
    const other = await job(3,'09:00',50);
    await assign(other);
    await assert.rejects(assign(shift), /överlapp/);
    await admin(() => rpc('admin_release_staff_job', [other,staffId,'Test']));
    await assign(shift);
    const detail = await staff(() => rpc('staff_get_job', [shift]));
    assert.equal(detail.travelMinutes, 25);
    assert.equal(detail.estimatedMinutes, 70);
    await staff(() => rpc('staff_confirm_assignment', [detail.assignmentId,detail.scheduleVersion]));
    await admin(() => rpc('admin_update_staff_shift', [shift,detail.scheduleVersion,day(3),'10:00',70,35]));
    const updated = await staff(() => rpc('staff_get_job', [shift]));
    assert.equal(updated.travelMinutes,35);
    assert.equal(updated.confirmedAt,null);
    await assert.rejects(staff(() => rpc('staff_confirm_assignment', [detail.assignmentId,detail.scheduleVersion])), /Tiden har ändrats/);
    const versions = (await db.query('select travel_minutes from staff_assignment_versions where assignment_id=$1 order by schedule_version',[detail.assignmentId])).rows;
    assert.deepEqual(versions.map(row => row.travel_minutes),[25,35]);
    const lateBlock = await staff(() => rpc('staff_save_unavailability', [day(3),false,'09:26','09:29']));
    const plan = await admin(() => rpc('staff_planning'));
    assert.equal(plan.assignments.find(a => a.job_id === shift).conflict,true);
    assert.equal(plan.jobs.find(j => j.id === shift).travel_minutes,35);
    await staff(() => rpc('staff_delete_unavailability',[lateBlock]));
  } finally { await db.close(); }
});
