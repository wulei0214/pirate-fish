import test from 'node:test';
import assert from 'node:assert/strict';
import { WORLD } from '../src/career-v2/world.js';
import { createIslandOutline, ISLAND_SHORE } from '../src/game/scene-art.js';
import { createCareerWake, WAKE_TRAIL, sampleCareerSeaHeight } from '../src/career-v2/sea-view.js';
import { createCoastMap, createWakeProfile } from '../src/career-v2/ocean-surface.js';

test('浅海距离查表贴合四岛真实沙岸，包括折线中点和跨零接缝', () => {
  const texture = createCoastMap(WORLD.islands);
  const {data,width,height} = texture.image;
  assert.equal(height,4);
  for (const [row,i] of WORLD.islands.entries()) {
    const contour=createIslandOutline(i.radius*ISLAND_SHORE.shoreBeach,i.seed,48,i.type);
    const at=k=>{const j=(row*width + (k+width)%width)*4;return data[j]/4+data[j+1]/1024;};
    for (const [j,p] of contour.entries()) for (const t of [0,.25,.5,.75]) {
      const q=contour[(j+1)%48],x=p.x+(q.x-p.x)*t,z=p.z+(q.z-p.z)*t;
      const u=Math.atan2(z,x)/(2*Math.PI)*width, k=Math.floor(u);
      const edge=at(k)+(at(k+1)-at(k))*(u-k);
      assert.ok(Math.abs(Math.hypot(x,z)-edge)<.035, `${i.type} 岸线误差 ${edge-Math.hypot(x,z)}`);
    }
  }
  texture.dispose();
});
test('巡航白沫始终接到当前艉点、近臂张开，转向后保留旧的世界坐标', () => {
  const update=createWakeProfile(createCareerWake(WAKE_TRAIL), WAKE_TRAIL);
  const boat={x:0,z:0,heading:0,speed:7};
  for(let i=0;i<30;i++) {boat.z=i*.7;update(boat,i/10,false);}
  const a=update(boat,2.91,false), last=a.count-1;
  assert.ok(last>7);
  assert.ok(Math.abs(a.center[last].y-(boat.z-2.45))<.001);
  assert.ok(a.edges[1].x-a.edges[1].z>a.edges[last].x-a.edges[last].z+3);
  const old=a.center[0].clone();
  boat.heading=.8;boat.x+=.6;boat.z+=.55;
  const b=update(boat,3.06,false);
  assert.equal(b.center[0].x,old.x);assert.equal(b.center[0].y,old.y);
  assert.ok(b.center[b.count-1].x<0);
  for(const point of b.center.slice(0,b.count)) assert.ok(point.x>=b.bounds.x && point.x<=b.bounds.z && point.y>=b.bounds.y && point.y<=b.bounds.w);
});
test('提速短时加浓、暂停不变、停船衰减，复航或换向不跨空档连线', () => {
  const update=createWakeProfile(createCareerWake(WAKE_TRAIL), WAKE_TRAIL);
  const boat={x:20,z:8,heading:0,speed:1};
  update(boat,0,false);boat.speed=4;boat.z+=.8;
  const active=update(boat,.3,false);assert.ok(active.boost>0);
  const snapshot=JSON.stringify(active);assert.equal(JSON.stringify(update(boat,.3,false)),snapshot);
  boat.speed=0;const fading=update(boat,2,false);assert.ok(fading.count && fading.center[0].z>0);
  assert.equal(update(boat,8,false).count,0);
  boat.speed=3; update(boat,9,false);boat.speed=-3;
  const reversed=update(boat,9.4,false);assert.ok(reversed.count<=2);assert.ok(reversed.center[reversed.count-1].y>boat.z);
  assert.equal(update(boat,9.6,true).count,0);
});
test('短停再开及前进换倒挡：保留未消散的旧点，断开新旧航迹之间的连线', () => {
  for (const next of [7, -2]) {
    const update = createWakeProfile(createCareerWake(WAKE_TRAIL), WAKE_TRAIL);
    const boat = {x:10,z:0,heading:0,speed:7};
    for (let j=0; j<9; j++) {boat.z=j*2.1;update(boat,j*.3,null);}
    const stopped = update({...boat,speed:0},2.5,null);
    const old = stopped.center.slice(0,stopped.count).map(p=>[p.x,p.y]);
    const resuming = update({...boat,speed:next},2.6,null);
    assert.ok(resuming.count > old.length);
    assert.deepEqual(resuming.center.slice(0,old.length).map(p=>[p.x,p.y]),old);
    assert.ok(resuming.center[old.length].w<0,'新段起点应保留强度并标识断开');
    const moving = update({...boat,z:boat.z+next*.35,speed:next},2.95,null);
    assert.ok(moving.center[old.length].w<0 && moving.center.at(moving.count-1).w>0);
  }
});

test('近船压浪与近岸压浪之外仍有明显的主浪向，船横向的长浪相关性高于顺浪方向', () => {
  const boat={x:150,z:100}; let across=0,along=0;
  for(let i=0;i<500;i++){
    const t=i*.08, y=(x,z)=>sampleCareerSeaHeight(175+x,130+z,t,1,boat);
    const h=y(0,0);across+=(h-y(2.7,-2.4))**2;along+=(h-y(2.4,2.7))**2;
  }
  assert.ok(along>across*2,`顺浪 ${along}，横浪 ${across}`);
});
