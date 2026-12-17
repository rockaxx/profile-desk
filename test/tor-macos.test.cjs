const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {createHash} = require('node:crypto');
const {downloadTor, releaseInfo, createTorSetup, installMacTor} = require('../src/tor-macos.cjs');
const {torPaths} = require('../src/tor.cjs');
const {daemonArgs} = require('../src/tor-session.cjs');

test('real macOS Tor installation and US configuration', {
  skip: process.platform !== 'darwin' || process.env.PROFILE_DESK_TEST_MAC_TOR !== '1',
  timeout: 900000
}, async t => {
  const home = await homeDir(t);
  const image = process.env.PROFILE_DESK_TEST_TOR_DMG;
  const download = image ? (target,progress) => downloadTor(target,progress,async (url,options) => {
    if (!url.endsWith('.dmg')) return fetch(url,options);
    const stream = require('node:fs').createReadStream(image);
    return new Response(require('node:stream').Readable.toWeb(stream));
  }) : downloadTor;
  const installation = await installMacTor(home, () => {}, {download});
  const {binary, assets} = torPaths(installation);
  const dir = path.join(home, 'network');
  await fs.mkdir(dir, {mode:0o700});
  await fs.writeFile(path.join(dir, 'torrc'), '');
  const execute = require('node:util').promisify(require('node:child_process').execFile);
  await execute(binary, ['--verify-config', ...daemonArgs(assets, dir, 'us')], {timeout:30000});
});

async function homeDir(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tor-mac-test-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  return root;
}

const file = 'tor-browser-macos-16.0.4.dmg';
const binary = 'https://dist.torproject.org/torbrowser/16.0.4/' + file;
const manifest = {version:'16.0.4', downloads:{macos:{ALL:{binary}}}};

test('macOS installer checks Tor Project URLs and SHA-256 before mounting', async t => {
  const home = await homeDir(t);
  const bytes = 'universal test image';
  let checksum = createHash('sha256').update(bytes).digest('hex');
  const get = async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url.endsWith('downloads.json')) return Response.json(manifest);
    if (url.endsWith('.txt')) return new Response(checksum + '  ' + file + '\n');
    assert.equal(url, binary);
    return new Response(bytes, {headers:{'content-length':String(bytes.length)}});
  };
  const progress = [];
  const image = path.join(home, 'ok.dmg');
  await downloadTor(image, line => progress.push(line), get);
  assert.equal(await fs.readFile(image,'utf8'), bytes);
  assert.match(progress.at(-1), /100%/);
  checksum = 'a'.repeat(64);
  await assert.rejects(downloadTor(path.join(home,'bad.dmg'), () => {}, get), /checksum mismatch/);
  assert.throws(() => releaseInfo({...manifest, version:'../other'}), /Invalid/);
  assert.throws(() => releaseInfo({...manifest, downloads:{macos:{ALL:{binary:binary+'.other'}}}}), /Unrecognized/);
});

test('Tor installer resumes truncated responses and verifies the entire file before mounting', async t => {
  const home = await homeDir(t);
  const contents = 'sample-image';
  const digest = createHash('sha256').update(contents).digest('hex');
  const get = async (url, options) => {
    if (url.endsWith('downloads.json')) return Response.json(manifest);
    if (url.endsWith('.txt')) return new Response(digest + '  ' + file);
    if (options.headers?.Range === 'bytes=6-') {
      return new Response(contents.slice(6),{status:206,headers:{'content-range':'bytes 6-11/12','content-length':'6'}});
    }
    return new Response(contents.slice(0,6),{headers:{'content-length':'12'}});
  };
  const target = path.join(home,'partial.dmg');
  await downloadTor(target,()=>{},get);
  assert.equal(await fs.readFile(target,'utf8'),contents);
});

test('macOS setup shares concurrent requests and retries after failure, Windows never downloads', async () => {
  let calls = 0;
  let existing = null;
  const config = {
    platform:'darwin', find:async () => existing, update:() => {},
    install:async () => {
      if (++calls === 1) throw Error('Offline');
      return existing = '/Users/example/Applications/Tor Browser.app';
    }
  };
  const ensure = createTorSetup(config);
  const failed = await Promise.allSettled([ensure(), ensure()]);
  assert.ok(failed.every(r => r.status === 'rejected' && /Offline/.test(r.reason.message)));
  assert.equal(calls, 1);
  const installed = await ensure();
  assert.equal(await ensure(), installed);
  assert.equal(calls, 2);
  existing = null;
  await assert.rejects(createTorSetup({...config,platform:'win32'})(), /not found/);
  assert.equal(calls, 2);
});

test('macOS stages a complete app and checks signature and Gatekeeper before publishing', async t => {
  const home = await homeDir(t);
  const apps = path.join(home,'Applications');
  const dest = path.join(apps, 'Tor Browser.app');
  let reject = 'codesign';
  const actions = [];
  const run = async (exe, args) => {
    const name = path.basename(exe);
    actions.push(name === 'hdiutil' ? args[0] : name);
    if (name === 'codesign') assert.match(args.join(' '), /org.torproject.torbrowser.*MADPSAYN6T/);
    if (name === reject) throw Error('Denied');
    if (name !== 'ditto') return;
    const {assets, browser, binary} = torPaths(args.at(-1), 'darwin');
    for (const file of [browser, binary, path.join(assets,'geoip'), path.join(assets,'geoip6')]) {
      await fs.mkdir(path.dirname(file), {recursive:true});
      await fs.writeFile(file,'test',{mode:0o755});
    }
    await fs.writeFile(path.join(args.at(-1),'Contents','Resources','application.ini'),
      'Vendor=Tor Project\nCodeName=Tor Browser\n');
  };
  const install = () => installMacTor(home, () => {}, {download:async () => {}, run});
  for (reject of ['ditto','codesign','spctl']) {
    await assert.rejects(install(), /Denied/);
    assert.deepEqual(await fs.readdir(apps), []);
    assert.ok(actions.includes('detach'));
    actions.length = 0;
  }
  reject = null;
  assert.equal(await install(), dest);
  assert.deepEqual(actions,['attach','ditto','detach','codesign','spctl']);
  assert.deepEqual(await fs.readdir(apps), ['Tor Browser.app']);
  assert.equal(await install(), dest);
  assert.equal(actions.length, 5);
  await fs.unlink(torPaths(dest, 'darwin').binary);
  await assert.rejects(install(), /incomplete/);
  assert.ok((await fs.stat(dest)).isDirectory());
});
