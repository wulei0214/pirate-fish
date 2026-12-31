// 原创低多边形 UI 图标：只为补给显示，不导入概念图或外部资产。
const shapes = {
  fuel: '<path fill="#e87a55" d="M17 22l24-9 12 8-23 10z"/><path fill="#913c32" d="M30 31l23-10v30l-23 9z"/><path fill="#c7563d" d="M17 22l13 9v29l-13-8z"/><path fill="#472f27" d="M23 19l1-5 13-5 8 5v4l-5 2-1-4-4-2-7 3-1 3z"/><path fill="#f3ab76" d="M33 35l16-7v21l-16 7z"/><path fill="#b44735" d="M35 38l12-6v15l-12 6z"/><path d="M36 39l9 8m-1-12-8 15" fill="none" stroke="#ee8661" stroke-linecap="round" stroke-width="1.8"/>',
  food: '<path fill="#bd713d" d="M11 37l9-16 18-7 16 7 5 15-13 16-26 5-10-9z"/><path fill="#e7a159" d="M13 36l8-15 17-7 16 7 4 14-16 11-22 5z"/><path fill="#f4c479" d="M19 23l27 12 6-4-26-12zm10-7l26 12 1-5-19-9z"/><path fill="#925331" d="M10 48l10 9 26-5 13-16-17 10-22 5z"/>',
  water: '<path fill="#a8eadf" d="M25 13l15-3 4 6-15 5z"/><path fill="#85d5d1" d="M29 21l15-5 6 9 5 24-21 10-18-10 4-24z"/><path fill="#438ca4" d="M34 37l18-9 3 21-21 10z"/><path fill="#5abac7" d="M18 37l16 0v22l-18-10z"/><path fill="#e0faf0" d="M22 27l5-4-2 22-5-2z"/><path fill="#e0be78" d="M25 10l16-4 2 8-15 5z"/>',
  ice: '<path fill="#d6f7f4" d="M14 23l24-10 18 11-24 11z"/><path fill="#6ec9da" d="M32 35l24-11v24l-24 11z"/><path fill="#98e2e6" d="M14 23l18 12v24L14 46z"/><path fill="#fbfff5" d="M19 24l19-8 10 6-17 8z"/><path fill="#46a5bf" d="M40 38l10-5-3 13-8 6z"/>',
  bait: '<path fill="#dab77c" d="M19 17l8-5 19 3 6 12-2 23-12 8-23-4-4-19z"/><path fill="#a1754e" d="M43 22l9 5-2 23-12 8 2-27z"/><path fill="#e4c590" d="M19 17l7 5 17 0-3 9-6 4-23 0z"/><path fill="#7f603f" d="M20 18l24 4-3 4-24-4z"/><path fill="#673c30" d="M20 38l15-2-2 12-14 1z"/><path fill="#e5ad7f" d="M22 44l4-4 5 1 2-2-1 5-5-1z"/>',
  medicine: '<path fill="#e6d3ac" d="M12 26l27-12 18 12-27 12z"/><path fill="#a6825f" d="M30 38l27-12v23l-27 12z"/><path fill="#c6a078" d="M12 26l18 12v23L12 48z"/><path fill="#39464a" d="M25 19v-6l12-5 7 5v4l-5 2v-4l-9 3v3z"/><path fill="#f0dfbd" d="M35 40l16-7v13l-16 7z"/><path fill="#a34e43" d="M41 39l4-2v11l-4 2zm-4 5l12-5v4l-12 5z"/>',
  parts: '<path fill="#ad754a" d="M12 38l32-15 13 9-32 15z"/><path fill="#744d37" d="M25 47l32-15v10L25 58z"/><path fill="#97603f" d="M12 38l13 9v11l-13-9z"/><path fill="#dc9f62" d="M10 31l33-15 14 9-33 15z"/><path fill="#ac7148" d="M24 40l33-15v6L24 47z"/><path fill="#bd8452" d="M10 31l14 9v7L10 37z"/><path fill="#9badaa" d="M34 27l8-12-1-4 6-6 5 2-4 4 2 3 6-3-1 6-5 4-5-1-8 13z"/>',
};

function artwork(viewBox, className) {
  const model = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  model.setAttribute('viewBox', viewBox);
  model.setAttribute('aria-hidden', 'true');
  model.setAttribute('focusable', 'false');
  model.setAttribute('class', className);
  return model;
}

export function supplyIcon(key) {
  const model = artwork('0 0 68 68', 'supply-icon');
  model.innerHTML = `<ellipse cx="35" cy="58" rx="23" ry="5" fill="#645035" opacity=".22"/>${Object.hasOwn(shapes, key) ? shapes[key] : ''}`;
  return model;
}

