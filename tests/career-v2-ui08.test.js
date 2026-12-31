import test from 'node:test';
import assert from 'node:assert/strict';
import * as hud from '../src/career-v2/interface.js';
import * as view from '../src/career-v2/sea-view.js';
import { WORLD } from '../src/career-v2/world.js';
import { act, createVoyage, stepVoyage, saveSnapshot, validateVoyage } from '../src/career-v2/voyage.js';
import { stepHelm } from '../src/career-v2/helm.js';
import { BOAT_BEAM, BOAT_LENGTH } from '../src/game/boat.js';
import { buildVisualChart, renderVisualChart } from '../src/career-v2/visual-chart.js';

const [home, coral] = WORLD.islands;
const fish = WORLD.sites[0];
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-7, `${a} ≠ ${b}`);
function sail() {
  const stocked = act(createVoyage(7), { type: 'stock-standard' }).state;
  return act(stocked, { type: 'depart' }).state;
}
function at(s, point) { return { ...s, boat: { ...s.boat, x: point.x, z: point.z } }; }

test('船头、横带与北上海图共用实际转角；空挡停船保留方向', () => {
  let s = sail();
  s = act(s, { type:'gear', direction:1 }).state;
  for (let i=0;i<30;i++) s = stepVoyage(s, {rudder:-1}, .05);
  const before = hud.navigationFor(s,960,600);
  assert.ok(before.heading < 90 && before.heading > 0);
  near(before.heading, buildVisualChart(s).boat.heading);
  s = act(s, {type:'gear',direction:0}).state;
  for(let i=0;i<100;i++) s=stepVoyage(s,{},.05);
  assert.equal(s.boat.speed,0);
  near(hud.navigationFor(s,960,600).heading,before.heading);
});

test('过正北及 ±π 仅移动短弧，不向反方向扫过整圈', () => {
  for (const [a,b,d] of [[359,1,2],[1,359,-2],[179,-179,2],[-179,179,-2]]) near(hud.continuousHeading(a,b),a+d);
});

test('母港不受 600 限制，转向和横移分别改变相对指针', () => {
  const s = at(sail(), {x:home.x,z:home.z-800});
  for (const [h,want] of [[0,0],[90,-90],[-90,90]]) {
    s.boat.heading=h*Math.PI/180;
    const nav=hud.navigationFor(s,960,600);
    near(nav.home.relative,want); assert.equal(nav.home.distance,800); assert.deepEqual(nav.markers,[]);
  }
  s.boat.x+=800;
  near(hud.navigationFor(s,960,600).home.relative,45);
});

test('灯点以塔位计算，600 格含边界，远景裁掉后仍有效；未建交无标记', () => {
  const pos=view.getCareerLighthousePosition(coral);
  const s=sail(); s.visited.push('coral');
  const marked=d=>hud.navigationFor(at(s,{x:pos.x-d,z:pos.z}),1440,900).markers.find(m=>m.id==='coral');
  assert.equal(marked(300),undefined);
  s.friends.push('coral');
  assert.equal(marked(601),undefined); assert.equal(marked(600.01),undefined);
  near(marked(600).relative,0); assert.ok(marked(300)); assert.equal(marked(10),undefined);
  assert.equal(view.BEAM_RANGE,80);
});

test('进入镜头后灯室接替屏边与罗盘标记，离开后两者恢复', () => {
  const pos=view.getCareerLighthousePosition(home), s=sail();
  const nav=d=>hud.navigationFor(at(s,{x:pos.x+d,z:pos.z}),960,600);
  assert.equal(nav(0).markers.length,0);
  const [m]=nav(100).markers;
  assert.equal(m.id,'home'); assert.ok(m.screen.x<-1 && m.screen.y<0);
  assert.ok(nav(0).home); assert.equal(nav(100).markers.length,1);
});

