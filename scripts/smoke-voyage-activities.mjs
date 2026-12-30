import { startClassicMode } from './smoke-classic-menu.mjs';

export async function openVoyageActivities(page, press) {
  await startClassicMode(page, '#menu-free', press);
  await page.waitForSelector('#pause-button', { visible: true });
  await page.click('#pause-button');
  await page.click('#voyage-activities > summary');
}

export async function startVoyageActivity(page, name, press = selector => page.click(selector)) {
  await openVoyageActivities(page, press);
  await press(`#menu-${name}`);
}
