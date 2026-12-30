import test from 'node:test';
import assert from 'node:assert/strict';
import { periodRules } from '../src/game/eco-period.js';

const close = (a, b) => assert.ok(Math.abs(a - b) <= 1e-9, `${a} != ${b}`);

test('四时段按游戏小时分类，边界左闭右开且午夜不额外插值', () => {
  for (const [hour, id, activity, alert] of [
    [0, 'night', .5, .75], [5, 'night', .5, .75],
    [5.5, 'morning', 1.25, 1.2], [9.5, 'day', 1, 1],
    [16.5, 'dusk', 1.25, 1.2], [19.5, 'night', .5, .75],
    [24, 'night', .5, .75], [48, 'night', .5, .75], [-4, 'night', .5, .75],
  ]) {
    const r = periodRules(hour);
    assert.equal(r.periodId, id); close(r.activity, activity); close(r.alert, alert);
  }
  for (const [boundary, previous, next] of [[5.5,'night','morning'],[9.5,'morning','day'],[16.5,'day','dusk'],[19.5,'dusk','night']]) {
    assert.equal(periodRules(boundary - 1e-7).periodId, previous);
    assert.equal(periodRules(boundary).periodId, next);
    assert.equal(periodRules(boundary + 1e-7).periodId, next);
  }
});

test('四边界前30游戏分钟线性过渡，不跨帧累乘', () => {
  for (const [hour, id, a, b] of [[5.25,'night',.875,.975],[9.25,'morning',1.125,1.1],[16.25,'day',1.125,1.1],[19.25,'dusk',.875,.975]]) {
    const r = periodRules(hour);
    assert.equal(r.periodId, id); assert.equal(r.blending, true); close(r.activity,a); close(r.alert,b);
    assert.deepEqual(periodRules(hour),r);
  }
  for (const boundary of [5.5,9.5,16.5,19.5]) {
    assert.equal(periodRules(boundary-.50001).blending,false);
    assert.equal(periodRules(boundary-.5).blending,true);
    assert.equal(periodRules(boundary).blending,false);
    close(periodRules(boundary-1e-10).activity,periodRules(boundary).activity);
  }
  assert.equal(periodRules(0).blending,false);
});

test('最接近边界的前一小步仍保持过渡，不跳回旧平台倍率', () => {
  for (const boundary of [5.5, 9.5, 16.5, 19.5]) {
    const before = periodRules(boundary - Number.EPSILON * boundary);
    const at = periodRules(boundary);
    assert.notEqual(before.periodId, at.periodId);
    assert.equal(before.blending, true);
    close(before.activity, at.activity);
    close(before.alert, at.alert);
  }
});

test('非有限值和非数字不猜测时段，规则退回中性', () => {
  for (const value of [NaN,Infinity,-Infinity,undefined,null,'6',{},[]]) {
    assert.deepEqual(periodRules(value),{periodId:null,activity:1,alert:1,blending:false});
  }
});
