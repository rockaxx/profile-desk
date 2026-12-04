const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {parseProxyList,ProfileStore,upstreamUrl} = require('../src/core.cjs');

const crypto = {
  encrypt:async value => Buffer.from(value).map(byte => byte ^ 31),
  decrypt:async value => value.map(byte => byte ^ 31).toString()
};

async function storeFor(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'profile-desk-import-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  return {root,store:new ProfileStore(root,crypto)};
}

test('parses all screenshot formats with default types, IPv6 and optional metadata', () => {
  const text = [
    '192.168.0.1:8000{First}',
    '192.168.0.1:8001:username:password{Second}',
    'socks5://192.168.0.1:8002[https://provider.test/change]{Third}',
    'http://[2001:db8:2de:0:0:0:0:e13]:8003[https://provider.test/change]{Fourth}',
    'socks5://username:password@192.168.0.1:8004[https://provider.test/change]{Fifth}'
  ].join('\r\n');
  const {entries,errors} = parseProxyList(text,'https');
  assert.deepEqual(errors,[]);
  assert.equal(entries.length,5);
  assert.equal(entries[0].profile.scheme,'https');
  assert.equal(entries[0].profile.name,'First');
  assert.equal(entries[1].profile.password,'password');
  assert.equal(entries[2].profile.changeIpUrl,'https://provider.test/change');
  assert.equal(entries[3].profile.host,'2001:db8:2de:0:0:0:0:e13');
  assert.equal(entries[4].profile.username,'username');
  assert.equal(entries[4].profile.notes,'Fifth');
});

test('preserves reserved credentials and parses IPv6 rotation endpoints', () => {
  const result = parseProxyList('socks5h://me%40org:p%3Aa%25ss%23%7B%7D@[::1]:1080[https://[::1]:8443/change?token=abc]{IPv6}');
  assert.deepEqual(result.errors,[]);
  const profile = result.entries[0].profile;
  assert.equal(profile.scheme,'socks5');
  assert.equal(profile.username,'me@org');
  assert.equal(profile.password,'p:a%ss#{}');
  assert.equal(upstreamUrl(profile),'socks5://me%40org:p%3Aa%25ss%23%7B%7D@[::1]:1080');
  assert.equal(profile.changeIpUrl,'https://[::1]:8443/change?token=abc');
  assert.equal(parseProxyList('host.test:1080:user:pass:with:colons').entries[0].profile.password,'pass:with:colons');
});

test('reports original line numbers, rejects malformed types and limits batches to 500', () => {
  const result = parseProxyList('\nproxy.test:8000\n\nssh://proxy.test:22\n[wrong]:1080\n2001:db8::1:1080\nproxy.test:0\nhttp://u:%xx@proxy.test:8080\nproxy.test:9000[ftp://provider.test/change]');
  assert.equal(result.entries.length,1);
  assert.deepEqual(result.errors.map(error => error.line),[4,5,6,7,8,9]);
  assert.throws(() => parseProxyList(''),/1 and 500/);
  assert.throws(() => parseProxyList('a'.repeat(1000001)),/1 MB/);
  assert.equal(parseProxyList(Array(500).fill('proxy.test:8000').join('\n')).entries.length,500);
  assert.throws(() => parseProxyList(Array(501).fill('proxy.test:8000').join('\n')),/1 and 500/);
});

test('imports atomically, encrypts credentials and rotation URLs, and preserves them on profile edits', async t => {
  const {root,store} = await storeFor(t);
  const input = {text:'socks5://user:PRIVATE-PASSWORD@proxy.test:1080[https://provider.test/change?key=PRIVATE-TOKEN]{Client A}',scheme:'http'};
  const preview = await store.previewProxies(input);
  assert.equal(preview.entries[0].hasPassword,true);
  assert.equal(preview.entries[0].changeIpHost,'provider.test');
  assert.doesNotMatch(JSON.stringify(preview),/PRIVATE-PASSWORD|PRIVATE-TOKEN/);
  const result = await store.importProxies(input);
  assert.equal(result.imported,1);
  const profile = result.profiles[0];
  assert.equal(profile.hasChangeIpUrl,true);
  assert.equal(profile.rotationSecret,undefined);
  assert.equal(profile.password,undefined);
  const disk = await fs.readFile(path.join(root,'profiles.json'),'utf8');
  assert.doesNotMatch(disk,/PRIVATE-PASSWORD|PRIVATE-TOKEN/);
  const loaded = await new ProfileStore(root,crypto).get(profile.id);
  assert.equal(loaded.password,'PRIVATE-PASSWORD');
  assert.equal(loaded.changeIpUrl,'https://provider.test/change?key=PRIVATE-TOKEN');
  await store.save({...profile,name:'Renamed'});
  assert.equal((await store.get(profile.id)).changeIpUrl,loaded.changeIpUrl);
  await store.save({...profile,clearChangeIpUrl:true});
  assert.equal((await store.get(profile.id)).changeIpUrl,'');
  await assert.rejects(store.importProxies({text:'valid.test:8080\ninvalid.test:99999'}),/Line 2/);
  assert.equal((await store.list()).length,1);
});

test('checks duplicates against existing profiles and concurrent imports while allowing explicit duplicates', async t => {
  const {root,store} = await storeFor(t);
  await fs.writeFile(path.join(root,'profiles.json'),JSON.stringify([{id:'legacy',name:'Legacy',scheme:'direct'}]));
  const input = {text:'socks5://user:secret@[2001:db8:0:0:0:0:0:1]:1080{A}\nsocks5://user:secret@[2001:db8::1]:1080{B}'};
  const [first,second] = await Promise.all([store.importProxies(input),store.importProxies(input)]);
  assert.equal(first.imported + second.imported,1);
  assert.equal(first.skipped + second.skipped,3);
  assert.ok((await store.previewProxies(input)).entries.every(entry => entry.skip));
  assert.equal((await store.importProxies({...input,skipDuplicates:false})).imported,2);
  assert.equal((await store.importProxies({text:'socks5://user:DIFFERENT@[2001:db8::1]:1080'})).imported,1);
});

test('an encryption failure leaves the complete existing store intact', async t => {
  const {root,store} = await storeFor(t);
  await store.save({name:'Existing',scheme:'direct'});
  const before = await fs.readFile(path.join(root,'profiles.json'),'utf8');
  const failing = new ProfileStore(root,{...crypto, encrypt:async value => {
    if (value === 'fail') throw Error('Encryption unavailable');
    return crypto.encrypt(value);
  }});
  await assert.rejects(failing.importProxies({text:'first.test:8000:u:ok\nsecond.test:8001:u:fail'}),/Encryption unavailable/);
  assert.equal(await fs.readFile(path.join(root,'profiles.json'),'utf8'),before);
});
