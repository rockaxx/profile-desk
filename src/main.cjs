const {app, BrowserWindow, ipcMain, safeStorage, shell} = require('electron');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {ProfileStore, buildChromeArgs, applyChromePreferences} = require('./core.cjs');
const {createBrowserManager, launchCommand, profileDirectory, assertProfileClosed} = require('./browsers.cjs');
const {torCandidates, findTor, requireChromeProfile} = require('./tor.cjs');
const {startTor} = require('./tor-session.cjs');
const {createTorSetup} = require('./tor-macos.cjs');
const {openProxy, checkIp, lookupLocation, inspectRoute} = require('./network.cjs');
const {createDnsProbe, probeBrowser} = require('./diagnostics.cjs');
const {findAndroidTools, defaultAndroidUrl, createAndroidLauncher, androidSetupSpec, launchAndroidSetup} = require('./android.cjs');
const {SshStore, SshManager} = require('./ssh.cjs');

const page = path.join(__dirname, 'index.html');
const active = new Map();
const busy = new Set();
const results = new Map();
const android = createAndroidLauncher();
const sshManager = new SshManager();
let androidViewer;
let androidOpening;
const androidSetup = {status:'idle', log:'', restartRequired:false};
let setupUpdate;
let window;
let store;
let sshStore;
let torSetup = null;
let ensureTor;

let browsers;
const browserSetup = {};

function findTorBrowser() {
  return findTor(process.platform, torCandidates(process.platform, process.env, app.getPath('home'), app.getPath('desktop')));
}

function androidTools() {
  return findAndroidTools(process.platform, process.env, app.getPath('home'));
}

function publishAndroidSetup() {
  clearTimeout(setupUpdate);
  setupUpdate = undefined;
  if (window && !window.isDestroyed()) window.webContents.send('android:setup-progress', {...androidSetup});
}

function appendSetupOutput(chunk) {
  const cleaned = chunk.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n');
  androidSetup.log = (androidSetup.log + cleaned).slice(-24000);
  if (androidSetup.log.includes('[PROFILE_DESK_RESTART_REQUIRED]')) androidSetup.restartRequired = true;
  if (!setupUpdate) setupUpdate = setTimeout(publishAndroidSetup, 120);
}

async function startAndroidSetup(options) {
  if (options?.acceptLicense !== true) throw Error('Accept the Android SDK License Agreement to continue.');
  if (androidSetup.status === 'running') throw Error('Android setup is already running.');
  Object.assign(androidSetup, {status:'running', log:'Starting Android setup…\n', restartRequired:false});
  publishAndroidSetup();
  let child;
  try {
    child = await launchAndroidSetup(app.getPath('userData'), {
      acceptLicense:true, enableHypervisor:options.enableHypervisor === true
    });
  } catch (error) {
    androidSetup.status = 'failed';
    appendSetupOutput(error.message + '\n');
    publishAndroidSetup();
    throw error;
  }
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', appendSetupOutput);
  }
  child.once('error', error => appendSetupOutput('Could not start the installer: ' + error.message + '\n'));
  child.once('close', (code, signal) => {
    androidSetup.status = code === 0 ? 'success' : 'failed';
    if (code !== 0) appendSetupOutput('\nInstaller exited (' + (code ?? signal ?? 'unknown') + ').\n');
    publishAndroidSetup();
    if (!window && process.platform !== 'darwin' && !active.size && !busy.size) app.quit();
  });
  return true;
}

function viewerFor(id) {
  if (!androidViewer || androidViewer.id !== id) throw Error('Open Android for this profile first.');
  return androidViewer;
}

function describeAndroidViewer(viewer) {
  return {avd:viewer.device.avd, warning:viewer.device.warning, proxyIp:viewer.proxyIp};
}

async function stopAndroidViewer(viewer) {
  if (viewer.stopping) throw Error('Android is already stopping.');
  viewer.stopping = true;
  try {
    await android.stop(viewer.tools, viewer.device);
    if (androidViewer === viewer) androidViewer = undefined;
    await viewer.gateway?.close();
    return true;
  } finally {
    viewer.stopping = false;
  }
}

