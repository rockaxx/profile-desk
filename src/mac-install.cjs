const path = require('node:path');
const fs = require('node:fs/promises');
const execFile = require('node:util').promisify(require('node:child_process').execFile);

async function installMacBundle({home, bundle, requirement, validate, download, progress, run = execFile}) {
  const applications = path.join(home, 'Applications');
  const destination = path.join(applications, bundle);
  await fs.mkdir(applications, {recursive:true});
  async function exists() {
    try { await fs.lstat(destination); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  if (await exists()) {
    if (await validate(destination)) return destination;
    throw Error('An incomplete ~/Applications/' + bundle + ' already exists. Repair it before retrying.');
  }
  const work = await fs.mkdtemp(path.join(applications, '.profile-desk-install-'));
  const image = path.join(work, 'installer.dmg');
  const mount = path.join(work, 'volume');
  const staged = path.join(work, bundle);
  const options = {timeout:180000};
  let mounted = false;
  try {
    await download(image, progress);
    progress('Mounting ' + bundle + '…');
    await fs.mkdir(mount);
    await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image], options);
    mounted = true;
    try {
      // Finder metadata on vendor images can invalidate strict nested signatures.
      await run('/usr/bin/ditto', ['--norsrc', '--qtn', path.join(mount, bundle), staged], options);
    } finally {
      await run('/usr/bin/hdiutil', ['detach', mount], options);
      mounted = false;
    }
    progress('Checking ' + bundle + ' signature and macOS approval…');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, staged], options);
    await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', staged], options);
    if (!await validate(staged)) throw Error('Downloaded ' + bundle + ' is incomplete.');
    if (await exists()) throw Error(bundle + ' appeared during setup. Retry Open.');
    await fs.rename(staged, destination);
    return destination;
  } finally {
    if (!mounted) await fs.rm(work, {recursive:true, force:true});
  }
}

module.exports = {installMacBundle};
