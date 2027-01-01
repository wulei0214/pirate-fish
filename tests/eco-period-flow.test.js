import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { periodRules } from '../src/game/eco-period.js';

// 执行实际主循环接线；替身仅覆盖浏览器表现与后续记录，不重写规则选择。
function runtime() {
  const source=readFileSync(new URL('../src/main.js',import.meta.url),'utf8').replaceAll('\r\n','\n');
  const start=source.indexOf('function advanceSimulation(dt, wallDt = dt) {');
  const end=source.indexOf('\n}\n',start)+2;
  assert.ok(start >= 0 && end > start, '未找到完整的 advanceSimulation 主循环');
  let rules=null,updates=0;
  const s={session:{state:'freeRoam'},simulationTime:0,palmGroups:[],routeMarkers:[],boat:{x:95,z:95,speed:0},periodRules,
    ecoClock:{timeOfDay:6},ecoContext:{boat:{}},ecoSchoolAdapters:[],ecoRuntime:null,ambientLife:null,gameplayUI:null,trailUI:null,trailRun:null,reef:null,atmosphere:null,
    herd:{phase:'idle',targetSchoolId:0},fishSystem:{setEcoRules(r){rules=r},update(){updates++},getSchoolStatus(){return []}},
    isSimulationRunning:session=>['freeRoam','trail','challenge'].includes(session.state),
    activeHerd(){return s.herd},activeCodex(){return {progress:{},discovered:[]}},observationSnapshot(){return {}},stepObservation(){return []},
    START_POSITION:{x:-30,z:35},nextChallengeObservationLock(){return false},observationMonitor:{check(){return null}},updateHerd(){},updateBoat(){},splashSystem:{update(){}},
    updateEcoHudState(){},updateCamera(){},updateWater(){},ocean:{},syncEcoClock(){},stepTrail(){return null},
  };
  runInNewContext(source.slice(start,end)+'; globalThis.advance=advanceSimulation;',s);
  return {s,step:()=>s.advance(1/60),rules:()=>rules,updates:()=>updates};
}

test('实际主循环按步首生态钟下发时段规则，挑战和航线中和且原地返回恢复', () => {
  const r=runtime();r.step();assert.equal(r.rules()?.activity,1.25);assert.equal(r.rules().alert,1.2);
  r.s.session.state='challenge';r.step();assert.equal(r.rules().activity,1);assert.equal(r.rules().alert,1);
  r.s.session.state='trail';r.s.trailRun={};r.step();assert.equal(r.rules().activity,1);
  r.s.session.state='freeRoam';r.s.trailRun=null;r.s.ecoClock.timeOfDay=21;r.step();assert.equal(r.rules().activity,.5);assert.equal(r.rules().alert,.75);
});

test('赶鱼三种占用阶段都豁免0群，暂停不重下发，idle释放', () => {
  const r=runtime();for(const phase of ['herding','success','returning']){r.s.herd.phase=phase;r.step();assert.equal(r.rules()?.neutralSchoolId,0);}
  const before=r.rules(),n=r.updates();r.s.session.state='paused';r.s.ecoClock.timeOfDay=21;r.step();assert.equal(r.rules(),before);assert.equal(r.updates(),n);
  r.s.session.state='freeRoam';r.s.herd.phase='idle';r.step();assert.equal(r.rules().neutralSchoolId,null);assert.equal(r.rules().activity,.5);
  r.s.ecoClock.timeOfDay=NaN;r.step();assert.equal(r.rules().activity,1);assert.equal(r.rules().periodId,null);
});
