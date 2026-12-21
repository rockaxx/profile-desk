const {app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, screen: electronScreen, shell} = require('electron');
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
const {
  AutomationStore,
  parseRegistrationHtml,
  findNextRunnableConfig,
  pickRandomUsPersona,
  extractBaseOriginUrl,
  parseBulkAccountsText,
  fetchPageViewSource,
  resolveRegisteredRoute,
  resolveRegisteredCredentials
} = require('./automation.cjs');
const {CamoufoxManager, buildCamoufoxProxy, prepareMacCamoucat, resolveConfigRoute} = require('./camoufox.cjs');
const {runAutoLogin, refillLoginOnCurrentPage} = require('./login-automation.cjs');
const {exportWorkspace, importWorkspace} = require('./backup.cjs');

if (process.platform === 'darwin') {
  const extraPaths = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const current = String(process.env.PATH || '').split(':').filter(Boolean);
  for (const dir of extraPaths) {
    if (!current.includes(dir)) current.push(dir);
  }
  process.env.PATH = current.join(':');
}
const {
  AiSettingsStore,
  testAiConnection,
  generateUsBioWithAi,
  autofillPage,
  detectEmailOtpPrompt,
  clickOtpSubmitButton,
  detectPageAntiBotGate,
  findUnfilledFormFields,
  clickRegistrationSubmit,
  waitWhileTemporaryChallengeLoading,
  capturePageResponse,
  classifyRegistrationResponse
} = require('./ai-filler.cjs');
const { discoverRegistrationForm } = require('./register-discovery.cjs');

const page = path.join(__dirname, 'index.html');
const active = new Map();
const busy = new Set();
const results = new Map();
const android = createAndroidLauncher();
const sshManager = new SshManager();
function getCamoucatWindowBounds() {
  try {
    const display = electronScreen?.getPrimaryDisplay?.();
    const work = display?.workAreaSize;
    const full = display?.size;
    const screenWidth = Math.max(1024, Math.round(full?.width || 1920));
    const screenHeight = Math.max(700, Math.round(full?.height || 1080));
    const width = Math.max(1024, Math.min(screenWidth, Math.round(work?.width || screenWidth)));
    const height = Math.max(700, Math.min(screenHeight, Math.round(work?.height || (screenHeight - 40))));
    return { width, height, screenWidth, screenHeight };
  } catch {
    return { width: 1920, height: 1040, screenWidth: 1920, screenHeight: 1080 };
  }
}

