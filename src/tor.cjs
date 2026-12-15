const fs = require('node:fs/promises');
const path = require('node:path');
const {constants} = require('node:fs');

function torPaths(target, platform = process.platform) {
  const mac = platform === 'darwin';
  const browser = mac ? path.join(target, 'Contents', 'MacOS', 'firefox') : target;
  const assets = path.join(mac ? path.join(target, 'Contents', 'Resources') : path.dirname(target), 'TorBrowser', 'Tor');
  const binary = mac ? path.join(path.dirname(browser), 'Tor', 'tor') : path.join(assets, 'tor.exe');
  return {browser, assets, binary};
}

function torCandidates(platform, env, home, desktop) {
  if (platform === 'darwin') {
    return ['/Applications', path.join(home, 'Applications')].map(root => path.join(root, 'Tor Browser.app'));
  }
  if (platform !== 'win32') return [];
  return [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Profile Desk'),
    desktop, path.join(desktop, 'apps'), home, env.ProgramFiles,
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')
  ].filter(Boolean).map(root => path.join(root, 'Tor Browser', 'Browser', 'firefox.exe'));
}

async function findTor(platform, candidates) {
  for (const target of candidates) {
    const mac = platform === 'darwin';
    const root = mac ? path.join(target, 'Contents', 'Resources') : path.dirname(target);
    try {
      const metadata = await fs.readFile(path.join(root, 'application.ini'), 'utf8');
      if (!/^Vendor=Tor Project$/m.test(metadata) || !/^CodeName=Tor Browser$/m.test(metadata)) continue;
      if (mac) {
        const {browser, binary, assets} = torPaths(target, platform);
        for (const file of [browser, binary, path.join(assets, 'geoip'), path.join(assets, 'geoip6')]) {
          if (!(await fs.stat(file)).isFile()) throw Object.assign(Error('Incomplete Tor installation.'), {code:'ENOENT'});
          await fs.access(file, file === browser || file === binary ? constants.X_OK : constants.R_OK);
        }
        return target;
      } else if (platform === 'win32' && (await fs.stat(target)).isFile() &&
          (await fs.stat(path.join(root, 'TorBrowser', 'Tor', 'tor.exe'))).isFile()) {
        return target;
      }
    } catch (error) {
      if (!['ENOTDIR','ENOENT','EACCES','EPERM'].includes(error.code)) throw error;
    }
  }
  return null;
}

function requireChromeProfile(profile) {
  if (profile.scheme === 'tor') throw Error('Use Open to launch Tor Browser, Brave or Chrome over Tor.');
  return profile;
}

module.exports = {torCandidates, findTor, requireChromeProfile, torPaths};
