const path = require('node:path');
const fs = require('node:fs/promises');
const {X_OK} = require('node:fs').constants;
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const {installMacBundle} = require('./mac-install.cjs');
const {chromeCandidates} = require('./core.cjs');

const browsers = {
  chromium: {name:'Chromium', windows:['Chromium','Application','chrome.exe']},
  edge: {name:'Microsoft Edge', windows:['Microsoft','Edge','Application','msedge.exe']},
  brave: {
    windows:['BraveSoftware','Brave-Browser','Application','brave.exe'],
    name:'Brave Browser', id:'com.brave.Browser', team:'KL8N8XSYF4', winget:'Brave.Brave',
    url:'https://github.com/brave/brave-browser/releases/latest/download/Brave-Browser-universal.dmg'
  },
  chrome: {
    name:'Google Chrome', id:'com.google.Chrome', team:'EQHXZ8M8AV', winget:'Google.Chrome',
    url:'https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg'
  }
};

function browserSpec(key) {
  if (typeof key !== 'string' || !Object.hasOwn(browsers, key)) throw Error('Choose a supported browser.');
  return browsers[key];
}

function candidates(key, platform, env, home) {
  const {name, windows} = browserSpec(key);
  if (key === 'chrome') return chromeCandidates(platform, env, home);
  if (platform === 'darwin') {
    return ['/Applications', path.posix.join(home, 'Applications')].map(root =>
      path.posix.join(root, name + '.app', 'Contents', 'MacOS', name));
  }
  if (platform === 'win32') {
    return [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean).map(root =>
      path.win32.join(root, ...windows).replaceAll('\\','/'));
  }
  return [];
}

async function profileDirectory(root, key, id) {
  browserSpec(key);
  const standard = path.join(root,key + '-profiles',id);
  if (key !== 'brave' && key !== 'chrome') return standard;
  // Earlier builds launched Brave under chrome-profiles. Keep the original
  // directory in place and never point both engines at the same data.
  const legacy = path.join(root,'chrome-profiles',id);
  const exists = file => fs.stat(file).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  if (!await exists(path.join(legacy,'Default','BraveWallet'))) return standard;
  if (key === 'chrome') return path.join(root,'google-chrome-profiles',id);
  return await exists(standard) ? standard : legacy;
}

async function assertProfileClosed(directory, platform = process.platform) {
  if (platform !== 'darwin') return;
  const lock = await fs.readlink(path.join(directory,'SingletonLock')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const pid = Number(/-(\d+)$/.exec(lock)?.[1]);
  if (!pid || pid > 2147483647) return;
  try { process.kill(pid,0); }
  catch (error) { if (error.code === 'ESRCH') return; throw error; }
  throw Error('This browser profile is already open. Quit its browser with Command-Q, then retry Open.');
}

async function executable(file) {
  try {
    await fs.access(file, X_OK);
    return (await fs.stat(file)).isFile();
  } catch { return false; }
}

function launchCommand(file, args, platform = process.platform) {
  // A fresh app instance gets the requested profile arguments. -W keeps the
  // gateway alive for this instance even when the user's normal browser runs.
  if (platform === 'darwin') {
    const bundle = path.posix.resolve(file, '../../..');
    return ['/usr/bin/open', ['-n', '-W', bundle, '--args', ...args], {stdio:'ignore'}];
  }
  return [file, args, {stdio:'ignore', windowsHide:false}];
}

async function installBrowser(key, {platform, home, env, progress, run = execFile}) {
  const {name, id, team, winget, url} = browserSpec(key);
  if (!url) throw Error('Install ' + name + ' manually, then try again.');
  if (platform === 'darwin') {
    return installMacBundle({
      home, run, progress, bundle:name + '.app',
      requirement:'anchor apple generic and identifier "' + id + '" and certificate leaf[subject.OU] = "' + team + '"',
      validate:bundle => executable(path.join(bundle, 'Contents', 'MacOS', name)),
      download:async image => {
        progress('Downloading ' + name + '…');
        await run('/usr/bin/curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https',
          '--proto-redir', '=https', '--max-redirs', '5', '--max-time', '600', '--output', image, url], {timeout:610000});
      }
    });
  }
  if (platform === 'win32') {
    progress('Installing ' + name + ' with WinGet. Approve any Windows prompt…');
    const file = path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'winget.exe');
    try {
      await run(file, ['install', '--id', winget, '--exact', '--source', 'winget', '--silent', '--no-upgrade',
        '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
      {timeout:900000, windowsHide:true, maxBuffer:8 * 1024 * 1024});
    } catch (error) {
      if (error.code === 'ENOENT') throw Error('WinGet is missing. Install Microsoft App Installer or install ' + name + ' manually.');
      throw error;
    }
    return;
  }
  throw Error('Automatic setup supports Windows and macOS.');
}

function createBrowserManager({platform, env, home, update, check = executable, install = installBrowser}) {
  const pending = new Map();
  async function find(key) {
    for (const file of candidates(key, platform, env, home)) if (await check(file)) return file;
    return null;
  }
  async function ensure(key, allowInstall) {
    const {name,url} = browserSpec(key);
    const file = await find(key);
    if (file) return file;
    if (!url) throw Error('Install ' + name + ' manually, then try again.');
    if (pending.has(key)) return pending.get(key);
    if (allowInstall !== true) throw Error(name + ' not found. Choose Install & Open to install it.');
    let phase = 'Preparing ' + name + '…';
    const progress = message => { phase = message; update(key, message); };
    const task = (async () => {
      progress(phase);
      try {
        await install(key, {platform, env, home, progress});
        const installed = await find(key);
        if (!installed) throw Error('Setup finished but ' + name + ' was not found. Check the installation and retry.');
        return installed;
      } catch (error) {
        if (!error.code) throw error;
        throw Error(phase + ' Failed (' + error.code + '). Install ' + name + ' manually and retry.');
      } finally {
        pending.delete(key);
        update(key, null);
      }
    })();
    pending.set(key, task);
    return task;
  }
  return {find, ensure};
}

module.exports = {candidates, createBrowserManager, installBrowser, launchCommand, profileDirectory, assertProfileClosed};
