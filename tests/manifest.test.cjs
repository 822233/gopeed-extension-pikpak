const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../manifest.json');

test('onStart matches the opaque PikPak pending URL without requiring labels', () => {
  const script = manifest.scripts.find(item => item.event === 'onStart');
  assert.ok(script, 'onStart script exists');
  assert.deepEqual(script.match.urls, ['*://pikpak-pending.invalid/*']);
  assert.equal(Object.prototype.hasOwnProperty.call(script.match, 'labels'), false);
});

test('onDone remains scoped to extension-owned PikPak tasks', () => {
  const script = manifest.scripts.find(item => item.event === 'onDone');
  assert.ok(script, 'onDone script exists');
  assert.deepEqual(script.match.labels, ['pikpak-share-file']);
});

test('onError refresh handler is scoped to PikPak share tasks', () => {
  const script = manifest.scripts.find(item => item.event === 'onError');
  assert.ok(script, 'onError script exists');
  assert.deepEqual(script.match.labels, ['pikpak-share-file']);
  assert.equal(script.entry, 'index.js');
});