const camoufox = new CamoufoxManager({
  onState: () => broadcast(),
  getWindowBounds: getCamoucatWindowBounds,
  resolveRoute: (config, onProgress, options) => resolveConfigRoute(config, {
    getProfile: id => store.get(id),
    openProxy,
    checkIp,
    lookupLocation,
    startTor: startProfileTor
  }, onProgress, options),
  discoverPage: async (page, _config, { signal, onProgress } = {}) => {
    const aiSettings = await aiStore.getRuntime();
    return discoverRegistrationForm(page, { aiSettings, signal, onProgress });
  },
  checkOtpPrompt: page => detectEmailOtpPrompt(page),
  clickOtpSubmit: page => clickOtpSubmitButton(page),
  fillPage: async (page, config, options = {}) => {
    const fullConfig = await automationStore.get(config.id);
    const aiSettings = await aiStore.getRuntime();
    return autofillPage(page, fullConfig, aiSettings, options);
  },
  submitAndClassify: async (page, config, { dialogs, initialUrl, credentialMode, routeCountryCode, signal }) => {
    if (signal?.aborted) return { aborted: true };
    const otp = await detectEmailOtpPrompt(page);
    if (signal?.aborted) return { aborted: true };
    if (otp.detected && !otp.filled) {
      return { awaitingEmailCode: true, reason: otp.reason };
    }
    const gate = await detectPageAntiBotGate(page);
    if (signal?.aborted) return { aborted: true };
    if (gate.detected) {
      return { pausedForAntiBot: true, reason: gate.reason };
    }
    let unfilled = await findUnfilledFormFields(page);
    if (signal?.aborted) return { aborted: true };
    if (unfilled.length > 0) {
      const fullConfig = await automationStore.get(config.id);
      const aiSettings = await aiStore.getRuntime();
      await autofillPage(page, fullConfig, aiSettings, { credentialMode, routeCountryCode, signal, skipInitialWait: true }).catch(() => {});
      if (signal?.aborted) return { aborted: true };
      const gateAfter = await detectPageAntiBotGate(page);
      if (gateAfter.detected) {
        return { pausedForAntiBot: true, reason: gateAfter.reason };
      }
      unfilled = await findUnfilledFormFields(page);
      if (unfilled.length > 0) {
        const names = unfilled.slice(0, 4).map(f => f.label || f.name || f.type).join(', ');
        const more = unfilled.length > 4 ? ` (+${unfilled.length - 4} more)` : '';
        return {
          pausedForAntiBot: true,
          pausedForEmptyFields: true,
          unfilledFields: unfilled,
          reason: `Paused before Register — ${unfilled.length} empty field${unfilled.length === 1 ? '' : 's'} left (${names}${more})`
        };
      }
    }
    const clicked = await clickRegistrationSubmit(page, { signal });
    if (signal?.aborted) return { aborted: true };
    if (!clicked.clicked) {
      return { clicked: false };
    }
    const snapshot = await capturePageResponse(page, dialogs, initialUrl);
    if (signal?.aborted) return { aborted: true };
    const aiSettings = await aiStore.getRuntime();
    const outcome = await classifyRegistrationResponse(snapshot, aiSettings, { signal });
    return { clicked: true, outcome };
  },
  classifyPage: async (page, _config, { dialogs, initialUrl, signal }) => {
    await waitWhileTemporaryChallengeLoading(page, signal, 20);
    if (signal?.aborted) return null;
    const snapshot = await capturePageResponse(page, dialogs, initialUrl);
    if (signal?.aborted) return null;
    const aiSettings = await aiStore.getRuntime();
    return classifyRegistrationResponse(snapshot, aiSettings, { signal });
  },
  onOutcome: async (configId, status, result) => {
    await automationStore.setStatus(configId, status, result);
    broadcast();
    // Advance to the next NOT STARTED config in sequence
    void camoufox.syncSequence(await automationStore.list()).catch(() => {});
  }
});
let androidViewer;
let androidOpening;
const androidSetup = {status:'idle', log:'', restartRequired:false};
let setupUpdate;
let window;
let store;
let sshStore;
let automationStore;
let aiStore;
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

