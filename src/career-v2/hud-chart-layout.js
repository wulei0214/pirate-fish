// 所有图签在同一 viewBox 选位，不改变传入的锚点。先安排导航标记，再放密集的小地点。
export function layoutChart({ boat, homeBerth, islands, sites }, slot) {
  const occupied = [];
  const mark = ({x,y},w,h) => occupied.push({x,y,w,h});
  mark(boat, 44, 44);
  mark({x:572,y:245}, 92, 94);
  mark({x:80,y:310}, 92, 44);
  if (slot) mark({x:slot[0],y:slot[1]},114,23);
  for (const island of islands) mark(island,34,34);
  function reserve(p,w,h,dx,dy) {
    const cx = p.x+dx, cy = p.y+dy;
    let best, cost = Infinity;
    for (let ring=0; ring<=28; ring++) {
      for (let row=-ring; row<=ring; row++) for (let col=-ring; col<=ring; col++) {
        if (Math.max(Math.abs(row),Math.abs(col))!==ring) continue;
        const x=cx+col*9, y=cy+row*9;
        if (x-w/2<25 || y-h/2<49 || x+w/2>615 || y+h/2>333) continue;
        if (occupied.some(b => Math.abs(x-b.x)<(w+b.w)/2+2 && Math.abs(y-b.y)<(h+b.h)/2+2)) continue;
        const score = Math.hypot(col,row)*9 + Math.hypot(x-p.x,y-p.y)*.6;
        if (score<cost) { best={x,y}; cost=score; }
      }
      if (best && (ring+1)*9>cost) break;
    }
    if (!best) throw new Error('海图无空位');
    mark(best,w,h);
    return best;
  }
  const badges = islands.map(i=>reserve(i,18,18,i.side*19,-18));
  const boatTag = reserve(boat,38,21,45,boat.y < 90 ? 23 : -23);
  const berthTag = reserve(homeBerth,74,21,53,35);
  // 多个临时岛并存时，先为长交付说明留位。13px 中文、数字和空格按不同字宽估算。
  const labels = [];
  const sizes = islands.map((island, index) => {
    const serviceWidth = [...island.service].reduce((w, ch) => w + (ch === ' ' ? 5 : /[0-9]/.test(ch) ? 8 : 13), 0);
    const width = island.home ? 112 : Math.max(island.light ? 78 : 106, serviceWidth + 6);
    return { island, index, width };
  });
  for (const { island, index, width } of sizes.sort((a, b) => b.width - a.width)) {
    labels[index] = reserve(island, width, 67, island.side * (width / 2 + 26), 0);
  }
  const points = sites.map(p=>reserve(p,18,18,0,0));
  return { badges, boatTag, berthTag, labels, points };
}