function broadcast() {
  if (window && !window.isDestroyed()) window.webContents.send('profiles:changed');
}

async function exclusive(id, action) {
  if (busy.has(id)) throw Error('This profile is already processing a request.');
  busy.add(id);
  try {
    return await action();
  } finally {
    busy.delete(id);
    broadcast();
  }
}

async function recordResult(id, result, proxyUrl) {
  results.set(id, result);
  broadcast();
  const location = await lookupLocation(result.ip, proxyUrl, undefined, result.location).catch(() => result.location ?? null);
  // A later check, rotation or edit can replace the result mid-lookup.
  if (results.get(id) !== result) return;
  results.set(id, {...result, location});
  broadcast();
}

async function testRoute(id) {
  const profile = await store.get(id);
  const existing = active.get(id);
  const tor = profile.scheme === 'tor';
  let temporary;
  try {
    if (!existing && profile.scheme !== 'direct') {
      temporary = tor ? await startProfileTor(profile) : await openProxy(profile);
    }
    const gateway = existing?.gateway ?? temporary;
    const result = tor ? await gateway.check() : await checkIp(gateway?.url);
    await recordResult(id, result, gateway?.url);
    return result;
  } catch (error) {
    results.set(id, {error: error.message});
    throw error;
  } finally {
    await temporary?.close();
  }
}

async function startProfileTor({id, torExit}) {
  const installation = await ensureTor();
  const root = path.join(app.getPath('userData'), 'tor-profiles', id);
  return startTor(installation, root, torExit ?? 'any', () => {
    results.set(id, {error:'Tor stopped. Close the browser and reopen the profile.'});
    broadcast();
  }, progress => {
    results.set(id, {progress});
    broadcast();
  });
}

async function openTorProfile(profile, browser = profile.torBrowser ?? 'tor', install = false) {
  if (!['tor','brave','chrome'].includes(browser)) throw Error('Choose a supported Tor browser.');
  const {id} = profile;
  const executable = browser === 'tor' ? null : await browsers.ensure(browser, install);
  const root = path.join(app.getPath('userData'), 'tor-profiles', id);
  if (executable) await assertProfileClosed(path.join(root,browser));
  let session;
  try {
    session = await startProfileTor(profile);
    void recordResult(id, await session.check(), session.url);
    let launch = session.browserOptions;
    if (executable) {
      const directory = path.join(root, browser);
      await fs.mkdir(directory, {recursive:true});
      await applyChromePreferences(directory, {...profile, webRtcPolicy:'disable_non_proxied_udp', locationPermission:'block'});
      launch = launchCommand(executable, buildChromeArgs(directory, session.url, profile));
    }
    session.ensureRunning();
    return await trackBrowser(id, spawn(...launch), session, browser, true);
  } catch (error) {
    await session?.close();
    results.set(id, {error:error.message});
    throw error;
  }
}

async function rotateTor(id) {
  const current = active.get(id);
  if (!current?.tor) throw Error('Open a Tor profile before rotating its IP.');
  const previous = results.get(id)?.ip;
  try {
    const result = await current.gateway.rotate();
    if (active.get(id) !== current) throw Error('The browser closed during rotation.');
    void recordResult(id, result, current.gateway.url);
    return {...result, previous};
  } catch (error) {
    if (active.get(id) === current) results.set(id, {error:error.message});
    throw error;
  }
}

async function openProfile(id, {phoneSize = false, browser, install = false} = {}) {
  if (active.has(id)) throw Error('This profile is already open.');
  const profile = await store.get(id);
  if (phoneSize) requireChromeProfile(profile);
  if (profile.scheme === 'tor') return openTorProfile(profile, browser, install);
  browser ??= profile.browser ?? 'chrome';
  const executable = await browsers.ensure(browser, install);
  const directory = await profileDirectory(app.getPath('userData'),browser,profile.id);
  await assertProfileClosed(directory);
  const gateway = profile.scheme !== 'direct' ? await openProxy(profile) : null;
  try {
    if (gateway) {
      try {
        void recordResult(id, await checkIp(gateway.url), gateway.url);
      } catch (error) {
        results.set(id, {error: error.message});
        throw error;
      }
    }
    await fs.mkdir(directory, {recursive: true});
    await applyChromePreferences(directory, profile);
    const settings = phoneSize ? {...profile, windowPreset:'mobile'} : profile;
    const child = spawn(...launchCommand(executable, buildChromeArgs(directory, gateway?.url, settings)));
    return await trackBrowser(id, child, gateway, browser);
  } catch (error) {
    await gateway?.close();
    throw error;
  }
}

