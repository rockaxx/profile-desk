const {createWriteStream} = require('node:fs');
const {createHash} = require('node:crypto');
const {pipeline} = require('node:stream/promises');
const {fetch} = require('undici');
const {installMacBundle} = require('./mac-install.cjs');
const {findTor} = require('./tor.cjs');

const manifest = 'https://aus1.torproject.org/torbrowser/update_3/release/downloads.json';
const bundle = 'Tor Browser.app';
const requirement = 'anchor apple generic and identifier "org.torproject.torbrowser" and certificate leaf[subject.OU] = "MADPSAYN6T"';

function releaseInfo(data) {
  const version = data?.version;
  if (typeof version !== 'string' || !/^\d+\.\d+(?:\.\d+){0,2}$/.test(version)) throw Error('Invalid Tor release version.');
  const base = 'https://dist.torproject.org/torbrowser/' + version + '/';
  const file = 'tor-browser-macos-' + version + '.dmg';
  if (data.downloads?.macos?.ALL?.binary !== base + file) throw Error('Unrecognized Tor download URL.');
  return {file, url:base + file, sums:base + 'sha256sums-signed-build.txt'};
}

async function downloadTor(image, progress, get = fetch) {
  async function fetchFile(url, timeout = 20000, headers) {
    const response = await get(url, {redirect:'error', signal:AbortSignal.timeout(timeout), headers});
    if (!response.ok) throw Error('Tor download failed (HTTP ' + response.status + ').');
    return response;
  }
  progress('Checking the stable Tor Browser release…');
  const release = releaseInfo(await (await fetchFile(manifest)).json());
  const sums = await (await fetchFile(release.sums)).text();
  const checksum = sums.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .find(([,name]) => name === release.file)?.[0];
  if (!/^[a-f0-9]{64}$/.test(checksum ?? '')) throw Error('Tor Browser checksum unavailable.');
  progress('Downloading Tor Browser…');
  let response = await fetchFile(release.url, 600000);
  const size = Number(response.headers.get('content-length'));
  const limit = 600 * 1024 * 1024;
  if (size > limit) {
    await response.body?.cancel();
    throw Error('Unexpected Tor Browser download size.');
  }
  const hash = createHash('sha256');
  let received = 0;
  let last = -1;
  async function* chunks() {
    for (let attempt = 0; ; attempt++) {
      const offset = received;
      try {
        for await (const chunk of response.body) {
          received += chunk.length;
          if (received > (size || limit)) throw Error('Unexpected Tor Browser download size.');
          hash.update(chunk);
          const percent = Math.floor(received * 100 / size);
          if (size > 0 && percent > last) {
            progress('Downloading Tor Browser · ' + percent + '%');
            last = percent;
          }
          yield chunk;
        }
      } catch (error) {
        if (!size || received <= offset || received >= size || attempt >= 2) throw error;
      }
      if (!size || received === size) return;
      if (received === offset || attempt >= 2) throw Error('Tor Browser download interrupted. Retry setup.');
      progress('Resuming Tor Browser download…');
      response = await fetchFile(release.url, 600000, {Range:'bytes=' + received + '-'});
      if (response.status !== 206 || response.headers.get('content-range') !==
          'bytes ' + received + '-' + (size - 1) + '/' + size) {
        await response.body?.cancel();
        throw Error('Tor Browser download could not resume. Retry setup.');
      }
    }
  }
  await pipeline(chunks(), createWriteStream(image, {flags:'wx', mode:0o600}));
  if (hash.digest('hex') !== checksum) throw Error('Tor Browser checksum mismatch. Installation stopped.');
}

function installMacTor(home, progress, {download = downloadTor, run} = {}) {
  return installMacBundle({home, progress, download, run, bundle, requirement,
    validate:target => findTor('darwin', [target])});
}

function createTorSetup({platform, home, find, update, install = installMacTor}) {
  let pending;
  async function ensure() {
    if (pending) return pending;
    const existing = await find();
    if (existing) {
      if (platform === 'darwin') update(null);
      return existing;
    }
    if (platform !== 'darwin') throw Error('Tor Browser not found. Install it on the Desktop, then retry.');
    if (!pending) {
      let phase = 'Preparing Tor Browser…';
      const progress = message => {
        phase = message;
        update({running:true, message});
      };
      pending = install(home, progress).then(target => {
        update(null);
        return target;
      }).catch(error => {
        const message = (error.code || error.name === 'TypeError' ? phase + ' Failed.' : error.message) +
          ' Retry with Test connection or install Tor Browser manually in Applications.';
        update({running:false, message});
        throw Error(message);
      }).finally(() => { pending = undefined; });
    }
    return pending;
  }
  return ensure;
}

module.exports = {createTorSetup, installMacTor, downloadTor, releaseInfo};