async function openManualBrowser({ configId, browser, profileId }) {
  if (!['camoucat', 'chrome', 'brave', 'tor'].includes(browser)) {
    throw Error('Choose a supported browser (Camoucat, Chrome, Brave, or Tor Browser).');
  }
  const config = await automationStore.get(configId);
  const baseUrl = extractBaseOriginUrl(config.targetUrl);
  const profile = profileId && profileId !== '__direct__'
    ? await store.get(profileId)
    : { id: '__direct__', name: 'Direct', scheme: 'direct' };

  if (browser === 'camoucat') {
    const mod = await import('camoucat');
    const launchFn = mod.Camoufox ?? mod.Camoucat;
    if (typeof launchFn !== 'function') throw Error('Camoucat package is missing the Camoufox launcher.');
    await prepareMacCamoucat(mod);

    let proxy;
    let cleanup = null;
    if (profile.scheme === 'tor') {
      const session = await startProfileTor({ id: 'manual-' + config.id, torExit: profile.torExit ?? 'any' });
      try {
        await session.check();
      } catch (err) {
        await session.close().catch(() => {});
        throw err;
      }
      proxy = { server: session.url };
      cleanup = () => session.close();
    } else if (profile.scheme !== 'direct') {
      let tempGateway;
      try {
        tempGateway = await openProxy(profile);
        await checkIp(tempGateway.url);
      } finally {
        await tempGateway?.close?.().catch(() => {});
      }
      proxy = buildCamoufoxProxy(profile);
    }

    const launchArgs = { headless: false };
    if (proxy) launchArgs.proxy = proxy;
    if (config.timezone) launchArgs.config = { timezone: config.timezone };
    const bounds = getCamoucatWindowBounds();
    launchArgs.window = [bounds.width, bounds.height];
    launchArgs.screen = {
      minWidth: Math.max(800, Math.floor(bounds.screenWidth * 0.9)),
      maxWidth: bounds.screenWidth,
      minHeight: Math.max(600, Math.floor(bounds.screenHeight * 0.9)),
      maxHeight: bounds.screenHeight
    };

    let instance;
    try {
      instance = await launchFn(launchArgs);
      instance.once?.('disconnected', () => {
        cleanup?.().catch(() => {});
      });
      const page = await instance.newPage();
      page?.once?.('close', () => {
        setTimeout(() => {
          const contexts = instance.contexts?.() ?? [];
          const hasPages = contexts.some(ctx => (ctx.pages?.() ?? []).length > 0);
          if (!hasPages) instance.close?.().catch(() => {});
        }, 250);
      });
      if (typeof page.goto === 'function') {
        void page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      }
      return { browser: 'camoucat', baseUrl, routeName: profile.name, scheme: profile.scheme };
    } catch (error) {
      await instance?.close?.().catch(() => {});
      await cleanup?.().catch(() => {});
      throw error;
    }
  }

  if (browser === 'tor') {
    const session = await startProfileTor({ id: 'manual-' + config.id, torExit: profile.torExit ?? 'any' });
    try {
      await session.check();
      const [exe, args, opts] = session.browserOptions;
      session.ensureRunning();
      const child = spawn(exe, [...args, baseUrl], opts);
      await once(child, 'spawn');
      child.once('exit', () => { session.close().catch(() => {}); });
      return { browser: 'tor', baseUrl, routeName: profile.scheme === 'tor' ? profile.name : 'Tor', scheme: 'tor' };
    } catch (error) {
      await session.close().catch(() => {});
      throw error;
    }
  }

  // Chrome / Brave manual isolated launch (auto-installs on macOS/Windows if missing)
  const executable = await browsers.ensure(browser, true);
  const directory = path.join(app.getPath('userData'), 'manual-profiles', `${config.id}-${browser}`);
  await assertProfileClosed(directory);

  let gateway = null;
  try {
    if (profile.scheme === 'tor') {
      gateway = await startProfileTor({ id: 'manual-' + config.id, torExit: profile.torExit ?? 'any' });
      await gateway.check();
    } else if (profile.scheme !== 'direct') {
      gateway = await openProxy(profile);
      await checkIp(gateway.url);
    }
    await fs.mkdir(directory, { recursive: true });
    await applyChromePreferences(
      directory,
      profile.scheme === 'tor'
        ? { ...profile, webRtcPolicy: 'disable_non_proxied_udp', locationPermission: 'block' }
        : profile
    );
    const launchArgs = buildChromeArgs(directory, gateway?.url, { ...profile, startupUrls: [baseUrl] });
    const child = spawn(...launchCommand(executable, launchArgs));
    await once(child, 'spawn');
    child.once('exit', () => { gateway?.close?.().catch(() => {}); });
    return { browser, baseUrl, routeName: profile.name, scheme: profile.scheme };
  } catch (error) {
    await gateway?.close?.().catch(() => {});
    throw error;
  }
}

const activeLoginSessions = new Map();

function getPublicLoginSessions() {
  return [...activeLoginSessions.values()].map(s => ({
    configId: s.configId,
    siteName: s.siteName,
    routeName: s.routeName,
    email: s.creds.email,
    credentialLabel: s.creds.label,
    status: s.status,
    message: s.message,
    running: s.running,
    updatedAt: s.updatedAt
  }));
}

function getActiveLoginSession(configId = '') {
  if (configId && activeLoginSessions.has(configId)) {
    return activeLoginSessions.get(configId);
  }
  const all = [...activeLoginSessions.values()];
  return all.length ? all[all.length - 1] : null;
}

async function executeLoginAction(session, runner) {
  if (!session || !session.page) {
    throw Error('No open Camoucat login browser found.');
  }
  // Abort any in-flight step so Refill immediately takes over cleanly
  try {
    session.controller?.abort();
  } catch {
    // ignore
  }
  const controller = new AbortController();
  session.controller = controller;
  session.running = true;
  session.updatedAt = Date.now();
  broadcast();

  const emitLoginStatus = payload => {
    if (window && !window.isDestroyed()) {
      window.webContents.send('automation:login-status', payload);
    }
  };

  try {
    const aiSettings = await aiStore.getRuntime();
    const result = await runner({
      aiSettings,
      signal: controller.signal,
      onProgress: note => {
        if (controller.signal.aborted || session.controller !== controller) return;
        session.status = 'running';
        session.message = `${session.siteName} (${session.routeName}): ${note}`;
        session.updatedAt = Date.now();
        broadcast();
      }
    });
    if (controller.signal.aborted || session.controller !== controller) {
      return { ok: false, status: 'aborted', message: 'Interrupted by newer action.' };
    }
    session.running = false;
    session.status = result.status || (result.ok ? 'submitted' : 'not_found');
    session.message = result.ok
      ? `${session.siteName} (${session.routeName}): ${result.message}`
      : `${session.siteName} (${session.routeName}): ${result.message}`;
    session.updatedAt = Date.now();
    broadcast();
    emitLoginStatus({
      configId: session.configId,
      siteName: session.siteName,
      phase: 'done',
      ok: result.ok,
      status: session.status,
      routeName: session.routeName,
      email: session.creds.email,
      message: session.message
    });
    return result;
  } catch (err) {
    if (controller.signal.aborted || session.controller !== controller) {
      return { ok: false, status: 'aborted', message: 'Interrupted.' };
    }
    session.running = false;
    session.status = 'error';
    session.message = `${session.siteName} (${session.routeName}) login error: ${err.message}`;
    session.updatedAt = Date.now();
    broadcast();
    emitLoginStatus({
      configId: session.configId,
      siteName: session.siteName,
      phase: 'done',
      ok: false,
      status: 'error',
      message: session.message
    });
    return { ok: false, status: 'error', message: err.message };
  }
}

