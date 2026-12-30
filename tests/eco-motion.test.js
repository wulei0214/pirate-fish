import test from 'node:test';
import assert from 'node:assert/strict';
import { createFish, stepFish } from '../src/game/boids.js';
import { createFishSystem } from '../src/game/fish-school.js';
import { mulberry32 } from '../src/game/atmosphere.js';

const options = { dt: 1/60, boat: {x:95,z:95}, threatRadius:4.6, schoolCenter:{x:0,y:-1.2,z:0}, bounds:{x:98,z:98} };
const make = () => createFishSystem({world:{add(){}},quality:{fishPerSchool:8},rng:mulberry32(7)});
const snapshot = sys => sys.units.map(({x,y,z,vx,vy,vz,state,panic,age,alertTime,recoverTime,regroupTime}) => ({x,y,z,vx,vy,vz,state,panic,age,alertTime,recoverTime,regroupTime}));

test('平静活动改变水平游走但不改变年龄、垂向力和非巡游分支', () => {
  const a=createFish({x:0,z:0}), b=structuredClone(a);
  stepFish(a,options);stepFish(b,{...options,activity:.5});
  assert.notEqual(a.x,b.x);assert.equal(a.age,b.age);assert.equal(a.vy,b.vy);
  for(const state of ['school','alert','flee','recover','regroup']) {
    const base=createFish({x:0,z:0});base.state=state;
    if(state==='recover')base.panic=.5;
    if(state==='regroup')base.regroupTime=.1;
    const neutral=structuredClone(base),changed=structuredClone(base);
    const input={...options,holdDuration:1.5,regroupDuration:2,boat:state==='school'||state==='alert'?{x:1,z:0}:options.boat,reactionDelay:.2};
    stepFish(neutral,input);stepFish(changed,{...input,activity:.5});
    if(changed.state!=='school')assert.deepEqual(changed,neutral,state);
  }
});

test('单鱼警觉采用严格小于半径，正反船速下各时段范围正确', async () => {
  for(const speed of [0,1.8,-1.8,4.5,6.5,9]) for(const alert of [1,1.2,.75]) for(const delta of [-.001,0,.001]) {
    const sys=await make();sys.setEcoRules({alert});
    const f=sys.getSchoolFish(1)[0];Object.assign(f,{x:0,z:0,state:'school',reactionDelay:.3,alertTime:0});
    const r=(4.6+Math.min(Math.abs(speed)*.35,3))*alert;
    sys.update(.001,{x:r+delta,z:0,speed,heading:0},0);
    assert.equal(f.state,delta<0?'alert':'school',`${speed}/${alert}/${delta}`);
  }
});

test('省略规则、显式中性和非法标量保持同一轨迹，reset 清除时段', async () => {
  for(const dt of [1/60,1/30,.2]) {
    const a=await make(),b=await make();b.setEcoRules({activity:1,alert:1});
    for(let k=1;k<=60;k++){a.update(dt,{x:95,z:95,speed:0},k*dt);b.update(dt,{x:95,z:95,speed:0},k*dt);assert.deepEqual(snapshot(a),snapshot(b));}
    b.setEcoRules({activity:.5,alert:.75,neutralSchoolId:0});b.reset();a.reset();
    a.update(dt,{x:95,z:95,speed:0},1);b.update(dt,{x:95,z:95,speed:0},1);assert.deepEqual(snapshot(a),snapshot(b));
    for(const bad of [NaN,Infinity,-1,0,'1']) {a.reset();b.reset();b.setEcoRules({activity:bad,alert:bad,neutralSchoolId:99});a.update(dt,{x:95,z:95,speed:0},1);b.update(dt,{x:95,z:95,speed:0},1);assert.deepEqual(snapshot(a),snapshot(b));}
  }
});

test('0号群豁免只中和0群，其他群继续时段运动，释放后恢复', async () => {
  const a=await make(),b=await make();b.setEcoRules({activity:.5,alert:.75,neutralSchoolId:0});
  for(let k=1;k<=90;k++){a.update(1/60,{x:95,z:95,speed:0},k/60);b.update(1/60,{x:95,z:95,speed:0},k/60);}
  const sa=snapshot(a),sb=snapshot(b);assert.deepEqual(sb.slice(0,8),sa.slice(0,8));assert.notDeepEqual(sb.slice(8),sa.slice(8));
  assert.deepEqual(b.getEcoRules(),{activity:.5,alert:.75,neutralSchoolId:0});
  b.setEcoRules({activity:.5,alert:.75});assert.equal(b.getEcoRules().neutralSchoolId,null);
});

test('赶鱼只豁免0号群的警觉半径，解除占用后重新按时段判警觉', async () => {
  for (const [alert, distance, neutralState, periodState] of [
    [1.2, 5, 'school', 'alert'],
    [.75, 4, 'alert', 'school'],
  ]) {
    const sys = await make();
    const fish = sys.getSchoolStatus().map(({ id }) => sys.getSchoolFish(id)[0]);
    const boat = { x: distance, z: 0, speed: 0, heading: 0 };
    const fresh = () => fish.forEach(f => Object.assign(f, { x: 0, z: 0, state: 'school', reactionDelay: .3, alertTime: 0 }));
    fresh();
    sys.setEcoRules({ alert, neutralSchoolId: 0 });
    sys.update(.001, boat, 0);
    assert.deepEqual(fish.map(f => f.state), [neutralState, ...Array(5).fill(periodState)]);
    fresh();
    sys.setEcoRules({ alert });
    sys.update(.001, boat, .001);
    assert.deepEqual(fish.map(f => f.state), Array(6).fill(periodState));
  }
});
