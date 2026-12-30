export async function openClassicMenu(page, press = selector => page.click(selector)) {
  if (await page.$eval('#menu-classic', menu => !menu.open)) await press('#menu-classic-toggle');
}

export async function startClassicMode(page, selector = '#menu-free', press = target => page.click(target)) {
  await openClassicMenu(page, press);
  await press(selector);
}
