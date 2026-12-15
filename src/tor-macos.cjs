const path = require('node:path');
const fs = require('node:fs/promises');
const {createWriteStream} = require('node:fs');
const {createHash} = require('node:crypto');
const {pipeline} = require('node:stream/promises');
const {fetch} = require('undici');
const {promisify} = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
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
  async function fetchFile(url, timeout = 20000) {
    const response = await get(url, {redirect:'error', signal:AbortSignal.timeout(timeout)});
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
  const response = await fetchFile(release.url, 600000);
  const size = Number(response.headers.get('content-length'));
  const hash = createHash('sha256');
  let received = 0;
  let last = -1;
  async function* chunks() {
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > 600 * 1024 * 1024) throw Error('Unexpected Tor Browser download size.');
      hash.update(chunk);
      const percent = Math.floor(received * 100 / size);
      if (size > 0 && percent > last) {
        progress('Downloading Tor Browser · ' + percent + '%');
        last = percent;
      }
      yield chunk;
      if (size > 0 && received === size) return;
    }
  }
  await pipeline(chunks(), createWriteStream(image, {flags:'wx', mode:0o600}));
  if (hash.digest('hex') !== checksum) throw Error('Tor Browser checksum mismatch. Installation stopped.');
}

async function installMacTor(home, progress, {download = downloadTor, run = execFile} = {}) {
  const applications = path.join(home, 'Applications');
  const destination = path.join(applications, bundle);
  await fs.mkdir(applications, {recursive:true});
  const existing = await fs.lstat(destination).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    if (await findTor('darwin', [destination])) return destination;
    throw Error('An incomplete ~/Applications/Tor Browser.app already exists. Repair it before retrying.');
  }
  const work = await fs.mkdtemp(path.join(applications, '.profile-desk-tor-'));
  const image = path.join(work, 'tor.dmg');
  const mount = path.join(work, 'volume');
  const staged = path.join(work, bundle);
  const options = {timeout:120000};
  let mounted = false;
  try {
    await download(image, progress);
    progress('Mounting Tor Browser…');
    await fs.mkdir(mount);
    await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image], options);
    mounted = true;
    try {
      await run('/usr/bin/ditto', [path.join(mount, bundle), staged], options);
    } finally {
      await run('/usr/bin/hdiutil', ['detach', mount], options);
      mounted = false;
    }
    progress('Checking Tor Project signature and macOS approval…');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, staged], options);
    await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', staged], options);
    if (!await findTor('darwin', [staged])) throw Error('Downloaded Tor Browser is incomplete.');
    await fs.rename(staged, destination);
    return destination;
  } finally {
    // Never descend into a disk image that could still be attached.
    if (!mounted) await fs.rm(work, {recursive:true, force:true});
  }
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
