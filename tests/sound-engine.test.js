const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SoundEngine = require('../public/sound-engine.js');

class FakeAudio {
  constructor() {
    this.listeners = new Map();
    this.playCount = 0;
    this.src = '';
    this.volume = 1;
    this.currentTime = 0;
    this.paused = true;
    this.playError = null;
  }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
  }
  removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler); }
  setAttribute() {}
  load() {}
  pause() { this.paused = true; }
  play() {
    this.playCount++;
    this.paused = false;
    return this.playError ? Promise.reject(this.playError) : Promise.resolve();
  }
  emit(type, value) {
    for (const handler of Array.from(this.listeners.get(type) || [])) handler(value || { type });
  }
}

async function run() {
  let audio;
  const engine = new SoundEngine({
    AudioCtor: class extends FakeAudio { constructor() { super(); audio = this; } },
    baseUrl: 'https://granilert.example/',
  });
  const sample = engine.sample('alerta_inminente', 1, 5000);
  await Promise.resolve();
  assert.equal(audio.src, 'https://granilert.example/sounds/alerta_inminente.wav');
  assert.equal(audio.volume, 1);
  assert.equal(audio.playCount, 1);
  audio.emit('ended');
  assert.equal(await sample, true);
  assert.equal(engine.state, 'ready');

  let loopAudio;
  const looping = new SoundEngine({
    AudioCtor: class extends FakeAudio { constructor() { super(); loopAudio = this; } },
    baseUrl: 'https://granilert.example/',
  });
  const loopPromise = looping.start({ sound: 'sirena', volume: 0.8, repeat: true });
  await Promise.resolve();
  assert.equal(loopAudio.volume, 0.8);
  loopAudio.emit('ended');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(loopAudio.playCount, 2);
  looping.stop();
  await loopPromise;
  assert.equal(looping.running, false);
  assert.equal(loopAudio.paused, true);

  let blockedAudio;
  const blocked = new SoundEngine({
    AudioCtor: class extends FakeAudio { constructor() { super(); blockedAudio = this; } },
    baseUrl: 'https://granilert.example/',
  });
  blockedAudio.playError = new Error('NotAllowedError');
  await assert.rejects(blocked.sample('alerta_inminente', 1, 1000), /NotAllowedError/);
  assert.equal(blocked.state, 'blocked');

  const testPage = fs.readFileSync(path.join(__dirname, '../public/probar.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const localHandler = testPage.match(/function fireLocal\(\) \{[\s\S]*?\n\}/);
  assert.ok(localHandler, 'the local-only test handler must exist');
  assert.doesNotMatch(localHandler[0], /fetch\s*\(|\/api\/test-alert/);
  assert.match(testPage, /id="fireLocal"[^>]*>[^<]*SOLO AQUÍ/);
  assert.match(testPage, /\$\('fire'\)\.onclick = sendRemote/);
  assert.match(testPage, /<script src="sound-engine\.js"><\/script>/);
  assert.match(appJs, /if \(isNative\) return startNativeSound\(/);
  assert.match(appJs, /return soundEngine\.start\(/);

  console.log('sound-engine.test.js: OK');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