// 原创港口插画：远港、木棚、蓝白帆布和柜台内的店员三层，不取用参考图像素。
export function supplyStall() {
  const scene = artwork('0 0 224 360', 'supply-stall-art');
  scene.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  scene.innerHTML = `
    <rect width="224" height="360" fill="#9fd5de"/>
    <path fill="#d6ecdf" d="M118 90q6-9 16-7q3-11 17-9q8 1 10 8q15-2 22 6zm48 36q6-9 17-8q7-12 20-6q5 2 6 7l15 2v5z"/>
    <path d="M150 133l5-2 5 2m5 8 4-2 4 2m30-59 4-2 4 2" fill="none" stroke="#536f77" stroke-width="1.5" stroke-linecap="round"/>
    <path fill="#649680" d="M0 194l44-26 22 8 22-16 38 21 21 17 30-16 25-6 22 13v21H0z"/>
    <path fill="#657c68" d="M167 193l16-11 29 1 12 8v15h-64z"/>
    <path fill="#f5e5c8" d="M191 184l4-29h8l4 29z"/><path fill="#bd6948" d="M193 170l1-6h10l1 6zm1-13v-4l5-6 6 6v4z"/><path fill="#375879" d="M197 155h4v4h-4z"/>
    <path fill="#51a4bd" d="M0 201l119-4 51 5 54-4v96H0z"/><path fill="#37839f" d="M0 237l148-12 76 3v67H0z"/>
    <path d="M160 210h20m9 4h23m-67 10h18m18 28h17m3-13h15m-58 30h45m-14 13h28" fill="none" stroke="#b7e5db" stroke-width="2" stroke-linecap="round" opacity=".8"/>
    <path fill="#aa794e" d="M136 260l88 12v88H0v-67z" stroke="#5f452f" stroke-width="2"/>
    <path d="M165 276l59 11m-77 5 77 14m-123 4 123 18m-141 7 141 15m-2-73-12 34m-31-37-28 23m30 24-17 27" stroke="#795039" fill="none" stroke-width="2"/>
    <path fill="#845136" d="M0 67l158 27v184L0 330z" stroke="#473429" stroke-width="3"/><path fill="#5a3d2e" d="M121 90l37 4v184l-35 12z"/>
    <path fill="#604232" d="M10 122h114v117H10z"/><path d="M11 135h111m-111 21h112m-110 25h109m-109 25h109m-105 23h104" fill="none" stroke="#392d27" stroke-width="2" opacity=".72"/>
    <path fill="#b9804e" d="M0 109l16 2v176l-16 8zm127 1 12 3v147l-12 4z" stroke="#5c4230" stroke-width="2"/>
    <path fill="#8d5336" d="M0 62l125-2 34 14-129 14-30-9z" stroke="#573e2a" stroke-width="3"/>
    <path fill="#f9e3b1" d="M2 78l128-8 30 27-132 24-28-11z" stroke="#6a563d" stroke-width="2"/>
    <path fill="#3a7198" d="M8 77l17-1 4 44-14-6zm33-2 18-1 8 38-20 4zm35-2 17-1 11 34-19 4zm36-2 17-1 19 30-21 4z"/>
    <path fill="#2b5a80" d="M0 110l29 11 132-24v10l-132 26-29-12z" stroke="#29475e" stroke-width="1.6"/>
    <path fill="#ad7949" d="M26 14l117-1 7 8-3 44-122 2-8-11 3-34z" stroke="#51332b" stroke-width="3"/>
    <path fill="#805135" d="M26 20l115-1 3 5-2 35-116 2-4-7 3-30z" stroke="#d1a66a" stroke-width="1.4"/>
    <path d="M29 29q26-4 41 0m-42 25q25 2 51-4m38 2 20-2m-13-25 14-1" fill="none" stroke="#a47046" stroke-width="1.4"/>
    <circle cx="30" cy="39" r="1.8" fill="#efd59e"/><circle cx="136" cy="39" r="1.8" fill="#efd59e"/>
    <g transform="translate(64 21)" stroke="#fff0ce" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <circle cx="18" cy="7" r="4"/><path d="M18 11v20m-8-15h16M5 23q2 8 13 9 11-1 13-9m-30 3 4-4 4 3m18 0 4-3 4 4"/>
    </g>
    <path d="M48 14V5m73 8V4m30 91v45" fill="none" stroke="#584331" stroke-width="2.5"/>
    <circle cx="151" cy="157" r="28" fill="#fcd17d" opacity=".22"/><circle cx="151" cy="157" r="20" fill="#ffc675" opacity=".26"/>
    <path fill="#b66e43" d="M141 148l3-5h14l3 5-1 17-5 6h-9l-4-6z" stroke="#57382d" stroke-width="2"/>
    <path fill="#ffd68a" d="M145 149h12l-1 15h-10z" stroke="#855137" stroke-width="1.5"/><path d="M151 148v17m-10 4h20" fill="none" stroke="#77442e" stroke-width="2"/>
    <path fill="#ab6b42" d="M16 185h107v5H16z"/><path fill="#5d8983" d="M19 174l7-8 8 3 3 16H17z"/><path fill="#e5bd7a" d="M45 170l8-2 7 1 4 15H43z"/>
    <path fill="#af8359" d="M109 167l11-2 3 20h-17z"/><path fill="#876249" d="M20 205h100v6H20z"/>
    <path fill="#b47e4d" d="M162 270l32-7 23 12-31 8z" stroke="#694932" stroke-width="2"/>
    <path fill="#bf8e54" d="M162 270l24 13v28l-24-14z" stroke="#694932" stroke-width="2"/>
    <path fill="#8b5a3e" d="M186 283l31-8v27l-31 9z" stroke="#694932" stroke-width="2"/>
    <path d="M163 287l23 14 30-9m-27-9 24 18m-27 8 28-31" fill="none" stroke="#654737" stroke-width="1.5"/>
    <path fill="#593c2b" d="M0 258l132-30 28 11-139 44-21-13z" stroke="#473329" stroke-width="3"/>
    <path fill="#ddad6d" d="M0 248l128-28 32 14-139 37-21-10z" stroke="#684a34" stroke-width="2.5"/>
    <path d="M8 253l108-27m-95 36 118-31" fill="none" stroke="#ae7649" stroke-width="2"/>
    <path fill="#996443" d="M21 271l139-37-2 10-137 42L0 272v-11z" stroke="#62442f" stroke-width="2"/>
    <path fill="#ac7951" d="M122 303l18-8 11 7-1 35-18 11-12-8z" stroke="#684a34" stroke-width="2"/>
    <path d="M133 315v26m8-31-1 26m-13-22-1 20m-5-16 13 8 16-9" fill="none" stroke="#6c503c" stroke-width="1.5"/>
    <ellipse cx="81" cy="346" rx="44" ry="7" fill="#5c432e" opacity=".38"/>
    <g stroke="#453c36" stroke-width="2" stroke-linejoin="round">
      <path fill="#ead8b6" d="M62 206l13-7 24 2 13 11 8 25-16 8-5-9-40 2-8 7-12-9 9-21z"/>
      <path fill="#f8ebd3" d="M63 205l10-6 29 3 9 9 7 20-13 6-7-9-38 4-10 8-8-7 7-17z" stroke="none"/>
      <path fill="#c9895b" d="M73 189l1 14 9 9 14-8-1-17z"/>
      <path fill="#34597b" d="M62 209l7-3 6 21 19-1 3-23 7 4 1 34 5 27-2 33-5 30-18-1-4-30-4-10-7 40-17 1-3-36 2-34 7-24z"/>
      <path fill="#477799" d="M73 229l25-1 4 21-7 15-27-2-4-15zm13 63 11 1 5 33-10 2zm-28-25h20l-14 57-8 1z" stroke="none"/>
      <path d="M75 237h17l-1 12-8 4-8-4z" fill="#315572" stroke="#729db0" stroke-width="1.4"/>
      <circle cx="73" cy="229" r="1.8" fill="#ecc379" stroke="none"/><circle cx="96" cy="228" r="1.8" fill="#ecc379" stroke="none"/>
      <path fill="#d29366" d="M45 236l10 4-5 14 1 12-6 3-7-12 1-8zm63 1 11-3 6 11 12-6 4-6 6-1 3 6-3 7-17 14-12 1z"/>
      <path fill="#674633" d="M54 326l16 1 1 12-3 5-25-1-1-5zm33 0 15-1 10 12-2 7-24-1-2-7z"/>
      <path fill="#513c32" d="M65 159l15-8 19 4 7 12-2 20-13 14-15-2-13-12-3-12z"/>
      <path fill="#d79769" d="M68 164l12-4 18 4 4 16-4 13-10 6-11-2-10-12-3-12z"/>
      <path fill="#eeb186" d="M81 164l15 1 3 13-7 15-10-2-6-10z" stroke="none"/>
      <path fill="#664434" d="M66 177l5 8 4 2 7-2 7 2 4 6 7-6-3 10-9 6-13-4-8-8z"/>
      <path fill="#f6d8ad" d="M59 168l6-13 11-5 17 1 9 6 4 13-11-4-21 2-8 5z"/>
      <path fill="#deba88" d="M60 170l-6 12 8-1 6-10z"/>
      <path d="M74 174l5-1m10 1 5 1m-12 5-1 4 4 1m-4 8q4 2 8-2" fill="none" stroke="#694834" stroke-linecap="round" stroke-width="1.4"/>
      <circle cx="77" cy="178" r="1.2" fill="#423430" stroke="none"/><circle cx="91" cy="179" r="1.2" fill="#423430" stroke="none"/>
    </g>
    <path d="M7 315l11-5m-8 17 23-8m169-110h11m-3 5h12m-23-17h23" fill="none" stroke="#eed6a1" stroke-width="1.5" stroke-linecap="round" opacity=".74"/>`;
  return scene;
}