test('缓动镜头跨过灯室屏边时按实际画面切换，距离和方位仍按船位', () => {
  const pos = view.getCareerLighthousePosition(home);
  const bearing = Math.PI / 5;
  for (const [width, height] of [[960, 600], [1440, 900], [1920, 1000]]) {
    const rightOfTower = distance => ({ x: pos.x + Math.cos(bearing) * distance, z: pos.z - Math.sin(bearing) * distance });
    const edge = view.getCareerCameraPose(pos, width, height).halfWidth;
    for (const sign of [-1, 1]) {
      const boat = rightOfTower(edge + sign * .45);
      const s = at(sail(), boat);
      const rendered = view.getCareerCameraPose(rightOfTower(edge - sign * .45), width, height);
      const centered = hud.navigationFor(s, width, height);
      const actual = hud.navigationFor(s, width, height, rendered);
      assert.deepEqual(actual.home, centered.home);
      assert.equal(centered.markers.some(m => m.id === 'home'), sign > 0);
      const marker = actual.markers.find(m => m.id === 'home');
      assert.equal(Boolean(marker), sign < 0, `${width}×${height} ${sign}`);
      if (marker) {
        near(marker.distance, edge - .45);
        assert.deepEqual(marker.screen, view.projectCareerGround(rendered, pos, view.LAMP_HEIGHT));
      }
    }
  }
});

test('固定相机下右舵在船首正对屏幕上方时也向右转，与罗盘手性一致', () => {
  const v=Math.PI/5, b={...sail().boat,x:200,z:-200,heading:v,gear:2,speed:4,fuel:30};
  const p=view.getCareerCameraPose(b,960,600);
  const head=boat=>view.projectCareerGround(p,{x:b.x+Math.sin(boat.heading)*5,z:b.z+Math.cos(boat.heading)*5});
  near(head(b).x,0);
  assert.ok(head(stepHelm(b,{rudder:1},{},.05)).x>0);
});

test('灯点避开顶部罗盘与左下告警，不侵入任一方向的 30 格视野', () => {
  for (const [width,height] of [[960,600],[1440,900],[1920,1000]]) {
    // 固定灯室在屏外的两个方位；世界坐标随取景变宽可能入镜，不再代表边缘灯牌用例。
    for (const screen of [{x:0,y:1.1},{x:-.60,y:-1.1}]) {
      const boat={x:0,z:0};
      const {x,y}=hud.edgePosition(screen,width,height,[]);
      if (screen.y < 0) assert.deepEqual({x,y}, {x:58,y:height-180});
      const p=view.getCareerCameraPose(boat,width,height);
      assert.ok(y>=122 && y<=height-122);
      for(let i=0;i<360;i++) {
        const a=i*Math.PI/180, d=BOAT_LENGTH/2+30;
        const point=view.projectCareerGround(p,{x:boat.x+d*Math.sin(a),z:boat.z+d*Math.cos(a)});
        const px=(1+point.x)*width/2,py=(1-point.y)*height/2;
        assert.ok(Math.abs(px-x)>51 || Math.abs(py-y)>13.5);
      }
    }
  }
});

test('船向画面上方高速直行时，最大镜头滞后也不让顶部灯牌遮住船首前 30 格', () => {
  const heading = Math.PI / 5, dx = Math.sin(heading), dz = Math.cos(heading);
  const range = BOAT_LENGTH / 2 + 30;
  for (const [width, height] of [[960, 600], [1440, 900], [1920, 1000]]) {
    const lag = view.CAREER_CAMERA_LAG_LIMIT;
    const pose = view.getCareerCameraPose({ x: -dx * lag, z: -dz * lag }, width, height);
    const nose = view.projectCareerGround(pose, { x: dx * range, z: dz * range });
    const light = hud.edgePosition({ x: 0, y: 2 }, width, height, []);
    assert.ok((1 - nose.y) * height / 2 > light.y + 13.5, `${width}×${height} 顶部灯牌遮挡`);
  }
});

test('定向开启、手舵接管与真实礁石触发分别提示，保持推进与惯性', () => {
  let s=act(sail(),{type:'gear',direction:1}).state;
  s=act(s,{type:'pilot'}).state;
  const locked=stepVoyage(s,{},.05);
  near(locked.boat.pilot,Math.PI/2);
  assert.match(hud.statusFor(stepVoyage(locked,{rudder:1},.05).lastReceipt),/打舵/);
  const reef=WORLD.sites[1];
  const close=at(s,{x:reef.x-BOAT_LENGTH/2-1.9-59.9,z:reef.z});
  const next=stepVoyage(close,{},.05);
  assert.match(hud.statusFor(next.lastReceipt),/障碍/);assert.equal(next.boat.pilot,null);
  assert.equal(next.boat.gear,1); assert.ok(next.boat.speed>0);
});