async function trackBrowser(id, child, gateway, browser, tor = false) {
  await once(child, 'spawn');
  active.set(id, {gateway, browser, tor});
  child.once('exit', code => {
    active.delete(id);
    if (code) results.set(id, {error:'Browser exited with code ' + code + '. Check the installation and system permissions.'});
    gateway?.close().catch(() => {});
    broadcast();
  });
  return true;
}

async function diagnoseProfile(id) {
  const profile = requireChromeProfile(await store.get(id));
  const preferred = active.get(id)?.browser ?? profile.browser ?? 'chrome';
  let chrome;
  for (const key of new Set([preferred,'chrome','brave','chromium','edge'])) {
    chrome = await browsers.find(key);
    if (chrome) break;
  }
  const dnsProbe = profile.scheme === 'direct' ? undefined : createDnsProbe();
  const gateway = dnsProbe ? await openProxy(profile, dnsProbe) : null;
  try {
    const [route, browser] = await Promise.all([
      inspectRoute(profile, gateway?.url),
      chrome ? probeBrowser(chrome, app.getPath('temp'), profile, gateway, dnsProbe)
        .catch(error => ({error: error.message})) : {error:'Choose Open to install Chrome or Brave.'}
    ]);
    if (route.ipv4.ip) await recordResult(id, route.ipv4, gateway?.url);
    return {route, browser};
  } finally {
    await gateway?.close();
  }
}

function register(channel, handler) {
  ipcMain.handle(channel, async (event, input) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== pathToFileURL(page).href) {
      throw Error('Invalid request origin.');
    }
    try {
      return {value: await handler(input)};
    } catch (error) {
      return {error: error.code ? 'Operation failed (' + error.code + ').' : error.message};
    }
  });
}

