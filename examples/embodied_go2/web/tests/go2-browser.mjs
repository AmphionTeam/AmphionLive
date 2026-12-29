// Run after starting voice/server.py. This smoke check never requests mic access.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const port = Number(process.env.GO2_PORT);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535,
  'Set GO2_PORT to the port printed by the web server');

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? {executablePath: process.env.CHROME_PATH} : {}),
  args: ['--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({viewport: {width: 1324, height: 791}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', r => {
    if (r.status() >= 400) console.warn(r.status(), new URL(r.url()).pathname);
  });
  page.on('console', m => {
    if (m.type() === 'error') console.warn(m.text().slice(0, 180));
  });
  const sockets = [];
  page.on('websocket', socket => sockets.push(socket.url()));
  await page.goto('http://127.0.0.1:' + port);
  await page.waitForSelector('#go2-voice, #startup-error', {timeout: 120000});
  assert.equal(
    await page.locator('#startup-error').count(),
    0,
    (await page.locator('#startup-error').allTextContents()).join(' ') || errors.join('\n')
  );
  assert.equal(new URL(page.url()).searchParams.get('bridge'), 'off');
  assert.equal(new URL(page.url()).searchParams.get('environment'), 'scenesmith_house_186');
  assert.equal(await page.locator('#go2-voice select').inputValue(), 'default');
  assert.equal(await page.locator('#go2-voice [data-k=mic]').innerText(), '开启麦克风');
  assert.ok(await page.locator('canvas').count());
  const pose = await page.evaluate(() => window.go2.state().pose);
  assert.ok(pose.length === 3 && pose.every(Number.isFinite));
  await page.locator('#go2-voice [data-k=stop]').click();
  assert.equal(await page.locator('#go2-voice [data-k=action]').innerText(), '已下发停止');
  assert.deepEqual(sockets, []);
  assert.deepEqual(errors, []);
  console.log('House 186, Go2 pose, voice controls and local stop OK', pose);
} finally {
  await browser.close();
}