async function loginWithCamoucat({ configId, profileId, credentialMode = 'auto' }) {
  if (!configId) throw Error('Select an automation config first.');
  const config = await automationStore.get(configId);
  const creds = resolveRegisteredCredentials(config, credentialMode);
  if (!creds.email && !creds.username) {
    throw Error('No email or username saved for this config.');
  }
  if (!creds.password) {
    throw Error(`No password saved for ${creds.label} account — add a password in Edit config first.`);
  }

  // If this config already has a live Camoucat login window open, refill on it instead of opening a duplicate!
  const existing = activeLoginSessions.get(configId);
  if (existing && existing.instance?.isConnected?.() !== false && existing.page) {
    existing.creds = creds;
    void executeLoginAction(existing, opts => refillLoginOnCurrentPage(existing.page, existing.creds, { ...opts, autoSubmit: true, allowDiscovery: true }));
    return {
      browser: 'camoucat',
      baseUrl: existing.startUrl,
      routeName: existing.routeName,
      scheme: existing.scheme,
      email: creds.email,
      credentialMode: creds.mode,
      credentialLabel: creds.label,
      reused: true
    };
  }

  const profiles = await store.list();
  let chosenProfileId = profileId && profileId !== 'auto' ? String(profileId) : '';
  if (!chosenProfileId) {
    const regRoute = resolveRegisteredRoute(config, profiles);
    if (regRoute?.profileId) {
      chosenProfileId = regRoute.profileId;
    } else if (config.connectionPriority?.[0]?.profileId) {
      chosenProfileId = config.connectionPriority[0].profileId;
    } else {
      chosenProfileId = '__direct__';
    }
  }

  const profile = chosenProfileId && chosenProfileId !== '__direct__'
    ? await store.get(chosenProfileId)
    : { id: '__direct__', name: 'Direct', scheme: 'direct' };

  const baseUrl = extractBaseOriginUrl(config.targetUrl);
  const startUrl = /\/(login|signin|sign-in)\b/i.test(config.targetUrl || '') && !/register/i.test(config.targetUrl || '')
    ? config.targetUrl
    : baseUrl;

  const mod = await import('camoucat');
  const launchFn = mod.Camoufox ?? mod.Camoucat;
  if (typeof launchFn !== 'function') throw Error('Camoucat package is missing the Camoufox launcher.');
  await prepareMacCamoucat(mod);

  let proxy;
  let cleanup = null;
  if (profile.scheme === 'tor') {
    const session = await startProfileTor({ id: 'login-' + config.id, torExit: profile.torExit ?? 'any' });
    try {
      await session.check();
    } catch (err) {
      await session.close().catch(() => {});
      throw err;
    }
    proxy = { server: session.url };
    cleanup = () => session.close();
  } else if (profile.scheme !== 'direct') {
    let tempGateway;
    try {
      tempGateway = await openProxy(profile);
      await checkIp(tempGateway.url);
    } finally {
      await tempGateway?.close?.().catch(() => {});
    }
    proxy = buildCamoufoxProxy(profile);
  }

  const launchArgs = { headless: false };
  if (proxy) launchArgs.proxy = proxy;
  if (config.timezone) launchArgs.config = { timezone: config.timezone };
  const bounds = getCamoucatWindowBounds();
  launchArgs.window = [bounds.width, bounds.height];
  launchArgs.screen = {
    minWidth: Math.max(800, Math.floor(bounds.screenWidth * 0.9)),
    maxWidth: bounds.screenWidth,
    minHeight: Math.max(600, Math.floor(bounds.screenHeight * 0.9)),
    maxHeight: bounds.screenHeight
  };

  let instance;
  try {
    instance = await launchFn(launchArgs);
    const page = await instance.newPage();
    const siteName = config.name || baseUrl;
    const session = {
      configId: config.id,
      siteName,
      startUrl,
      routeName: profile.name,
      scheme: profile.scheme,
      creds,
      instance,
      page,
      cleanup,
      controller: null,
      running: true,
      status: 'starting',
      message: `${siteName} (${profile.name}): Opening page for login…`,
      updatedAt: Date.now()
    };
    activeLoginSessions.set(config.id, session);
    broadcast();

    const teardown = () => {
      try { session.controller?.abort(); } catch {}
      if (activeLoginSessions.get(config.id) === session) {
        activeLoginSessions.delete(config.id);
        broadcast();
      }
      cleanup?.().catch(() => {});
    };

    instance.once?.('disconnected', teardown);
    page?.once?.('close', () => {
      try { session.controller?.abort(); } catch {}
      setTimeout(() => {
        const contexts = instance.contexts?.() ?? [];
        const hasPages = contexts.some(ctx => (ctx.pages?.() ?? []).length > 0);
        if (!hasPages) {
          instance.close?.().catch(() => {});
          teardown();
        }
      }, 250);
    });

    // If initial login couldn't find the form and user manually navigates to a login page,
    // auto-fill the login form automatically on page load!
    let initialRunFinished = false;
    page.on?.('load', () => {
      if (!initialRunFinished || session.running) return;
      if (['submitted', 'already_logged_in'].includes(session.status)) return;
      if (activeLoginSessions.get(config.id) !== session) return;
      void executeLoginAction(session, opts => refillLoginOnCurrentPage(session.page, session.creds, {
        ...opts,
        autoSubmit: true,
        allowDiscovery: false
      }));
    });

    // Run initial navigation + automated login asynchronously while keeping Camoucat open
    void (async () => {
      try {
        if (typeof page.goto === 'function') {
          await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        }
        if (activeLoginSessions.get(config.id) !== session) return;
        await executeLoginAction(session, opts => runAutoLogin(page, session.creds, opts));
      } finally {
        initialRunFinished = true;
      }
    })();

    return {
      browser: 'camoucat',
      baseUrl: startUrl,
      routeName: profile.name,
      scheme: profile.scheme,
      email: creds.email,
      credentialMode: creds.mode,
      credentialLabel: creds.label
    };
  } catch (error) {
    await instance?.close?.().catch(() => {});
    await cleanup?.().catch(() => {});
    throw error;
  }
}

