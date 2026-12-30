import test from 'node:test';
import assert from 'node:assert/strict';
import { createFishSystem } from '../src/game/fish-school.js';
import { periodRules } from '../src/game/eco-period.js';
import { createCodexState, stepObservation } from '../src/game/gameplay.js';
import { ISLANDS as islands } from '../src/game/scene.js';
import { createIslandOutline, getIslandCollisionRadius, getDockBarrier, HARBOR_ROUTE, PORT_LAYOUT } from '../src/game/scene-art.js';
import { groundHeightAt } from '../src/game/island-terrain.js';
import { mulberry32 } from '../src/game/atmosphere.js';
import { getQualityProfile } from '../src/game/quality.js';
import { createBoatState, hullMinWaterDepth, stepBoat, resolveBoatBarriers } from '../src/game/boat.js';

const obstacles=islands.map(({x,z,radius,type},i)=>({x,z,radius:getIslandCollisionRadius(radius),outline:createIslandOutline(radius*.96,i+3,48,type)}));
const barriers=islands.filter(i=>i.type==='port').map(i=>getDockBarrier(i,PORT_LAYOUT.dock));
const buoys=HARBOR_ROUTE.buoys.map(({x,z,radius})=>({x,z,radius}));
const depth=(x,z)=>-groundHeightAt(x,z,islands);
const stable=(x,z,heading)=>{const b=createBoatState({x,z,heading});stepBoat(b,{dt:1/60,throttle:0,steer:0},{obstacles,buoys});resolveBoatBarriers(b,barriers);return Math.hypot(b.x-x,b.z-z)<1e-7};
const seeds=[7,9,42,23,71,2026],periods=[['day',12],['morning',6],['dusk',17],['night',21]];
const make=(quality,seed)=>createFishSystem({world:{add(){}},quality,islands,obstacles,rng:mulberry32(seed)});
const sum=a=>a.reduce((s,x)=>s+x,0);

test('正式接口：三档六种子均速、安全窗和五鱼四时段可观察性', async () => {
  const rows=[],slots=[],examples=[];
  for(const width of [1440,960,390]) {
    const quality=getQualityProfile({width,cores:8,memory:8,dpr:1,saveData:false}),hz=quality.targetFps,dt=1/hz;
    for(const seed of seeds)for(const [period,hour] of periods) {
      const sys=await make(quality,seed);sys.setEcoRules(periodRules(hour));
      const boat={x:95,z:95,speed:0,heading:0},travel=Array(6).fill(0),last=sys.units.map(f=>({x:f.x,z:f.z}));let samples=[];
      for(let k=1;k<=25*hz;k++) {
        sys.update(dt,boat,k*dt);if(k<15*hz)continue;
        for(const [i,f] of sys.units.entries()){if(k>15*hz){assert.equal(f.state,'school');assert.ok(Number.isFinite(f.x+f.y+f.z));travel[f.schoolId]+=Math.hypot(f.x-last[i].x,f.z-last[i].z);}last[i]={x:f.x,z:f.z};}
        if(k<=15*hz||k>17.5*hz||period!=='morning')continue;
        const groups=sys.getSchoolStatus();
        if(!samples.length)for(const g of groups)for(let direction=0;direction<16;direction++) {
          const angle=direction*Math.PI/8,x=g.x+9*Math.sin(angle),z=g.z+9*Math.cos(angle),heading=angle+Math.PI;
          if(hullMinWaterDepth(x,z,heading,depth)<.4||!stable(x,z,heading))continue;
          samples.push({width,seed,id:g.id,direction,x,z,heading,min:Infinity,max:0});
        }
        for(const s of samples){const g=groups[s.id];s.max=Math.max(s.max,Math.hypot(g.x-s.x,g.z-s.z));for(const f of sys.getSchoolFish(s.id))s.min=Math.min(s.min,Math.hypot(f.x-s.x,f.z-s.z));}
      }
      slots.push(...samples);rows.push({quality:quality.name,seed,period,travel:travel.map(x=>x/(10*quality.fishPerSchool))});
    }
  }
  const reports=[];
  for(const set of [seeds.slice(0,3),seeds.slice(3),seeds])for(const q of ['high','balanced','mobile','all']) {
    const selected=rows.filter(r=>set.includes(r.seed)&&(q==='all'||r.quality===q));const flat=p=>selected.filter(r=>r.period===p).flatMap(r=>r.travel);const base=flat('day');
    for(const p of ['morning','dusk','night']) {
      const values=flat(p),ratio=sum(values)/sum(base),direction=values.filter((v,i)=>p==='night'?v<base[i]:v>base[i]).length;
      if(set===seeds){assert.ok(p==='night'?ratio<=.8:ratio>=1.1,`${q}/${p}: ${ratio}`);assert.ok(direction/values.length>=.9);for(let school=0;school<6;school++){const a=values.filter((_,i)=>i%6===school),b=base.filter((_,i)=>i%6===school);assert.ok(p==='night'?sum(a)<sum(b):sum(a)>sum(b));}}
      reports.push({seeds:set,q,period:p,ratio,direction,n:values.length});
    }
  }
  const safe=slots.filter(s=>s.max<=10&&s.min>=5.52);assert.ok(safe.length/slots.length>=.75);assert.equal(new Set(safe.map(s=>s.id)).size,6);
  for(const [period,hour] of periods)for(let id=0;id<6;id++) {
    // 固定顺序搜索几何合格船位；实际推进时船会参与警觉，全六群竞争最近目标。
    const candidates=slots.filter(s=>s.width===1440&&s.id===id&&s.max<=10);let completed=null,tried=0;
    for(const slot of candidates) {
      tried++;const q=getQualityProfile({width:1440,cores:8,memory:8,dpr:1,saveData:false}),sys=await make(q,slot.seed);sys.setEcoRules(periodRules(hour));
      const boat={x:95,z:95,speed:0,heading:slot.heading};for(let k=1;k<=900;k++)sys.update(1/60,boat,k/60);
      // 各平台群心不同，使用相同方位和半径重新建立合法船位。
      const g=sys.getSchoolStatus()[id],angle=slot.direction*Math.PI/8;boat.x=g.x+9*Math.sin(angle);boat.z=g.z+9*Math.cos(angle);
      if(hullMinWaterDepth(boat.x,boat.z,boat.heading,depth)<.4||!stable(boat.x,boat.z,boat.heading))continue;
      const codex=createCodexState();for(let k=1;k<=150;k++){sys.update(1/60,boat,15+k/60);const e=stepObservation(codex,1/60,{boat,schools:sys.getSchoolStatus()});if(e.some(x=>x.schoolId===id)){completed={period,id,seed:slot.seed,direction:slot.direction,x:boat.x,z:boat.z,seconds:k/60,tried};break;}}
      if(completed)break;
    }
    assert.ok(completed,`${period} / school ${id} 无可观察点`);examples.push(completed);
  }
  console.log('B2_MATRIX '+JSON.stringify({reports,safety:{n:slots.length,safe:safe.length},examples,raw:rows}));
});
