const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {ProfileStore, parseProxyList, buildChromeArgs} = require('../src/core.cjs');
const {daemonArgs, torPaths, browserOptions, control} = require('../src/tor-session.cjs');
const net = require('node:net');
const {torCandidates, findTor, requireChromeProfile} = require('../src/tor.cjs');

async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-tor-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  return root;
}

test('Tor profiles keep independent browser and region settings without proxy secrets', async t => {
  const root = await temporary(t);
  const store = new ProfileStore(root, {});
  const tor = await store.save({scheme:'tor', name:' Work ', notes:' Private ', host:'proxy.test',
    username:'user', password:'unused', changeIpUrl:'https://example.test/', startupUrls:'https://example.test/'});
  assert.equal(tor.name, 'Work');
  assert.equal(tor.notes, 'Private');
  assert.equal(tor.host, '');
  assert.equal(tor.hasPassword, false);
  assert.equal(tor.hasChangeIpUrl, false);
  assert.deepEqual(tor.startupUrls, []);
  assert.throws(() => requireChromeProfile(tor), /Tor Browser/);
  assert.equal((await store.get(tor.id)).scheme, 'tor');
  const switchedDirect = await store.save({...tor, scheme:'direct'});
  assert.equal(switchedDirect.scheme, 'direct');
  assert.equal(switchedDirect.torBrowser, undefined);
  assert.equal(switchedDirect.torExit, undefined);
  const restoredTor = await store.save({...switchedDirect, scheme:'tor', torBrowser:tor.torBrowser, torExit:tor.torExit});
  assert.equal(restoredTor.scheme, 'tor');
  assert.equal(restoredTor.torBrowser, 'tor');
  assert.equal(restoredTor.torExit, 'any');
  const second = await store.save({name:'US', scheme:'tor', torBrowser:'chrome', torExit:'us'});
  assert.notEqual(tor.id, second.id);
  assert.equal((await store.get(second.id)).torExit, 'us');
  assert.equal((await store.get(second.id)).torBrowser, 'chrome');
  await assert.rejects(store.save({...second, torBrowser:'firefox'}), /Choose/);
  await assert.rejects(store.save({...second, torExit:'invalid'}), /exit region/);
  await store.remove(second.id);
  const chrome = await store.save({name:'Other', scheme:'direct', notes:'Keep note'});
  assert.equal(requireChromeProfile(chrome), chrome);
  const switchedTor = await store.save({...chrome, scheme:'tor', host:'proxy.test', username:'user'});
  assert.equal(switchedTor.scheme, 'tor');
  assert.equal(switchedTor.host, '');
  assert.equal(switchedTor.notes, 'Keep note');
  const switchedBack = await store.save({...switchedTor, scheme:'direct'});
  assert.equal(switchedBack.scheme, 'direct');
  await store.save({...tor, name:'New name'});
  assert.equal((await store.get(tor.id)).name, 'New name');
  await store.remove(tor.id);
  assert.deepEqual(await store.list(), [switchedBack]);
  assert.equal(parseProxyList('tor://example.test:8080').errors.length, 1);
});

test('Windows lookup skips regular Firefox and incomplete portable installations', async t => {
  const root = await temporary(t);
  const candidates = torCandidates('win32', {LOCALAPPDATA:root}, root, path.join(root, 'Desktop'));
  const [ordinary, browser] = candidates;
  for (const file of [ordinary, browser]) {
    const dir = path.dirname(file);
    await fs.mkdir(path.join(dir, 'TorBrowser', 'Tor'), {recursive:true});
    await fs.writeFile(file, '');
    await fs.writeFile(path.join(dir, 'application.ini'), file === ordinary
      ? 'Vendor=Mozilla\r\nCodeName=Firefox' : 'Vendor=Tor Project\r\nCodeName=Tor Browser\r\n');
  }
  await fs.writeFile(path.join(path.dirname(ordinary), 'TorBrowser', 'Tor', 'tor.exe'), '');
  assert.equal(await findTor('win32', candidates), null);
  await fs.writeFile(path.join(path.dirname(browser), 'TorBrowser', 'Tor', 'tor.exe'), '');
  assert.equal(await findTor('win32', candidates), browser);
});

test('macOS resolves the Tor Browser application bundle', async t => {
  const home = await temporary(t);
  const [, bundle] = torCandidates('darwin', {}, home);
  const dir = path.join(bundle, 'Contents', 'Resources');
  await fs.mkdir(dir, {recursive:true});
  await fs.writeFile(path.join(dir, 'application.ini'), 'Vendor=Tor Project\nCodeName=Tor Browser\n');
  assert.equal(await findTor('darwin', [bundle]), null);
  const {browser, binary, assets} = torPaths(bundle, 'darwin');
  for (const file of [browser, binary, path.join(assets, 'geoip'), path.join(assets, 'geoip6')]) {
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file, 'fixture', {mode:0o755});
  }
  assert.equal(await findTor('darwin', [bundle]), bundle);
});

test('Tor launches stay local, authenticated and isolated from regular Chrome', () => {
  const {assets, binary} = torPaths('Tor Browser.app', 'darwin');
  assert.equal(binary, path.join('Tor Browser.app','Contents','MacOS','Tor','tor'));
  const args = daemonArgs(assets, 'private', 'us');
  assert.equal(args[args.indexOf('--ExitNodes') + 1], '{us}');
  assert.equal(args[args.indexOf('--CookieAuthentication') + 1], '1');
  assert.ok(!daemonArgs(assets, 'private', 'any').includes('--ExitNodes'));
  assert.throws(() => daemonArgs(assets, 'private', 'bad'), /Unknown/);
  const [,flags,{env}] = browserOptions('firefox.exe','unique',{socks:9300,control:9301},'cookie','win32');
  assert.ok(flags.includes('-no-remote'));
  assert.equal(flags[flags.indexOf('-profile')+1], 'unique');
  assert.equal(env.TOR_SOCKS_HOST, '127.0.0.1');
  assert.equal(env.TOR_SOCKS_PORT, '9300');
  assert.equal(env.TOR_CONTROL_PORT, '9301');
  assert.equal(env.TOR_CONTROL_COOKIE_AUTH_FILE, 'cookie');
  assert.equal(env.TOR_SKIP_LAUNCH, '1');
  assert.throws(() => buildChromeArgs('profile', null, {scheme:'tor'}), /gateway/);
  const chrome = buildChromeArgs('profile','http://127.0.0.1:1234',{scheme:'tor'});
  assert.ok(chrome.includes('--proxy-server=http://127.0.0.1:1234'));
  assert.ok(chrome.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(chrome.includes('--disable-quic'));
  assert.ok(!chrome.includes('--no-proxy-server'));
});

test('Tor rotation waits for actual NEWNYM, including delayed and split events', async t => {
  const server = net.createServer(socket => {
    let input = '';
    socket.on('data', chunk => {
      input += chunk;
      if (!input.endsWith('SIGNAL NEWNYM\r\n')) return;
      if (input.startsWith('AUTHENTICATE ab\r\n')) return socket.end('515 Bad authentication\r\n');
      assert.equal(input, 'AUTHENTICATE aa\r\nSETEVENTS SIGNAL\r\nSIGNAL NEWNYM\r\n');
      socket.write('250 OK\r\n250 OK\r\n250 OK\r\n650 SIGNAL NEW');
      setTimeout(() => socket.end('NYM\r\n'), 30);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  await assert.rejects(control(port, 'ab', 'SIGNAL NEWNYM'), /515/);
  await control(port, 'aa', 'SIGNAL NEWNYM');
});