function sendToWindow(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

async function findProfile(id) {
  const profile = (await store.list()).find(item => item.id === id);
  if (!profile) throw Error('Profile not found.');
  return requireChromeProfile(profile);
}

function createWindow() {
  window = new BrowserWindow({
    width: 1240,
    height: 810,
    minWidth: 740,
    minHeight: 620,
    show: false,
    backgroundColor: '#f3f4f0',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    sshManager.closeAll();
    window = null;
  });
  window.loadFile(page);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) createWindow();
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.profiledesk.desktop');
    const cryptoAdapter = {
      encrypt: text => safeStorage.encryptStringAsync(text),
      decrypt: async buffer => (await safeStorage.decryptStringAsync(buffer)).result
    };
    store = new ProfileStore(app.getPath('userData'), cryptoAdapter);
    sshStore = new SshStore(app.getPath('userData'), cryptoAdapter);
    browsers = createBrowserManager({
      platform:process.platform, env:process.env, home:app.getPath('home'),
      update:(key, message) => { browserSetup[key] = message; broadcast(); }
    });
    ensureTor = createTorSetup({
      platform:process.platform, home:app.getPath('home'), find:findTorBrowser,
      update:state => { torSetup = state; broadcast(); }
    });

    register('workspace:read', async () => ({
      chrome: Boolean(await browsers.find('chrome')),
      brave: Boolean(await browsers.find('brave')),
      edge: Boolean(await browsers.find('edge')),
      chromium: Boolean(await browsers.find('chromium')),
      browserSetup,
      tor: Boolean(await findTorBrowser()),
      torSetup,
      hostOs: {darwin: 'macOS', win32: 'Windows', linux: 'Linux'}[process.platform] ?? process.platform,
      profiles: (await store.list()).map(profile => ({
        ...profile,
        running: active.has(profile.id),
        activeBrowser: active.get(profile.id)?.browser,
        result: results.get(profile.id) ?? null
      }))
    }));
    register('profile:save', input => exclusive(input?.id ?? 'new', async () => {
      if (active.has(input?.id)) throw Error('Close the browser window before editing its profile.');
      if (input?.id && (androidOpening === input.id || androidViewer?.id === input.id)) throw Error('Stop Android before editing this profile.');
      const profile = await store.save(input);
      results.delete(profile.id);
      if (profile.scheme === 'tor' && process.platform === 'darwin') {
        // The saved profile remains available if setup needs a retry.
        void ensureTor().catch(error => {
          torSetup = {running:false, message:error.message};
          broadcast();
        });
      }
      return profile;
    }));
    register('profile:remove', id => exclusive(id, async () => {
      if (active.has(id)) throw Error('Close the browser window before removing its profile.');
      if (androidOpening === id || androidViewer?.id === id) throw Error('Stop Android before removing this profile.');
      await store.remove(id);
      await sshStore.removeConfig(id);
      results.delete(id);
      return true;
    }));
    register('profile:open', input => exclusive(input.id, () => openProfile(input.id, input)));
    register('tor:rotate', id => exclusive(id, () => rotateTor(id)));
    register('proxy:preview', input => store.previewProxies(input));
    register('proxy:import', input => exclusive('proxy-import', () => store.importProxies(input)));
    register('profile:test', id => exclusive(id, () => testRoute(id)));
    register('profile:diagnose', id => exclusive(id, () => diagnoseProfile(id)));
    register('android:devices', async id => {
      const profile = await findProfile(id);
      const tools = await androidTools();
      const setup = {...androidSetup};
      if (tools && setup.status !== 'running' && setup.restartRequired && await android.accelerationReady(tools)) {
        setup.restartRequired = false;
        androidSetup.restartRequired = false;
      }
      return {
        sdkReady: Boolean(tools),
        setupSupported: Boolean(androidSetupSpec(process.platform, process.arch)),
        devices: tools && androidSetup.status !== 'running' ? await android.list(tools) : [],
        setup,
        hypervisorOption: process.platform === 'win32',
        proxied: profile.scheme !== 'direct',
        viewer: androidViewer?.id === id ? describeAndroidViewer(androidViewer) : null,
        startupUrl: profile.scheme === 'direct' ? defaultAndroidUrl(profile.startupUrls) : ''
      };
    });
    register('android:open', async input => {
      const profile = await findProfile(input?.id);
      if (androidSetup.status === 'running') throw Error('Wait for Android setup to finish.');
      if (androidOpening) throw Error('An Android device is already starting.');
      if (androidViewer) {
        if (androidViewer.id === profile.id && androidViewer.device.avd === input.avd && !androidViewer.stopping) {
          return describeAndroidViewer(androidViewer);
        }
        throw Error('Stop the Android session in its profile before opening another one.');
      }
      androidOpening = profile.id;
      let gateway;
      try {
        const tools = await androidTools();
        if (!tools) throw Error('Install Android Emulator and Android SDK Platform-Tools first.');
        const connection = await store.get(profile.id);
        if (connection.scheme !== 'direct' && input.url) throw Error('Clear the local QA URL or use a Direct profile.');
        if (connection.scheme !== 'direct') gateway = await openProxy(connection);
        const proxy = gateway ? await checkIp(gateway.url) : null;
        if (proxy) void recordResult(profile.id, proxy, gateway.url);
        const device = await android.open(tools, input.avd, input.url, {proxyUrl:gateway?.url});
        androidViewer = {id:profile.id, tools, device, gateway, proxyIp:proxy?.ip, stopping:false};
        return describeAndroidViewer(androidViewer);
      } finally {
        if (androidViewer?.gateway !== gateway) await gateway?.close().catch(() => {});
        androidOpening = undefined;
        broadcast();
        if (!window && process.platform !== 'darwin' && !active.size && !busy.size) app.quit();
      }
    });
    register('android:frame', id => {
      const viewer = viewerFor(id);
      if (viewer.stopping) throw Error('Android is stopping.');
      viewer.frame ??= android.frame(viewer.tools, viewer.device).finally(() => {viewer.frame = undefined;});
      return viewer.frame;
    });
    register('android:input', input => {
      const viewer = viewerFor(input?.id);
      if (viewer.stopping) throw Error('Android is stopping.');
      return android.input(viewer.tools, viewer.device, input.action);
    });
    register('android:stop', id => stopAndroidViewer(viewerFor(id)));
    register('android:setup', startAndroidSetup);
    register('android:license', () => shell.openExternal('https://developer.android.com/studio#terms-and-conditions').then(() => true));
    register('ssh:state', async id => {
      const profile = await findProfile(id);
      const [config, presets] = await Promise.all([
        sshStore.getConfig(profile.id, profile.host),
        sshStore.listPresets()
      ]);
      return { config, presets };
    });
    register('ssh:config-save', async input => {
      const profile = await findProfile(input?.profileId);
      return sshStore.saveConfig(profile.id, input, profile.host);
    });
    register('ssh:test', async input => {
      const profile = await findProfile(input?.profileId);
      const credentials = await sshStore.getCredentials(profile.id, profile.host, input?.useOverrides ? input : null);
      return sshManager.testConnection(credentials);
    });
    register('ssh:preset-save', async input => {
      const preset = await sshStore.savePreset(input);
      return { preset, presets: await sshStore.listPresets() };
    });
    register('ssh:preset-remove', async id => {
      await sshStore.removePreset(id);
      return { presets: await sshStore.listPresets() };
    });
    register('ssh:shell-open', async input => {
      const profile = await findProfile(input?.profileId);
      const credentials = await sshStore.getCredentials(profile.id, profile.host);
      return sshManager.openShell(credentials, { cols: input?.cols, rows: input?.rows }, {
        onData: payload => sendToWindow('ssh:shell-data', payload),
        onClose: payload => sendToWindow('ssh:shell-close', payload)
      });
    });
    register('ssh:shell-write', input => sshManager.writeShell(input?.sessionId, input?.data));
    register('ssh:shell-resize', input => sshManager.resizeShell(input?.sessionId, input));
    register('ssh:shell-close', sessionId => sshManager.closeShell(sessionId));
    register('ssh:preset-run', async input => {
      const profile = await findProfile(input?.profileId);
      const preset = await sshStore.getPreset(input?.presetId);
      const credentials = await sshStore.getCredentials(profile.id, profile.host);
      const started = sshManager.startCommand(credentials, preset.command, {
        onData: payload => sendToWindow('ssh:run-data', payload),
        onDone: payload => sendToWindow('ssh:run-done', payload)
      });
      return { ...started, presetId: preset.id, presetName: preset.name };
    });
    register('ssh:run-cancel', runId => sshManager.cancelRun(runId));
    createWindow();
    app.on('activate', () => {if (!window) createWindow();});
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !active.size && !busy.size && androidSetup.status !== 'running' && !androidOpening) app.quit();
  });
  app.on('before-quit', event => {
    if (!active.size && !busy.size && !torSetup?.running && androidSetup.status !== 'running' && !androidOpening) {
      sshManager.closeAll();
      if (!androidViewer?.device.startedHere) return;
      event.preventDefault();
      if (!androidViewer.stopping) {
        stopAndroidViewer(androidViewer).then(() => app.quit()).catch(error => {
          if (!window) createWindow();
          window.show();
          window.webContents.send('workspace:quit-blocked', error.message);
        });
      }
      return;
    }
    event.preventDefault();
    if (!window) createWindow();
    window.show();
    window.webContents.send('workspace:quit-blocked', torSetup?.running ? 'Wait for Tor Browser installation to finish.' : androidSetup.status === 'running' || androidOpening
      ? 'Android is starting or being installed. Wait before quitting.'
      : 'Close the active browser windows before quitting Profile Desk.');
  });
}