test('走廊从船首量 60 格，左右含船宽各加 6，圆障碍不误判矩形外角', () => {
  const b={...sail().boat,x:0,z:-200,heading:0,gear:2,speed:5,pilot:0,fuel:30};
  const check=(ahead,x,radius=0)=>stepHelm(b,{}, {},.01,{hazards:[{x,z:b.z+BOAT_LENGTH/2+ahead,radius}]}).pilot;
  for(const sign of [-1,1]) {
    const side=sign*(BOAT_BEAM/2+6);
    assert.equal(check(61,side),0);assert.equal(check(60,side),null);
    assert.equal(check(60,side+sign*.01),0);assert.equal(check(61,side+sign,1),0);
  }
});

test('定向倒车不会自行偏航',()=>{
  let b={...sail().boat,x:200,z:-200,gear:-1,speed:-2,pilot:Math.PI/2,fuel:30};
  for(let i=0;i<100;i++) b=stepHelm(b,{}, {},.05);
  near(b.heading,Math.PI/2); assert.ok(b.x<200);
});

test('航行读数显示对地实际速度而非档位目标速度',()=>{
  const b={...sail().boat,actualSpeed:2.13,speed:7};
  for(const [gear,label] of [[-1,'倒车'],[0,'空挡'],[1,'前进一'],[2,'前进二']]) {
    assert.equal(hud.helmText({...b,gear}),`${label} · 2.1 格/秒 · 已收帆 · 定向关`);
    assert.match(hud.helmText({...b,gear,pilot:0,sail:true}),/已张帆 · 定向开/);
  }
});

test('E 提示只对应可执行命令：靠泊、抛竿、发现、交互与超速',()=>{
  const s=sail();
  assert.equal(hud.interactionFor(createVoyage(1)).action.type,'open-dock');
  assert.equal(hud.interactionFor(s).action.type,'dock');
  s.boat.actualSpeed=1.51;
  assert.deepEqual(hud.interactionFor(s),{text:'降至 1.5 可靠泊',action:null});
  const f=at(s,fish); f.boat.actualSpeed=1;
  const cast=hud.interactionFor(f);assert.deepEqual(cast.action,{type:'cast',site:fish.id});
  const waiting=act(f,cast.action).state;assert.equal(hud.interactionFor(waiting).action,null);
  f.stocks.bait=0;assert.equal(hud.interactionFor(f).action,null);assert.match(hud.interactionFor(f).text,/饵/);
  assert.equal(hud.interactionFor(at(s,WORLD.sites[2])).action.type,'discover');
});

test('进入鱼点即登记，读档继续显示，未到达的鱼点和沉船保持未知',()=>{
  const s=sail();assert.deepEqual(buildVisualChart(s).sites,[]);
  const f=saveSnapshot(stepVoyage(at(s,fish),{},.05));assert.ok(validateVoyage(f));
  assert.deepEqual(buildVisualChart(f).sites.map(p=>p.kind),['fish']);
  assert.match(renderVisualChart(f),/data-chart-site="fish"/);
  const found=act(at(f,WORLD.sites[4]),{type:'discover',site:WORLD.sites[4].id}).state;
  assert.deepEqual(buildVisualChart(found).sites.map(p=>p.kind),['fish','wreck']);
});

test('灰岸可复查交付量，交付后替换为服务和灯；未发现不泄漏需求',()=>{
  const s=sail();assert.doesNotMatch(renderVisualChart(s),/鱼 8 千克|珊瑚环礁/);
  const landed=act(at(s,coral.berth),{type:'dock',island:'coral'}).state;
  assert.match(renderVisualChart(landed),/鱼 8 千克/);assert.doesNotMatch(renderVisualChart(landed),/珊瑚环礁/);
  landed.catch.push({kg:8});const lit=act(landed,{type:'befriend'}).state;
  assert.match(renderVisualChart(lit),/食物·淡水/);assert.doesNotMatch(renderVisualChart(lit),/鱼 8 千克/);
});

test('燃油严格低于 20% 才提醒，断油再次提醒，药品与伤病同门槛',()=>{
  const s=sail();s.stocks.fuel=8;assert.equal(hud.warningsFor(s),'');
  s.stocks.fuel=7.99;assert.match(hud.warningsFor(s),/张帆.*呼救/);
  s.stocks.fuel=0;assert.match(hud.warningsFor(s),/耗尽/);
  s.health[1]=70;assert.doesNotMatch(hud.warningsFor(s),/用药/);
  s.health[1]=69;assert.match(hud.warningsFor(s),/用药/);assert.ok(hud.canTreat(s));
  s.stocks.medicine=0;assert.ok(!hud.canTreat(s));assert.match(hud.warningsFor(s),/缺药/);
});
