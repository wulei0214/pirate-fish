// 原创低多边形 UI 图标：只为补给显示，不导入概念图或外部资产。
const shapes = {
  fuel: '<path fill="#eeaa4f" d="M18 20l22-7 11 8-21 8z"/><path fill="#a45029" d="M30 29l21-8v31l-21 7z"/><path fill="#dc7736" d="M18 20l12 9v30l-12-8z"/><path fill="#26383a" d="M25 17l11-4 5 4-4 2-3-2-7 3z"/><path fill="#ffd185" d="M35 36l12-4v12l-12 4z"/><path fill="#ad5b2e" d="M39 36l4-1v9l-4 1zm-3 5l10-3v3l-10 3z"/>',
  food: '<path fill="#bd713d" d="M11 37l9-16 18-7 16 7 5 15-13 16-26 5-10-9z"/><path fill="#e7a159" d="M13 36l8-15 17-7 16 7 4 14-16 11-22 5z"/><path fill="#f4c479" d="M19 23l27 12 6-4-26-12zm10-7l26 12 1-5-19-9z"/><path fill="#925331" d="M10 48l10 9 26-5 13-16-17 10-22 5z"/>',
  water: '<path fill="#a8eadf" d="M25 13l15-3 4 6-15 5z"/><path fill="#85d5d1" d="M29 21l15-5 6 9 5 24-21 10-18-10 4-24z"/><path fill="#438ca4" d="M34 37l18-9 3 21-21 10z"/><path fill="#5abac7" d="M18 37l16 0v22l-18-10z"/><path fill="#e0faf0" d="M22 27l5-4-2 22-5-2z"/><path fill="#e0be78" d="M25 10l16-4 2 8-15 5z"/>',
  ice: '<path fill="#d6f7f4" d="M14 23l24-10 18 11-24 11z"/><path fill="#6ec9da" d="M32 35l24-11v24l-24 11z"/><path fill="#98e2e6" d="M14 23l18 12v24L14 46z"/><path fill="#fbfff5" d="M19 24l19-8 10 6-17 8z"/><path fill="#46a5bf" d="M40 38l10-5-3 13-8 6z"/>',
  bait: '<path fill="#dab77c" d="M19 17l8-5 19 3 6 12-2 23-12 8-23-4-4-19z"/><path fill="#a1754e" d="M43 22l9 5-2 23-12 8 2-27z"/><path fill="#e4c590" d="M19 17l7 5 17 0-3 9-6 4-23 0z"/><path fill="#7f603f" d="M20 18l24 4-3 4-24-4z"/><path fill="#673c30" d="M20 38l15-2-2 12-14 1z"/><path fill="#e5ad7f" d="M22 44l4-4 5 1 2-2-1 5-5-1z"/>',
  medicine: '<path fill="#e6d3ac" d="M12 26l27-12 18 12-27 12z"/><path fill="#a6825f" d="M30 38l27-12v23l-27 12z"/><path fill="#c6a078" d="M12 26l18 12v23L12 48z"/><path fill="#39464a" d="M25 19v-6l12-5 7 5v4l-5 2v-4l-9 3v3z"/><path fill="#f0dfbd" d="M35 40l16-7v13l-16 7z"/><path fill="#a34e43" d="M41 39l4-2v11l-4 2zm-4 5l12-5v4l-12 5z"/>',
  parts: '<path fill="#ad754a" d="M12 38l32-15 13 9-32 15z"/><path fill="#744d37" d="M25 47l32-15v10L25 58z"/><path fill="#97603f" d="M12 38l13 9v11l-13-9z"/><path fill="#dc9f62" d="M10 31l33-15 14 9-33 15z"/><path fill="#ac7148" d="M24 40l33-15v6L24 47z"/><path fill="#bd8452" d="M10 31l14 9v7L10 37z"/><path fill="#9badaa" d="M34 27l8-12-1-4 6-6 5 2-4 4 2 3 6-3-1 6-5 4-5-1-8 13z"/>',
};

export function supplyIcon(key) {
  const model = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  model.setAttribute('viewBox', '0 0 68 68');
  model.setAttribute('aria-hidden', 'true');
  model.setAttribute('focusable', 'false');
  model.setAttribute('class', 'supply-icon');
  model.innerHTML = `<ellipse cx="35" cy="58" rx="23" ry="5" fill="#061a20" opacity=".45"/>${Object.hasOwn(shapes, key) ? shapes[key] : ''}`;
  return model;
}
