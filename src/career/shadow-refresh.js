export function createShadowRefresh() {
  let lastRegion;
  let lastHour;
  let next = true;
  return (region, hour) => {
    const refresh = next || region !== lastRegion || hour !== lastHour;
    lastRegion = region;
    lastHour = hour;
    next = !refresh;
    return refresh;
  };
}