async function refillCamoucatLogin({ configId = '', autoSubmit = true } = {}) {
  const session = getActiveLoginSession(configId);
  if (!session || session.instance?.isConnected?.() === false || !session.page) {
    throw Error('No open Camoucat login window found.');
  }
  return executeLoginAction(session, opts => refillLoginOnCurrentPage(session.page, session.creds, {
    ...opts,
    autoSubmit: autoSubmit !== false,
    allowDiscovery: autoSubmit !== false
  }));
}

async function closeCamoucatLogin({ configId = '' } = {}) {
  const session = getActiveLoginSession(configId);
  if (!session) return true;
  try { session.controller?.abort(); } catch {}
  activeLoginSessions.delete(session.configId);
  broadcast();
  await session.instance?.close?.().catch(() => {});
  await session.cleanup?.().catch(() => {});
  return true;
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
    camoufox.stop().catch(() => {});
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
    automationStore = new AutomationStore(app.getPath('userData'), cryptoAdapter);
    aiStore = new AiSettingsStore(app.getPath('userData'), cryptoAdapter);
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
      })),
      automationConfigs: await automationStore.list(),
      camoufox: camoufox.getState(),
      loginSessions: getPublicLoginSessions(),
      aiSettings: await aiStore.getPublic()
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
    register('automation:save', async input => {
      const saved = await automationStore.save(input, await store.list());
      broadcast();
      if (camoufox.isActive()) {
        await camoufox.syncSequence(await automationStore.list());
      }
      return saved;
    });
    register('automation:set-status', async input => {
      const updated = await automationStore.setStatus(input?.id, input?.status);
      broadcast();
      if (camoufox.isActive()) {
        await camoufox.syncSequence(await automationStore.list());
      }
      return updated;
    });
    register('automation:set-report', async input => {
      const updated = await automationStore.setCustomReport(input?.id, input?.report);
      broadcast();
      return updated;
    });
    register('automation:clear-result', async input => {
      const id = typeof input === 'string' ? input : input?.id;
      const updated = await automationStore.clearLastResult(id);
      broadcast();
      return updated;
    });
    register('automation:copy-password', async input => {
      const id = typeof input === 'string' ? input : input?.id;
      const requested = typeof input === 'object' && input?.mode ? String(input.mode) : 'auto';
      if (!id) throw Error('Select an automation config first.');
      const full = await automationStore.get(id);
      const usedCredMode = full.lastResult?.credentialMode
        || (/secondary credentials/i.test(full.lastResult?.reason || '') ? 'secondary' : (full.lastResult ? 'primary' : ''));

      const fallbacks = Array.isArray(full.fallbackEmails) ? full.fallbackEmails : [];
      const parseFbIdx = m => {
        if (m === 'secondary') return 0;
        if (typeof m === 'string' && m.startsWith('fallback:')) {
          const n = Number.parseInt(m.slice('fallback:'.length), 10);
          return Number.isInteger(n) && n >= 0 ? n : -1;
        }
        return -1;
      };

      let mode = requested;
      if (mode === 'auto') {
        mode = usedCredMode || 'primary';
      }
      let secret = '';
      let email = full.primaryEmail || '';
      const fbIdx = parseFbIdx(mode);
      if (fbIdx >= 0) {
        const fb = fallbacks[fbIdx];
        const fbPass = fb?.password || (fbIdx === 0 ? full.secondaryPassword : '') || '';
        secret = fbPass || full.password || '';
        email = fb?.email || (fbIdx === 0 ? full.secondaryEmail : '') || full.primaryEmail || '';
        if (!fbPass && full.password) {
          mode = 'primary';
          email = full.primaryEmail || '';
        }
      } else {
        mode = 'primary';
        secret = full.password || full.secondaryPassword || fallbacks.find(f => f?.password)?.password || '';
        if (!full.password) {
          const firstWithPassIdx = fallbacks.findIndex(f => Boolean(f?.password));
          if (firstWithPassIdx >= 0) {
            mode = firstWithPassIdx === 0 ? 'secondary' : `fallback:${firstWithPassIdx}`;
            email = fallbacks[firstWithPassIdx].email || full.primaryEmail || '';
          } else if (full.secondaryPassword) {
            mode = 'secondary';
            email = full.secondaryEmail || full.primaryEmail || '';
          }
        }
      }
      if (!secret) {
        throw Error(fbIdx >= 0 ? 'No fallback password saved for this config.' : 'No password saved for this config.');
      }
      clipboard.writeText(secret);
      return { ok: true, mode, email };
    });
    register('automation:remove', async id => {
      await automationStore.remove(id);
      broadcast();
      if (camoufox.isActive()) {
        await camoufox.syncSequence(await automationStore.list());
      }
      return true;
    });
    register('automation:parse-html', input => {
      const html = typeof input === 'string' ? input : input?.rawHtml ?? '';
      return parseRegistrationHtml(html);
    });
    register('automation:preview-import', input => {
      const text = typeof input === 'string' ? input : input?.text ?? '';
      return parseBulkAccountsText(text);
    });
    register('automation:import-accounts', async input => {
      const text = typeof input === 'string' ? input : input?.text ?? '';
      const skipDuplicates = input?.skipDuplicates !== false;
      const fetchSource = input?.fetchSource === true;
      const report = await automationStore.importBulk(text, await store.list(), { skipDuplicates, fetchSource });
      broadcast();
      if (camoufox.isActive()) {
        await camoufox.syncSequence(await automationStore.list());
      }
      return report;
    });
    register('automation:replace-emails', async input => {
      const report = await automationStore.bulkReplaceEmails(input || {}, await store.list());
      broadcast();
      if (camoufox.isActive()) {
        await camoufox.syncSequence(await automationStore.list());
      }
      return report;
    });
    register('automation:fetch-source', async input => {
      const url = typeof input === 'string' ? input : input?.url ?? '';
      return fetchPageViewSource(url);
    });
    register('automation:start-camoufox', async () => {
      const configs = await automationStore.list();
      const next = findNextRunnableConfig(configs);
      return camoufox.start(next);
    });
    register('automation:stop-camoufox', () => camoufox.stop());
    register('automation:pause', () => camoufox.pause());
    register('automation:resume', () => camoufox.resume());
    register('automation:fill-now', () => camoufox.fillNow());
    register('automation:check-submit', () => camoufox.checkAndSubmitNow());
    register('automation:evaluate-page', () => camoufox.evaluateCurrentPage());
    register('automation:continue', () => camoufox.resume());
    register('automation:fill-bio-ai', async () => ({ ...pickRandomUsPersona(), source: 'us-personas-json' }));
    register('automation:open-manual', input => exclusive('manual-' + (input?.configId || 'launch'), () => openManualBrowser(input || {})));
    register('automation:login', input => exclusive('login-' + (input?.configId || 'launch'), () => loginWithCamoucat(input || {})));
    register('automation:login-refill', input => refillCamoucatLogin(input || {}));
    register('automation:login-close', input => closeCamoucatLogin(input || {}));
    register('settings:ai-save', async input => {
      const saved = await aiStore.save(input);
      broadcast();
      return saved;
    });
    register('settings:ai-test', async input => {
      const runtime = await aiStore.getRuntime(input?.useOverrides ? input : null);
      return testAiConnection(runtime);
    });
    register('workspace:export-backup', input => exclusive('workspace-backup', async () => {
      const scope = input?.scope === 'configs' ? 'configs' : 'both';
      const stamp = new Date().toISOString().slice(0, 10);
      const defaultName = scope === 'configs'
        ? `profile-desk-configs-${stamp}.json`
        : `profile-desk-backup-${stamp}.json`;
      const picked = await dialog.showSaveDialog(window, {
        title: scope === 'configs' ? 'Export Automation Configs Backup' : 'Export Profile Desk Workspace Backup',
        defaultPath: path.join(app.getPath('desktop'), defaultName),
        filters: [{ name: 'Profile Desk Backup (JSON)', extensions: ['json'] }]
      });
      if (picked.canceled || !picked.filePath) return { canceled: true };
      const exported = await exportWorkspace({
        store,
        automationStore,
        sshStore,
        aiStore,
        scope,
        passphrase: typeof input?.passphrase === 'string' ? input.passphrase : ''
      });
      await fs.writeFile(picked.filePath, exported.text, { mode: 0o600 });
      return {
        canceled: false,
        filePath: picked.filePath,
        scope: exported.scope,
        counts: exported.counts,
        encrypted: exported.encrypted
      };
    }));
    register('workspace:import-backup', input => exclusive('workspace-backup', async () => {
      const scope = input?.scope === 'configs' ? 'configs' : 'both';
      if (scope === 'both' && (active.size || androidViewer || androidOpening || camoufox.isActive())) {
        throw Error('Stop open browser, Android, and Camoufox sessions before importing a full workspace backup.');
      }
      if (scope === 'configs' && camoufox.isActive()) {
        throw Error('Stop the active Camoufox registration run before importing automation configs.');
      }
      const picked = await dialog.showOpenDialog(window, {
        title: scope === 'configs' ? 'Import Automation Configs Backup' : 'Import Profile Desk Workspace Backup',
        properties: ['openFile'],
        filters: [{ name: 'Profile Desk Backup (JSON)', extensions: ['json'] }]
      });
      if (picked.canceled || !picked.filePaths?.length) return { canceled: true };
      const filePath = picked.filePaths[0];
      const rawText = await fs.readFile(filePath, 'utf8');
      const summary = await importWorkspace(rawText, {
        store,
        automationStore,
        sshStore,
        aiStore,
        mode: input?.mode === 'merge' ? 'merge' : 'replace',
        scope,
        passphrase: typeof input?.passphrase === 'string' ? input.passphrase : ''
      });
      if (summary.scope === 'both') results.clear();
      broadcast();
      return { canceled: false, filePath, ...summary };
    }));
    createWindow();
    app.on('activate', () => {if (!window) createWindow();});
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !active.size && !busy.size && androidSetup.status !== 'running' && !androidOpening) app.quit();
  });
  app.on('before-quit', event => {
    if (!active.size && !busy.size && !torSetup?.running && androidSetup.status !== 'running' && !androidOpening) {
      sshManager.closeAll();
      camoufox.stop().catch(() => {});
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
