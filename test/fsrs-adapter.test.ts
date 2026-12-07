import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFsrsScheduler} from '../src/features/flashcards/fsrs-adapter';

const start='2026-09-06T00:00:00.000Z';
test('four ratings use the pinned scheduler and retain complete serializable before/after evidence',()=>{
  const scheduler=createFsrsScheduler();
  const initial=scheduler.create(start);
  // Characterization of the pinned upstream default learning steps, not an independent FSRS proof.
  const expected=[['again','2026-09-06T00:01:00.000Z',1],['hard','2026-09-06T00:06:00.000Z',1],
    ['good','2026-09-06T00:10:00.000Z',1],['easy','2026-09-14T00:00:00.000Z',2]] as const;
  for(const [rating,due,state] of expected){
    const log=scheduler.review(initial,{rating,reviewedAt:start});
    assert.equal(log.after.due,due);assert.equal(log.after.state,state);
    assert.equal(log.after.reps,1);assert.equal(log.after.last_review,start);
    assert.deepEqual(log.before,initial);assert.equal(initial.reps,0);
    assert.equal(log.fsrsVersion,'v5.4.2 using FSRS-6.0');
    assert.match(log.parametersHash,/^[a-f0-9]{64}$/);
    assert.equal(log.parameters.enable_fuzz,false);
    assert.deepEqual(JSON.parse(JSON.stringify(log)),log);
    assert.equal(log.schedulerLog.review,start);
  }
});

test('replay verifies the full chain and rejects altered state, ratings, policy or upstream log',()=>{
  const scheduler=createFsrsScheduler(), initial=scheduler.create(start);
  const first=scheduler.review(initial,{rating:'good',reviewedAt:start});
  const second=scheduler.review(first.after,{rating:'easy',reviewedAt:first.after.due});
  const logs=JSON.parse(JSON.stringify([first,second]));
  assert.deepEqual(createFsrsScheduler().replay(initial,logs),second.after);
  assert.deepEqual(scheduler.replay(initial,[]),initial);
  for(const patch of [
    {after:{...second.after,reps:99}}, {before:initial}, {rating:'again' as const},
    {fsrsVersion:'unrecognized'}, {parametersHash:'a'.repeat(64)},
    {parameters:{...second.parameters,request_retention:0.8}},
    {schedulerLog:{...second.schedulerLog,scheduled_days:999}},
  ]) assert.throws(()=>scheduler.replay(initial,[first,{...second,...patch}]),/fsrs_replay_mismatch/);
  assert.throws(()=>scheduler.replay(initial,[second,first]),/fsrs_replay_mismatch/);
  assert.throws(()=>scheduler.replay(initial,[first,first]),/fsrs_replay_mismatch/);
});

test('review timestamps require explicit timezone and cannot move learning history backwards',()=>{
  const scheduler=createFsrsScheduler(), initial=scheduler.create(start);
  assert.deepEqual(scheduler.create('2026-09-06T08:00:00+08:00'),initial);
  for(const time of ['not-a-date','2026-09-06T08:00:00','2026-02-30T00:00:00Z','2026-09-06T24:00:00Z'])
    assert.throws(()=>scheduler.create(time),/invalid_fsrs_time/);
  const log=scheduler.review(initial,{rating:'good',reviewedAt:start});
  for(const reviewedAt of [start,'2026-09-05T23:59:59Z'])
    assert.throws(()=>scheduler.review(log.after,{rating:'good',reviewedAt}),/fsrs_review_out_of_order/);
  assert.throws(()=>scheduler.review(initial,{rating:'again',reviewedAt:'2026-09-05T00:00:00Z'}),/fsrs_review_out_of_order/);
});

test('an overdue forgotten review enters relearning and survives full JSON log replay',()=>{
  const scheduler=createFsrsScheduler(), initial=scheduler.create(start);
  const first=scheduler.review(initial,{rating:'easy',reviewedAt:start});
  const second=scheduler.review(first.after,{rating:'again',reviewedAt:'2026-10-06T00:00:00Z'});
  assert.equal(second.after.lapses,1);assert.equal(second.after.state,3);
  assert.equal(second.after.reps,2);assert.equal(second.schedulerLog.elapsed_days,30);
  const third=scheduler.review(second.after,{rating:'good',reviewedAt:second.after.due});
  assert.deepEqual(createFsrsScheduler().replay(initial,JSON.parse(JSON.stringify([first,second,third]))),third.after);
});

test('invalid rating and corrupt persisted card never reach scheduling',()=>{
  const scheduler=createFsrsScheduler(), initial=scheduler.create(start);
  for(const rating of ['manual',0,5,null]) assert.throws(()=>scheduler.review(initial,{rating,reviewedAt:start} as never),/invalid_fsrs_rating/);
  for(const patch of [{reps:-1},{stability:NaN},{difficulty:11},{state:7},{learning_steps:0.5},{lapses:1},
    {due:'yesterday'},{last_review:start},{state:2}])
    assert.throws(()=>scheduler.review({...initial,...patch} as never,{rating:'good',reviewedAt:start}),/invalid_fsrs_card/);
});
