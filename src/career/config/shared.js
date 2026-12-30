// 配置领域表的公共构造函数：每行统一带 id/value/unit/range/sourceType/sourceNote/domain。
export function defineRows(domain, rows) {
  return Object.freeze(rows.map(([id, value, unit, min, max, step, sourceNote]) => Object.freeze({
    id,
    domain,
    value,
    unit,
    range: Object.freeze({ min, max, step }),
    sourceType: '明确假设',
    sourceNote,
  })));
}
