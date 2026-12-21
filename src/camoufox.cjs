const fs = require('node:fs/promises');
const path = require('node:path');
const { isIP } = require('node:net');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { findNextRunnableConfig } = require('./automation.cjs');

async function findAppBundles(roots, readdir) {
  const seenDirs = new Set();
  const bundles = [];
  const queue = [];
  for (const root of roots) {
    if (typeof root === 'string' && root.trim()) queue.push({ dir: root, depth: 0 });
  }
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    if (seenDirs.has(dir) || depth > 3) continue;
    seenDirs.add(dir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const name = typeof entry === 'string' ? entry : entry.name;
      if (!name) continue;
      const full = path.join(dir, name);
      if (/\.app$/i.test(name)) {
        bundles.push(full);
        continue;
      }
      const isDir = typeof entry === 'object' && entry && typeof entry.isDirectory === 'function'
        ? entry.isDirectory()
        : false;
      if (isDir && depth < 3) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return [...new Set(bundles)];
}

async function prepareMacCamoucat(mod, { platform = process.platform, run = execFile, readdir = fs.readdir, onProgress } = {}) {
  if (platform !== 'darwin' || !mod) return { prepared: false, signedBundles: [] };

  let installed = '';
  try {
    if (typeof mod.installedVerStr === 'function') {
      installed = mod.installedVerStr() || '';
    }
  } catch {
    installed = '';
  }

  if (!installed) {
    if (typeof mod.ensureCamoucatInstalled === 'function') {
      onProgress?.('Downloading Camoucat browser for macOS…');
      await mod.ensureCamoucatInstalled();
    } else {
      const Fetcher = mod.CamoucatFetcher ?? mod.CamoufoxFetcher;
      if (typeof Fetcher === 'function') {
        onProgress?.('Downloading Camoucat browser for macOS…');
        const fetcher = await new Fetcher().init();
        await fetcher.install();
      }
    }
  }

  const candidateDirs = [];
  try {
    if (typeof mod.listInstalled === 'function') {
      const items = mod.listInstalled();
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item?.path) candidateDirs.push(String(item.path));
        }
      }
    }
  } catch {
    // Ignore listing errors and fall back to INSTALL_DIR / resolver
  }
  try {
    const resolver = mod.camoucatPath ?? mod.camoufoxPath;
    if (typeof resolver === 'function') {
      const resolved = String(resolver() || '');
      if (resolved) candidateDirs.push(resolved);
    }
  } catch {
    // Ignore resolver errors
  }
  if (typeof mod.INSTALL_DIR === 'string' && mod.INSTALL_DIR) {
    candidateDirs.push(mod.INSTALL_DIR);
  }

  if (!candidateDirs.length) return { prepared: true, signedBundles: [] };

  const bundles = await findAppBundles(candidateDirs, readdir);
  const signedBundles = [];
  for (const bundle of bundles) {
    // Remove Gatekeeper quarantine attribute if present (best-effort)
    await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', bundle]).catch(() => {});
    // Verify Mach-O code signature; on Apple Silicon an unsigned/broken zip extract gets SIGKILLed
    let validSig = false;
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', bundle]);
      validSig = true;
    } catch {
      validSig = false;
    }
    if (!validSig) {
      onProgress?.('Preparing macOS signature for Camoucat…');
      await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle]).catch(() => {});
      signedBundles.push(bundle);
    }
  }
  return { prepared: true, signedBundles };
}

function getFallbackCredentialsList(config) {
  if (!config || typeof config !== 'object') return [];
  if (Array.isArray(config.fallbackEmails) && config.fallbackEmails.length > 0) {
    return config.fallbackEmails
      .filter(item => item && typeof item === 'object')
      .filter(item => Boolean(
        (typeof item.email === 'string' && item.email.trim()) ||
        (typeof item.username === 'string' && item.username.trim()) ||
        item.hasPassword ||
        (typeof item.password === 'string' && item.password.length > 0)
      ))
      .map(item => ({
        email: typeof item.email === 'string' ? item.email.trim() : '',
        username: typeof item.username === 'string' ? item.username.trim() : '',
        routeMode: ['direct', 'all', 'custom'].includes(item.routeMode) ? item.routeMode : 'direct',
        connectionPriority: Array.isArray(item.connectionPriority) ? item.connectionPriority : []
      }));
  }
  if (
    (typeof config.secondaryEmail === 'string' && config.secondaryEmail.trim()) ||
    (typeof config.secondaryUsername === 'string' && config.secondaryUsername.trim()) ||
    config.hasSecondaryPassword ||
    (typeof config.secondaryPassword === 'string' && config.secondaryPassword.length > 0)
  ) {
    return [{
      email: typeof config.secondaryEmail === 'string' ? config.secondaryEmail.trim() : '',
      username: typeof config.secondaryUsername === 'string' ? config.secondaryUsername.trim() : '',
      routeMode: 'direct',
      connectionPriority: []
    }];
  }
  return [];
}

function credentialModeToFallbackIndex(credentialMode) {
  if (credentialMode === 'secondary') return 0;
  if (typeof credentialMode === 'string' && credentialMode.startsWith('fallback:')) {
    const idx = Number.parseInt(credentialMode.slice('fallback:'.length), 10);
    if (Number.isInteger(idx) && idx >= 0) return idx;
  }
  return -1;
}

function fallbackIndexToCredentialMode(index) {
  if (index < 0) return 'primary';
  if (index === 0) return 'secondary';
  return `fallback:${index}`;
}

function normalizeCredentialMode(mode) {
  if (mode === 'secondary') return 'secondary';
  const idx = credentialModeToFallbackIndex(mode);
  if (idx >= 0) return fallbackIndexToCredentialMode(idx);
  return 'primary';
}

function formatCredentialTag(credentialMode) {
  const idx = credentialModeToFallbackIndex(credentialMode);
  if (idx < 0) return '';
  if (idx === 0) return ' [Secondary]';
  return ` [Email #${idx + 2}]`;
}

function formatCredentialLabel(credentialMode) {
  const idx = credentialModeToFallbackIndex(credentialMode);
  if (idx < 0) return 'Primary';
  if (idx === 0) return 'Secondary';
  return `Email #${idx + 2}`;
}

function getRoutesSpecForCredentialMode(config, credentialMode) {
  const idx = credentialModeToFallbackIndex(credentialMode);
  if (idx < 0) {
    return {
      directOnly: false,
      priorityOverride: null,
      routeList: Array.isArray(config?.connectionPriority) ? config.connectionPriority : []
    };
  }
  const fallbacks = getFallbackCredentialsList(config);
  const fb = fallbacks[idx];
  if (!fb) {
    return { directOnly: true, priorityOverride: null, routeList: [] };
  }
  if (fb.routeMode === 'all') {
    const primaryRoutes = Array.isArray(config?.connectionPriority) ? config.connectionPriority : [];
    return { directOnly: false, priorityOverride: null, routeList: primaryRoutes };
  }
  if (fb.routeMode === 'custom' && Array.isArray(fb.connectionPriority) && fb.connectionPriority.length > 0) {
    return { directOnly: false, priorityOverride: fb.connectionPriority, routeList: fb.connectionPriority };
  }
  return { directOnly: true, priorityOverride: null, routeList: [] };
}

function hasSecondaryCredentials(config) {
  return getFallbackCredentialsList(config).length > 0;
}

function buildCamoufoxProxy(profile) {
  if (!profile || profile.scheme === 'direct') return undefined;
  const host = isIP(profile.host) === 6 ? `[${profile.host}]` : profile.host;
  const server = `${profile.scheme}://${host}:${profile.port}`;
  const proxy = { server };
  if (profile.username) {
    proxy.username = profile.username;
    proxy.password = profile.password || '';
  }
  return proxy;
}

function formatRouteTag(route) {
  if (!route) return 'Direct';
  const scheme = route.scheme === 'direct' ? 'Direct' : route.scheme === 'tor' ? 'Tor' : String(route.scheme || '').toUpperCase();
  const detail = route.ip ? `${scheme} · ${route.ip}` : scheme;
  return `${route.name} (${detail})`;
}

async function resolveRouteCountryCode(checked, proxyUrl, deps) {
  const initial = checked?.location?.country;
  if (typeof initial === 'string' && /^[A-Z]{2}$/i.test(initial.trim())) {
    return initial.trim().toUpperCase();
  }
  if (checked?.ip && typeof deps?.lookupLocation === 'function') {
    try {
      const loc = await deps.lookupLocation(checked.ip, proxyUrl, undefined, checked.location ?? null);
      if (typeof loc?.country === 'string' && /^[A-Z]{2}$/i.test(loc.country.trim())) {
        return loc.country.trim().toUpperCase();
      }
    } catch {
      // Country lookup is optional
    }
  }
  return '';
}

async function resolveDirectIpInfo(deps) {
  if (typeof deps?.checkIp !== 'function') return { ip: '', countryCode: '' };
  try {
    const checked = await deps.checkIp();
    const countryCode = await resolveRouteCountryCode(checked, undefined, deps);
    return { ip: checked?.ip || '', countryCode };
  } catch {
    return { ip: '', countryCode: '' };
  }
}

async function resolveConfigRoute(config, deps, onProgress, { startIndex = 0, directOnly = false, priorityOverride = null } = {}) {
  const priority = Array.isArray(priorityOverride)
    ? priorityOverride
    : (Array.isArray(config?.connectionPriority) ? config.connectionPriority : []);

  if (directOnly) {
    for (let i = 0; i < priority.length; i++) {
      const entry = priority[i];
      try {
        const profile = await deps.getProfile(entry.profileId);
        if (profile?.scheme === 'direct') {
          onProgress?.(`Using ${profile.name} (Direct) with secondary credentials…`);
          const directInfo = await resolveDirectIpInfo(deps);
          return {
            profileId: profile.id,
            name: profile.name,
            scheme: 'direct',
            proxy: undefined,
            ip: directInfo.ip,
            countryCode: directInfo.countryCode,
            priorityIndex: i,
            cleanup: null
          };
        }
      } catch {
        // Ignore unavailable profiles while locating a Direct profile
      }
    }
    onProgress?.('Using Direct connection with secondary credentials…');
    const directInfo = await resolveDirectIpInfo(deps);
    return {
      profileId: null,
      name: 'Direct',
      scheme: 'direct',
      proxy: undefined,
      ip: directInfo.ip,
      countryCode: directInfo.countryCode,
      priorityIndex: -1,
      cleanup: null
    };
  }

  if (!priority.length) {
    if (startIndex > 0) {
      throw Error('No more configured connection routes to try.');
    }
    const directInfo = await resolveDirectIpInfo(deps);
    return {
      profileId: null,
      name: 'Direct',
      scheme: 'direct',
      proxy: undefined,
      ip: directInfo.ip,
      countryCode: directInfo.countryCode,
      priorityIndex: 0,
      cleanup: null
    };
  }

  if (startIndex >= priority.length) {
    throw Error('No more configured connection routes to try.');
  }

  const failures = [];
  for (let i = Math.max(0, startIndex); i < priority.length; i++) {
    const entry = priority[i];
    const rank = i + 1;
    let profile;
    try {
      profile = await deps.getProfile(entry.profileId);
    } catch (error) {
      const label = entry.profileName || entry.profileId;
      failures.push(`#${rank} ${label}: ${error.message}`);
      onProgress?.(`#${rank} ${label} unavailable, trying next route…`);
      continue;
    }

    if (profile.scheme === 'direct') {
      onProgress?.(`Using #${rank} ${profile.name} (Direct)…`);
      const directInfo = await resolveDirectIpInfo(deps);
      return {
        profileId: profile.id,
        name: profile.name,
        scheme: 'direct',
        proxy: undefined,
        ip: directInfo.ip,
        countryCode: directInfo.countryCode,
        priorityIndex: i,
        cleanup: null
      };
    }

    if (profile.scheme === 'tor') {
      let session;
      try {
        onProgress?.(`Connecting #${rank} ${profile.name} (Tor)…`);
        session = await deps.startTor(profile);
        const checked = await session.check();
        const countryCode = await resolveRouteCountryCode(checked, session.url, deps);
        return {
          profileId: profile.id,
          name: profile.name,
          scheme: 'tor',
          proxy: { server: session.url },
          ip: checked?.ip || '',
          countryCode,
          priorityIndex: i,
          cleanup: () => session.close()
        };
      } catch (error) {
        await session?.close?.().catch(() => {});
        failures.push(`#${rank} ${profile.name}: ${error.message}`);
        onProgress?.(`#${rank} ${profile.name} failed, trying next route…`);
        continue;
      }
    }

    // HTTP / HTTPS / SOCKS5 proxy profile: verify connectivity before launching Camoufox
    let tempGateway;
    try {
      onProgress?.(`Checking #${rank} ${profile.name} (${profile.scheme.toUpperCase()})…`);
      tempGateway = await deps.openProxy(profile);
      const checked = await deps.checkIp(tempGateway.url);
      const countryCode = await resolveRouteCountryCode(checked, tempGateway.url, deps);
      return {
        profileId: profile.id,
        name: profile.name,
        scheme: profile.scheme,
        proxy: buildCamoufoxProxy(profile),
        ip: checked?.ip || '',
        countryCode,
        priorityIndex: i,
        cleanup: null
      };
    } catch (error) {
      failures.push(`#${rank} ${profile.name}: ${error.message}`);
      onProgress?.(`#${rank} ${profile.name} failed (${error.message}), trying next route…`);
    } finally {
      await tempGateway?.close?.().catch(() => {});
    }
  }

  throw Error('All configured connection routes failed: ' + failures.join(' | '));
}

class CamoufoxManager {
  constructor({ loadModule, resolveRoute, getWindowBounds, discoverPage, fillPage, submitAndClassify, classifyPage, checkOtpPrompt, clickOtpSubmit, otpWatchIntervalMs, onOutcome, onState } = {}) {
    this.loadModule = loadModule ?? (() => import('camoucat'));
    this.resolveRoute = resolveRoute ?? (async () => ({
      profileId: null,
      name: 'Direct',
      scheme: 'direct',
      proxy: undefined,
      ip: '',
      priorityIndex: 0,
      cleanup: null
    }));
    this.getWindowBounds = typeof getWindowBounds === 'function' ? getWindowBounds : null;
    this.discoverPage = discoverPage ?? null;
    this.fillPage = fillPage ?? null;
    this.submitAndClassify = submitAndClassify ?? null;
    this.classifyPage = classifyPage ?? null;
    this.checkOtpPrompt = checkOtpPrompt ?? null;
    this.clickOtpSubmit = clickOtpSubmit ?? null;
    this.otpWatchIntervalMs = Number.isInteger(otpWatchIntervalMs) && otpWatchIntervalMs >= 20 ? otpWatchIntervalMs : 1200;
    this.onOutcome = onOutcome ?? null;
    this.onState = onState ?? (() => {});
    this.browser = null;
    this.page = null;
    this.routeCleanup = null;
    this.activeConfig = null;
    this.activeRouteTag = 'Direct';
    this.activeRouteProfileId = null;
    this.activeRouteCountry = '';
    this.activeRouteIndex = 0;
    this.activeCredentialMode = 'primary';
    this.blockedAttempts = [];
    this.dialogs = [];
    this.waitingForManualSubmit = false;
    this.awaitingEmailCode = false;
    this.otpWatchTimer = null;
    this.autoSubmitAttempted = false;
    this.needsAttentionRetries = 0;
    this.filling = false;
    this.paused = false;
    this.pausedPhase = '';
    this.phase = 'idle';
    this.actionToken = 0;
    this.activeAbortController = null;
    this.sequenceActive = false;
    this.stopRequested = false;
    this.runToken = 0;
    this.attemptToken = 0;
    this.rotating = false;
    this.transition = Promise.resolve();
    this.state = {
      status: 'idle',
      message: '',
      version: '',
      activeConfigId: null,
      activeSequenceNumber: null,
      activeConfigName: '',
      activeUrl: '',
      activeRouteName: '',
      activeRouteScheme: '',
      activeRouteIp: '',
      activeCredentialMode: 'primary',
      activeRouteIndex: 0,
      needsAttention: false,
      paused: false,
      phase: 'idle'
    };
  }

  getState() {
    return { ...this.state };
  }

  setState(next) {
    this.state = { ...this.state, ...next };
    this.onState(this.getState());
  }

  isRunning() {
    return Boolean(this.browser && this.browser.isConnected?.() !== false);
  }

  isActive() {
    return this.sequenceActive || this.isRunning();
  }

  stopOtpWatcher() {
    if (this.otpWatchTimer) {
      clearTimeout(this.otpWatchTimer);
      this.otpWatchTimer = null;
    }
  }

  enterAwaitingEmailCode(page, config, browser, label, routeTag, reason = '') {
    this.stopOtpWatcher();
    this.awaitingEmailCode = true;
    this.waitingForManualSubmit = true;
    this.phase = 'waiting_manual';
    const credTag = formatCredentialTag(this.activeCredentialMode);
    const detail = reason ? `${reason} — ` : '';
    this.setState({
      status: 'running',
      paused: false,
      phase: 'waiting_manual',
      needsAttention: true,
      message: `Running ${label} via ${routeTag}${credTag} — ${detail}Enter email one-time code & click Apply/Confirm (auto-continues) or click Continue`
    });
    this.startOtpWatcher(page, config, browser, label, routeTag);
  }

  startOtpWatcher(page, config, browser, label, routeTag) {
    this.stopOtpWatcher();
    if (!this.checkOtpPrompt || !page) return;
    const expectedRunToken = this.runToken;
    const tick = async () => {
      this.otpWatchTimer = null;
      if (
        !this.awaitingEmailCode ||
        this.paused ||
        this.filling ||
        this.stopRequested ||
        this.runToken !== expectedRunToken ||
        this.browser !== browser ||
        this.state.activeConfigId !== config.id
      ) {
        return;
      }
      let otp = null;
      try {
        otp = await this.checkOtpPrompt(page);
      } catch {
        otp = null;
      }
      if (
        !this.awaitingEmailCode ||
        this.paused ||
        this.filling ||
        this.stopRequested ||
        this.runToken !== expectedRunToken ||
        this.browser !== browser ||
        this.state.activeConfigId !== config.id
      ) {
        return;
      }
      if (otp && otp.detected === false) {
        // User entered the one-time code and clicked Apply/Confirm (AJAX/modal/SPA transitioned)!
        this.awaitingEmailCode = false;
        this.waitingForManualSubmit = false;
        void this.handleAfterOtpSubmitted(page, config, browser, label, routeTag).catch(() => {});
        return;
      }
      this.otpWatchTimer = setTimeout(() => { void tick(); }, this.otpWatchIntervalMs);
    };
    this.otpWatchTimer = setTimeout(() => { void tick(); }, this.otpWatchIntervalMs);
  }

  async handleAfterOtpSubmitted(page, config, browser, label, routeTag) {
    this.stopOtpWatcher();
    if (this.stopRequested || this.paused || this.browser !== browser || this.state.activeConfigId !== config.id) {
      return this.getState();
    }
    if (typeof page?.waitForTimeout === 'function') {
      await page.waitForTimeout(450).catch(() => {});
    }
    if (this.stopRequested || this.paused || this.browser !== browser || this.state.activeConfigId !== config.id) {
      return this.getState();
    }

    if (this.classifyPage) {
      const { token, signal } = this.beginAction('evaluate');
      this.filling = true;
      const credTag = formatCredentialTag(this.activeCredentialMode);
      let shouldAutofillNextStep = false;
      try {
        this.setState({
          status: 'running',
          paused: false,
          phase: 'evaluate',
          needsAttention: false,
          message: `Code submitted for ${label} via ${routeTag}${credTag} — Checking result…`
        });
        const outcome = await this.classifyPage(page, config, {
          dialogs: this.dialogs,
          initialUrl: config.targetUrl,
          signal
        });
        if (!this.isActionAlive(token, browser, config.id)) return this.getState();
        const res = await this.applyClassifiedOutcome(outcome, config, browser, label, routeTag, {
          inTransition: false,
          actionToken: token
        });
        if (res.handled) return this.getState();
        shouldAutofillNextStep = true;
      } catch {
        shouldAutofillNextStep = true;
      } finally {
        if (this.actionToken === token) {
          this.filling = false;
          this.activeAbortController = null;
        }
      }
      if (shouldAutofillNextStep && this.fillPage && this.browser === browser && this.state.activeConfigId === config.id && !this.paused && !this.stopRequested) {
        this.autoSubmitAttempted = false;
        this.needsAttentionRetries = 0;
        await this.runAutofill(page, config, browser, label, routeTag, '', {
          inTransition: false,
          interrupt: true,
          skipInitialWait: true
        });
      }
      return this.getState();
    }

    if (this.fillPage) {
      this.autoSubmitAttempted = false;
      await this.runAutofill(page, config, browser, label, routeTag, '', {
        inTransition: false,
        interrupt: true,
        skipInitialWait: true
      });
    }
    return this.getState();
  }

  async continueAfterEmailCode() {
    if (!this.isRunning() || !this.page || !this.activeConfig) {
      throw Error('Start a Camoufox task first.');
    }
    const config = this.activeConfig;
    const browser = this.browser;
    const page = this.page;
    const seq = config.sequenceNumber ?? this.state.activeSequenceNumber ?? 1;
    const label = `#${seq} · ${config.name || config.targetUrl}`;
    const routeTag = this.activeRouteTag;
    const credTag = formatCredentialTag(this.activeCredentialMode);

    this.stopOtpWatcher();
    this.paused = false;
    this.pausedPhase = '';

    if (this.checkOtpPrompt) {
      const otp = await this.checkOtpPrompt(page).catch(() => ({ detected: false, filled: false }));
      if (otp?.detected) {
        if (otp.filled && this.clickOtpSubmit) {
          this.setState({
            status: 'running',
            paused: false,
            phase: 'submit',
            needsAttention: false,
            message: `Submitting email one-time code for ${label} via ${routeTag}${credTag}…`
          });
          await this.clickOtpSubmit(page).catch(() => {});
          this.awaitingEmailCode = false;
          this.waitingForManualSubmit = false;
          return this.handleAfterOtpSubmitted(page, config, browser, label, routeTag);
        }
        this.enterAwaitingEmailCode(page, config, browser, label, routeTag, 'Enter the one-time code from your email first');
        return this.getState();
      }
    }

    this.awaitingEmailCode = false;
    this.waitingForManualSubmit = false;
    return this.handleAfterOtpSubmitted(page, config, browser, label, routeTag);
  }

  abortActiveAction() {
    this.stopOtpWatcher();
    this.actionToken++;
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {
        // ignore
      }
      this.activeAbortController = null;
    }
    this.filling = false;
  }

  beginAction(phase) {
    this.abortActiveAction();
    const controller = new AbortController();
    this.activeAbortController = controller;
    this.phase = phase;
    return { token: this.actionToken, signal: controller.signal };
  }

  isActionAlive(token, browser, configId) {
    return (
      !this.stopRequested &&
      !this.paused &&
      token === this.actionToken &&
      this.browser === browser &&
      this.state.activeConfigId === configId
    );
  }

  getNextBlockedFallback(config, currentRouteIndex, currentCredentialMode) {
    const currentMode = normalizeCredentialMode(currentCredentialMode);
    const currentSpec = getRoutesSpecForCredentialMode(config, currentMode);
    if (!currentSpec.directOnly) {
      const nextStartIndex = Math.max(0, Number.isInteger(currentRouteIndex) ? currentRouteIndex + 1 : 1);
      if (currentSpec.routeList.length > 0 && nextStartIndex < currentSpec.routeList.length) {
        return {
          startIndex: nextStartIndex,
          directOnly: false,
          priorityOverride: currentSpec.priorityOverride,
          credentialMode: currentMode
        };
      }
    }

    const fallbacks = getFallbackCredentialsList(config);
    const nextFallbackIdx = credentialModeToFallbackIndex(currentMode) + 1;
    if (nextFallbackIdx < fallbacks.length) {
      const nextMode = fallbackIndexToCredentialMode(nextFallbackIdx);
      const nextSpec = getRoutesSpecForCredentialMode(config, nextMode);
      return {
        startIndex: 0,
        directOnly: nextSpec.directOnly,
        priorityOverride: nextSpec.priorityOverride,
        credentialMode: nextMode
      };
    }
    return null;
  }

  formatFinalBlockedReason(lastOutcome, extraNote = '') {
    const base = String(lastOutcome?.reason || '').trim() || 'Registration blocked on all routes.';
    if (this.blockedAttempts.length <= 1 && !extraNote) return base;
    const tried = this.blockedAttempts
      .map(a => `${a.routeTag}${formatCredentialTag(a.credentialMode)}`)
      .join(' → ');
    const parts = [base];
    if (tried) parts.push(`Tried: ${tried}`);
    if (extraNote) parts.push(extraNote);
    return parts.join(' · ').slice(0, 320);
  }

  async finalizeBlocked(config, lastOutcome, routeTag, extraNote = '') {
    const seq = config.sequenceNumber ?? this.state.activeSequenceNumber ?? 1;
    const label = `#${seq} · ${config.name || config.targetUrl}`;
    const reason = this.formatFinalBlockedReason(lastOutcome, extraNote);
    this.setState({
      status: 'running',
      message: `${label} → BLOCKED: ${reason}`
    });
    if (this.onOutcome) {
      await this.onOutcome(config.id, 'blocked', {
        status: 'blocked',
        reason,
        source: lastOutcome?.source || '',
        route: routeTag || this.activeRouteTag,
        routeProfileId: this.activeRouteProfileId ?? null,
        routeName: this.state.activeRouteName || '',
        routeScheme: this.state.activeRouteScheme || '',
        routeIp: this.state.activeRouteIp || '',
        credentialMode: this.activeCredentialMode,
        attempts: this.blockedAttempts.map(a => ({ ...a })),
        at: new Date().toISOString()
      });
    }
  }

  async closeBrowserOnly() {
    this.attemptToken++;
    this.rotating = false;
    this.abortActiveAction();
    const browser = this.browser;
    const cleanup = this.routeCleanup;
    this.browser = null;
    this.page = null;
    this.routeCleanup = null;
    this.activeConfig = null;
    this.dialogs = [];
    this.waitingForManualSubmit = false;
    this.autoSubmitAttempted = false;
    this.needsAttentionRetries = 0;
    this.paused = false;
    this.pausedPhase = '';
    this.phase = 'idle';
    this.filling = false;
    if (browser) {
      await browser.close?.().catch(() => {});
    }
    if (cleanup) {
      await cleanup().catch(() => {});
    }
  }

  async applyClassifiedOutcome(outcome, config, browser, label, routeTag, { inTransition = false, actionToken = null } = {}) {
    if (this.rotating || !outcome || this.paused || this.stopRequested || this.browser !== browser || this.state.activeConfigId !== config.id) {
      return { handled: false };
    }
    if (actionToken !== null && actionToken !== this.actionToken) {
      return { handled: false };
    }

    if (outcome.status === 'blocked') {
      const credMode = this.activeCredentialMode;
      this.blockedAttempts.push({
        routeTag,
        credentialMode: credMode,
        reason: outcome.reason || 'Blocked'
      });

      const nextFallback = this.getNextBlockedFallback(config, this.activeRouteIndex, credMode);
      if (nextFallback) {
        // Lock rotation synchronously & abort in-flight actions so stale page.on('load') or
        // duplicate classify calls from the dying browser can NEVER double-rotate or clobber Direct!
        this.rotating = true;
        this.abortActiveAction();
        const switchingCreds = nextFallback.credentialMode !== credMode;
        const nextCredLabel = formatCredentialLabel(nextFallback.credentialMode);
        const rotationMsg = switchingCreds
          ? (nextFallback.directOnly
              ? `${label} blocked on ${routeTag} — switching to ${nextCredLabel} credentials on Direct…`
              : `${label} blocked on ${routeTag} — switching to ${nextCredLabel} credentials (route #${nextFallback.startIndex + 1})…`)
          : `${label} blocked on ${routeTag} — rotating to next route (#${nextFallback.startIndex + 1})${formatCredentialTag(nextFallback.credentialMode)}…`;
        this.setState({
          status: 'starting',
          message: rotationMsg
        });
        if (inTransition) {
          return { handled: true, nextFallback, lastBlockedOutcome: outcome };
        }
        const expectedToken = this.runToken;
        const expectedAttemptToken = this.attemptToken;
        void this.enqueue(async () => {
          if (this.stopRequested || this.runToken !== expectedToken || this.attemptToken !== expectedAttemptToken || !this.sequenceActive || this.state.activeConfigId !== config.id) {
            return this.getState();
          }
          return this.launchForConfig(this.activeConfig || config, {
            ...nextFallback,
            isRotation: true,
            lastBlockedOutcome: outcome
          });
        }).catch(() => {});
        return { handled: true, rotating: true };
      }

      this.rotating = true;
      this.abortActiveAction();
      await this.finalizeBlocked(config, outcome, routeTag);
      return { handled: true, finalized: true };
    }

    if (outcome.status === 'challenge_pending') {
      this.waitingForManualSubmit = true;
      this.phase = 'waiting_manual';
      const credTag = formatCredentialTag(this.activeCredentialMode);
      this.setState({
        status: 'running',
        paused: false,
        phase: 'waiting_manual',
        needsAttention: false,
        message: `Running ${label} via ${routeTag}${credTag} — Waiting for Cloudflare / security check to finish loading…`
      });
      return { handled: true, challengePending: true };
    }

    if (outcome.status === 'awaiting_email_code') {
      this.enterAwaitingEmailCode(this.page, config, browser, label, routeTag, outcome.reason || 'Waiting for email one-time code (OTP)');
      return { handled: true, awaitingEmailCode: true };
    }

    const successStatuses = ['finished', 'waiting_for_verification', 'to_be_approved'];
    if (successStatuses.includes(outcome.status)) {
      const statusTitle = outcome.status.toUpperCase().replace(/_/g, ' ');
      const fallbackIdx = credentialModeToFallbackIndex(this.activeCredentialMode);
      const activeFallback = fallbackIdx >= 0 ? getFallbackCredentialsList(config)[fallbackIdx] : null;
      const usedEmail = activeFallback?.email || config.primaryEmail || '';
      const usedUsername = activeFallback?.username
        || (fallbackIdx >= 0 ? (config.secondaryUsername || config.username || '') : (config.username || ''));
      const suffix = this.activeCredentialMode !== 'primary'
        ? ` (${routeTag} · ${formatCredentialLabel(this.activeCredentialMode)} credentials)`
        : '';
      const reason = outcome.reason || '';
      this.setState({
        status: 'running',
        message: `${label} → ${statusTitle}: ${reason}${suffix}`
      });
      if (this.onOutcome) {
        await this.onOutcome(config.id, outcome.status, {
          status: outcome.status,
          reason: suffix ? `${reason || statusTitle}${suffix}` : reason,
          source: outcome.source || '',
          route: routeTag,
          routeProfileId: this.activeRouteProfileId ?? null,
          routeName: this.state.activeRouteName || '',
          routeScheme: this.state.activeRouteScheme || '',
          routeIp: this.state.activeRouteIp || '',
          credentialMode: this.activeCredentialMode,
          registeredEmail: usedEmail,
          registeredUsername: usedUsername,
          attempts: this.blockedAttempts.length ? this.blockedAttempts.map(a => ({ ...a })) : undefined,
          at: new Date().toISOString()
        });
      }
      return { handled: true, finalized: true };
    }

    if (outcome.reason) {
      const credTag = formatCredentialTag(this.activeCredentialMode);
      this.setState({
        status: 'running',
        message: `Running ${label} via ${routeTag}${credTag} — Needs attention: ${outcome.reason}`
      });
    }
    return { handled: false };
  }

  async runAutofill(page, config, browser, label, routeTag, navNotice = '', { inTransition = false, forceSubmit = false, interrupt = false, skipInitialWait = false } = {}) {
    if (!this.fillPage || !page) return null;
    if (!interrupt && (this.filling || this.paused)) return null;
    if (this.browser !== browser || this.state.activeConfigId !== config.id) return null;

    const { token, signal } = this.beginAction('fill');
    this.filling = true;
    const credTag = formatCredentialTag(this.activeCredentialMode);
    const MAX_AUTO_RETRIES = 2;

    try {
      let attemptRound = 0;
      while (true) {
        if (!this.isActionAlive(token, browser, config.id)) {
          return { filled: null, aborted: true };
        }

        const retryLabel = attemptRound > 0 ? ` (auto-retry ${attemptRound}/${MAX_AUTO_RETRIES})` : '';
        this.phase = 'fill';

        // On first pass of a page (including Refill/Continue), ALWAYS let AI evaluate the page first
        // so we NEVER blindly fill a homepage newsletter box, pricing page, or login modal!
        if (attemptRound === 0 && this.discoverPage) {
          this.setState({
            status: 'running',
            paused: false,
            phase: 'fill',
            needsAttention: false,
            message: `Finding registration form for ${label} via ${routeTag}${credTag}…`
          });
          try {
            const disc = await this.discoverPage(page, config, {
              signal,
              onProgress: note => {
                if (this.isActionAlive(token, browser, config.id)) {
                  this.setState({
                    status: 'running',
                    paused: false,
                    phase: 'fill',
                    needsAttention: false,
                    message: `${label} via ${routeTag}${credTag} — ${note}`
                  });
                }
              }
            });
            if (!this.isActionAlive(token, browser, config.id) || disc?.aborted) {
              return { filled: null, aborted: true };
            }
            if (disc?.kind === 'blocked') {
              const outcomeRes = await this.applyClassifiedOutcome({
                status: 'blocked',
                reason: disc.reason || 'Access denied / IP or ASN banned',
                source: disc.viaAi ? 'ai-discovery' : 'page-discovery'
              }, config, browser, label, routeTag, { inTransition, actionToken: token });
              return { filled: null, ...outcomeRes };
            }
            if (disc?.kind === 'evaluate_outcome' && this.classifyPage) {
              this.phase = 'evaluate';
              const outcome = await this.classifyPage(page, config, {
                dialogs: this.dialogs,
                initialUrl: config.targetUrl,
                signal
              });
              if (!this.isActionAlive(token, browser, config.id)) return { filled: null, aborted: true };
              const outcomeRes = await this.applyClassifiedOutcome(outcome, config, browser, label, routeTag, { inTransition, actionToken: token });
              return { filled: null, ...outcomeRes };
            }
            if (disc?.kind === 'awaiting_email_code') {
              this.enterAwaitingEmailCode(page, config, browser, label, routeTag, disc.reason || 'Waiting for email one-time code (OTP)');
              return { filled: { filledCount: 0 }, awaitingEmailCode: true };
            }
            if (disc?.kind === 'challenge') {
              this.phase = 'waiting_manual';
              this.setState({
                status: 'running',
                paused: false,
                phase: 'waiting_manual',
                message: `Running ${label} via ${routeTag}${credTag} — Waiting for security check to finish…`
              });
              return { filled: { filledCount: 0 } };
            }
            if (disc?.found === false) {
              this.phase = 'waiting_manual';
              this.setState({
                status: 'running',
                paused: false,
                phase: 'waiting_manual',
                needsAttention: true,
                message: disc.kind === 'login'
                  ? `Running ${label} via ${routeTag}${credTag} — Login form detected (not Register); open Register manually & click Refill`
                  : `Running ${label} via ${routeTag}${credTag} — Registration form not found yet${disc.reason ? ` (${disc.reason})` : ''} — open Register & click Refill`
              });
              return { filled: { filledCount: 0 } };
            }
          } catch (discError) {
            if (!this.isActionAlive(token, browser, config.id)) {
              return { filled: null, aborted: true };
            }
            this.phase = 'waiting_manual';
            this.setState({
              status: 'running',
              paused: false,
              phase: 'waiting_manual',
              needsAttention: true,
              message: `Running ${label} via ${routeTag}${credTag} — Page evaluation error: ${discError?.message || 'Could not inspect page'} — click Refill to retry`
            });
            return { filled: { filledCount: 0 } };
          }
        }

        if (!this.isActionAlive(token, browser, config.id)) {
          return { filled: null, aborted: true };
        }

        this.setState({
          status: 'running',
          paused: false,
          phase: 'fill',
          needsAttention: false,
          message: `Filling form fields for ${label} via ${routeTag}${credTag}${retryLabel}…`
        });

        let fillSummary = '';
        let filled = null;
        try {
          filled = await this.fillPage(page, config, {
            credentialMode: this.activeCredentialMode,
            routeCountryCode: this.activeRouteCountry,
            signal,
            skipInitialWait: skipInitialWait || attemptRound > 0
          });
          if (!this.isActionAlive(token, browser, config.id) || filled?.aborted) {
            return { filled, aborted: true };
          }
          if (filled?.awaitingEmailCode) {
            this.enterAwaitingEmailCode(page, config, browser, label, routeTag, filled.reason || 'Waiting for email one-time code (OTP)');
            return { filled, awaitingEmailCode: true };
          }
          if (filled && filled.filledCount > 0) {
            const parts = [];
            if (filled.configCount) parts.push(`${filled.configCount} config`);
            if (filled.aiCount) parts.push(`${filled.aiCount} AI`);
            fillSummary = `Filled ${filled.filledCount} field${filled.filledCount === 1 ? '' : 's'} (${parts.join(' + ')})`;
            if (filled.aiWarning) fillSummary += ` · ${filled.aiWarning}`;
          } else if (forceSubmit || attemptRound > 0) {
            fillSummary = 'All fields filled';
          } else {
            fillSummary = 'Waiting for registration form (auto-fills on next step, or click Refill)';
          }
        } catch (fillError) {
          if (!this.isActionAlive(token, browser, config.id)) return { filled, aborted: true };
          fillSummary = `Autofill notice: ${fillError.message}`;
        }

        if (!this.isActionAlive(token, browser, config.id)) {
          return { filled, aborted: true };
        }

        const shouldSubmit = Boolean(
          this.submitAndClassify &&
          (forceSubmit || attemptRound > 0 || (filled && filled.filledCount > 0 && !this.autoSubmitAttempted))
        );

        if (shouldSubmit) {
          this.autoSubmitAttempted = true;
          this.phase = 'submit';
          this.setState({
            status: 'running',
            paused: false,
            phase: 'submit',
            needsAttention: false,
            message: `Running ${label} via ${routeTag}${credTag} — ${fillSummary} · Checking & submitting${retryLabel}…`
          });
          try {
            const initialUrl = typeof page.url === 'function' ? String(page.url() || '') : config.targetUrl;
            const submitResult = await this.submitAndClassify(page, config, {
              dialogs: this.dialogs,
              initialUrl,
              credentialMode: this.activeCredentialMode,
              routeCountryCode: this.activeRouteCountry,
              signal
            });
            if (!this.isActionAlive(token, browser, config.id)) {
              return { filled, aborted: true };
            }
            if (submitResult?.awaitingEmailCode) {
              this.enterAwaitingEmailCode(page, config, browser, label, routeTag, submitResult.reason || 'Waiting for email one-time code (OTP)');
              return { filled, awaitingEmailCode: true };
            }
            if (submitResult?.pausedForAntiBot) {
              this.waitingForManualSubmit = true;
              this.phase = 'waiting_manual';
              this.setState({
                status: 'running',
                paused: false,
                phase: 'waiting_manual',
                needsAttention: true,
                message: `Running ${label} via ${routeTag}${credTag} — ${fillSummary} · ${submitResult.reason || 'Complete verification & click Continue or Register'} (AI will read result)`
              });
              return { filled };
            }
            if (submitResult?.clicked === false) {
              if (this.classifyPage) {
                this.phase = 'evaluate';
                const outcome = await this.classifyPage(page, config, {
                  dialogs: this.dialogs,
                  initialUrl: config.targetUrl,
                  signal
                });
                if (!this.isActionAlive(token, browser, config.id)) return { filled, aborted: true };
                const outcomeRes = await this.applyClassifiedOutcome(outcome, config, browser, label, routeTag, { inTransition, actionToken: token });
                if (outcomeRes.handled) return { filled, ...outcomeRes };
              }
              this.waitingForManualSubmit = true;
              this.phase = 'waiting_manual';
              this.setState({
                status: 'running',
                paused: false,
                phase: 'waiting_manual',
                needsAttention: true,
                message: `Running ${label} via ${routeTag}${credTag} — ${fillSummary} · Register button not found — click Register or Evaluate Page`
              });
              return { filled };
            }
            if (submitResult?.outcome) {
              const outcomeRes = await this.applyClassifiedOutcome(submitResult.outcome, config, browser, label, routeTag, { inTransition, actionToken: token });
              if (outcomeRes.handled) return { filled, ...outcomeRes };

              if (submitResult.outcome.status === 'needs_attention') {
                if (this.needsAttentionRetries < MAX_AUTO_RETRIES) {
                  this.needsAttentionRetries++;
                  attemptRound = this.needsAttentionRetries;
                  if (typeof page.waitForTimeout === 'function') {
                    await page.waitForTimeout(350).catch(() => {});
                  }
                  continue;
                }
                // After 2 failed automatic retries, restore passwords & pause cleanly for manual fix + Continue
                await this.fillPage(page, config, { passwordsOnly: true, credentialMode: this.activeCredentialMode, signal, skipInitialWait: true }).catch(() => {});
                if (!this.isActionAlive(token, browser, config.id)) return { filled, aborted: true };
                this.waitingForManualSubmit = true;
                this.phase = 'waiting_manual';
                this.setState({
                  status: 'running',
                  paused: false,
                  phase: 'waiting_manual',
                  needsAttention: true,
                  message: `Running ${label} via ${routeTag}${credTag} — Needs attention (manual work needed after ${MAX_AUTO_RETRIES} auto-retries): ${submitResult.outcome.reason || 'Check form'} — Fix & click Continue`
                });
                return { filled };
              }
              return { filled };
            }
          } catch (submitError) {
            if (!this.isActionAlive(token, browser, config.id)) return { filled, aborted: true };
            fillSummary += ` · Submit notice: ${submitError.message}`;
            this.waitingForManualSubmit = true;
          }
        }

        if (this.isActionAlive(token, browser, config.id)) {
          const suffix = [fillSummary, navNotice ? `page load notice: ${navNotice}` : ''].filter(Boolean).join(' · ');
          this.phase = 'waiting_manual';
          this.setState({
            status: 'running',
            paused: false,
            phase: 'waiting_manual',
            message: `Running ${label} via ${routeTag}${credTag} — ${suffix}`
          });
        }
        return { filled };
      }
    } finally {
      if (this.actionToken === token) {
        this.filling = false;
        this.activeAbortController = null;
      }
    }
  }

  async runSubmitOnly(page, config, browser, label, routeTag, { inTransition = false } = {}) {
    if (!this.submitAndClassify || !page) {
      throw Error('Registration submit handler is not available.');
    }
    const { token, signal } = this.beginAction('submit');
    this.filling = true;
    const credTag = formatCredentialTag(this.activeCredentialMode);

    try {
      this.autoSubmitAttempted = true;
      this.setState({
        status: 'running',
        paused: false,
        phase: 'submit',
        needsAttention: false,
        message: `Checking fields & submitting ${label} via ${routeTag}${credTag}…`
      });

      const initialUrl = typeof page.url === 'function' ? String(page.url() || '') : config.targetUrl;
      const submitResult = await this.submitAndClassify(page, config, {
        dialogs: this.dialogs,
        initialUrl,
        credentialMode: this.activeCredentialMode,
        routeCountryCode: this.activeRouteCountry,
        signal
      });
      if (!this.isActionAlive(token, browser, config.id)) return { aborted: true };

      if (submitResult?.awaitingEmailCode) {
        this.enterAwaitingEmailCode(page, config, browser, label, routeTag, submitResult.reason || 'Waiting for email one-time code (OTP)');
        return { awaitingEmailCode: true };
      }
      if (submitResult?.pausedForAntiBot) {
        this.waitingForManualSubmit = true;
        this.phase = 'waiting_manual';
        this.setState({
          status: 'running',
          paused: false,
          phase: 'waiting_manual',
          needsAttention: true,
          message: `Running ${label} via ${routeTag}${credTag} — ${submitResult.reason || 'Complete verification & click Continue or Register'}`
        });
        return { pausedForAntiBot: true };
      }
      if (submitResult?.clicked === false) {
        if (this.classifyPage) {
          this.phase = 'evaluate';
          const outcome = await this.classifyPage(page, config, {
            dialogs: this.dialogs,
            initialUrl: config.targetUrl,
            signal
          });
          if (!this.isActionAlive(token, browser, config.id)) return { aborted: true };
          const outcomeRes = await this.applyClassifiedOutcome(outcome, config, browser, label, routeTag, { inTransition, actionToken: token });
          if (outcomeRes.handled) return outcomeRes;
        }
        this.waitingForManualSubmit = true;
        this.phase = 'waiting_manual';
        this.setState({
          status: 'running',
          paused: false,
          phase: 'waiting_manual',
          needsAttention: true,
          message: `Running ${label} via ${routeTag}${credTag} — Register button not found on page`
        });
        return { clicked: false };
      }
      if (submitResult?.outcome) {
        const outcomeRes = await this.applyClassifiedOutcome(submitResult.outcome, config, browser, label, routeTag, { inTransition, actionToken: token });
        if (outcomeRes.handled) return outcomeRes;
        if (submitResult.outcome.status === 'needs_attention') {
          this.waitingForManualSubmit = true;
          this.phase = 'waiting_manual';
          this.setState({
            status: 'running',
            paused: false,
            phase: 'waiting_manual',
            needsAttention: true,
            message: `Running ${label} via ${routeTag}${credTag} — Needs attention: ${submitResult.outcome.reason || 'Check form'}`
          });
        }
      }
      return { ok: true };
    } finally {
      if (this.actionToken === token) {
        this.filling = false;
        this.activeAbortController = null;
      }
    }
  }

  async pause() {
    if (!this.isRunning() || !this.page || !this.activeConfig) {
      throw Error('Start a Camoufox task first.');
    }
    const config = this.activeConfig;
    const seq = config.sequenceNumber ?? this.state.activeSequenceNumber ?? 1;
    const label = `#${seq} · ${config.name || config.targetUrl}`;
    const credTag = formatCredentialTag(this.activeCredentialMode);
    const checkpoint = (this.phase && !['idle', 'paused'].includes(this.phase))
      ? this.phase
      : (this.waitingForManualSubmit ? 'waiting_manual' : 'fill');

    this.paused = true;
    this.pausedPhase = checkpoint;
    this.abortActiveAction();
    this.phase = 'paused';
    this.setState({
      status: 'running',
      paused: true,
      phase: 'paused',
      message: `Paused ${label} via ${this.activeRouteTag}${credTag} — Click Continue to resume or choose an action`
    });
    return this.getState();
  }

  async resume() {
    if (!this.isRunning() || !this.page || !this.activeConfig) {
      throw Error('Start a Camoufox task first.');
    }
    if (this.awaitingEmailCode) {
      return this.continueAfterEmailCode();
    }
    const checkpoint = this.paused ? (this.pausedPhase || 'fill') : 'fill';
    this.paused = false;
    this.pausedPhase = '';
    if (checkpoint === 'evaluate' && this.classifyPage) {
      return this.evaluateCurrentPage();
    }
    if (checkpoint === 'submit' && this.submitAndClassify) {
      return this.checkAndSubmitNow();
    }
    return this.continueRun();
  }

  async fillNow() {
    if (!this.isRunning() || !this.page || !this.activeConfig) {
      throw Error('Start a Camoufox task first.');
    }
    const config = this.activeConfig;
    const seq = config.sequenceNumber ?? this.state.activeSequenceNumber ?? 1;
    const label = `#${seq} · ${config.name || config.targetUrl}`;
    this.stopOtpWatcher();
    this.awaitingEmailCode = false;
    this.paused = false;
    this.pausedPhase = '';
    this.autoSubmitAttempted = false;
    this.needsAttentionRetries = 0;
    this.waitingForManualSubmit = false;
    await this.runAutofill(this.page, config, this.browser, label, this.activeRouteTag, '', {
      inTransition: false,
      forceSubmit: true,
      interrupt: true,
      skipInitialWait: true
    });
    return this.getState();
  }

  async continueRun() {
    if (this.awaitingEmailCode) {
      return this.continueAfterEmailCode();
    }
    return this.fillNow();
  }

  async checkAndSubmitNow() {
    if (!this.isRunning() || !this.page || !this.activeConfig) {
      throw Error('Start a Camoufox task first.');
    }
    const config = this.activeConfig;
    const seq = config.sequenceNumber ?? this.state.activeSequenceNumber ?? 1;
    const label = `#${seq} · ${config.name || config.targetUrl}`;
    this.stopOtpWatcher();
    this.awaitingEmailCode = false;
    this.paused = false;
    this.pausedPhase = '';
    this.needsAttentionRetries = 0;
    this.waitingForManualSubmit = false;
    await this.runSubmitOnly(this.page, config, this.browser, label, this.activeRouteTag, {
      inTransition: false
    });
    return this.getState();
  }

  async evaluateCurrentPage() {
    if (!this.isRunning() || !this.page || !this.activeConfig) {
      throw Error('Start a Camoufox task first.');
    }
    if (!this.classifyPage) {
      throw Error('Page evaluation is not configured.');
    }
    const config = this.activeConfig;
    const browser = this.browser;
    const page = this.page;
    const seq = config.sequenceNumber ?? this.state.activeSequenceNumber ?? 1;
    const label = `#${seq} · ${config.name || config.targetUrl}`;
    const routeTag = this.activeRouteTag;
    const credTag = formatCredentialTag(this.activeCredentialMode);

    this.paused = false;
    this.pausedPhase = '';
    const { token, signal } = this.beginAction('evaluate');
    this.filling = true;

    try {
      this.setState({
        status: 'running',
        paused: false,
        phase: 'evaluate',
        needsAttention: false,
        message: `Evaluating current page for ${label} via ${routeTag}${credTag}…`
      });
      const outcome = await this.classifyPage(page, config, {
        dialogs: this.dialogs,
        initialUrl: config.targetUrl,
        signal
      });
      if (!this.isActionAlive(token, browser, config.id)) return this.getState();
      const res = await this.applyClassifiedOutcome(outcome, config, browser, label, routeTag, {
        inTransition: false,
        actionToken: token
      });
      if (!res.handled && this.isActionAlive(token, browser, config.id)) {
        this.waitingForManualSubmit = true;
        this.phase = 'waiting_manual';
        this.setState({
          status: 'running',
          paused: false,
          phase: 'waiting_manual',
          needsAttention: true,
          message: `Evaluated ${label} via ${routeTag}${credTag} — ${outcome?.status ? outcome.status.toUpperCase().replace(/_/g, ' ') : 'NEEDS ATTENTION'}: ${outcome?.reason || 'No clear registration outcome on current page'}`
        });
      }
      return this.getState();
    } finally {
      if (this.actionToken === token) {
        this.filling = false;
        this.activeAbortController = null;
      }
    }
  }

  async launchAttempt(config, attempt, token) {
    // Always close any previous Camoufox browser so each config/route launches
    // a dedicated browser instance with its own proxy settings and clean cookies.
    await this.closeBrowserOnly();
    const myAttemptToken = this.attemptToken;

    if (!config) {
      this.sequenceActive = false;
      this.activeCredentialMode = 'primary';
      this.activeRouteIndex = 0;
      this.blockedAttempts = [];
      this.setState({
        status: 'idle',
        message: 'All tasks processed — no more NOT STARTED configs.',
        activeConfigId: null,
        activeSequenceNumber: null,
        activeConfigName: '',
        activeUrl: '',
        activeRouteName: '',
        activeRouteScheme: '',
        activeRouteIp: '',
        activeCredentialMode: 'primary',
        activeRouteIndex: 0,
        needsAttention: false,
        paused: false,
        phase: 'idle'
      });
      return { finalized: true };
    }

    const seq = config.sequenceNumber ?? 1;
    const label = `#${seq} · ${config.name || config.targetUrl}`;
    const startIndex = attempt?.startIndex ?? 0;
    const directOnly = Boolean(attempt?.directOnly);
    const priorityOverride = Array.isArray(attempt?.priorityOverride) ? attempt.priorityOverride : null;
    const credentialMode = normalizeCredentialMode(attempt?.credentialMode);
    const isRotation = Boolean(attempt?.isRotation);
    const credTag = formatCredentialTag(credentialMode);

    let route = null;
    try {
      const mod = await this.loadModule();
      const launchFn = mod.Camoufox ?? mod.Camoucat;
      if (typeof launchFn !== 'function') {
        throw Error('Camoucat package is missing the Camoufox launcher.');
      }

      this.activeCredentialMode = credentialMode;
      this.setState({
        status: 'starting',
        activeConfigId: config.id,
        activeSequenceNumber: seq,
        activeConfigName: config.name || '',
        activeUrl: config.targetUrl || '',
        activeRouteName: '',
        activeRouteScheme: '',
        activeRouteIp: '',
        activeCredentialMode: credentialMode,
        activeRouteIndex: startIndex,
        message: credentialMode !== 'primary'
          ? (directOnly
              ? `Switching ${label} to Direct with ${formatCredentialLabel(credentialMode)} credentials…`
              : `Switching ${label} to route #${startIndex + 1} with ${formatCredentialLabel(credentialMode)} credentials…`)
          : isRotation
            ? `Rotating ${label} to connection route #${startIndex + 1}…`
            : `Selecting connection route for ${label}…`
      });

      try {
        route = await this.resolveRoute(config, note => {
          this.setState({
            status: 'starting',
            message: `${label}: ${note}`
          });
        }, { startIndex, directOnly, priorityOverride });
      } catch (routeError) {
        if (isRotation) {
          const fallbacks = getFallbackCredentialsList(config);
          const nextFallbackIdx = credentialModeToFallbackIndex(credentialMode) + 1;
          if (nextFallbackIdx < fallbacks.length) {
            const nextMode = fallbackIndexToCredentialMode(nextFallbackIdx);
            const nextSpec = getRoutesSpecForCredentialMode(config, nextMode);
            this.blockedAttempts.push({
              routeTag: `Remaining routes (#${startIndex + 1}+)`,
              credentialMode,
              reason: routeError.message
            });
            return {
              nextFallback: {
                startIndex: 0,
                directOnly: nextSpec.directOnly,
                priorityOverride: nextSpec.priorityOverride,
                credentialMode: nextMode
              },
              lastBlockedOutcome: attempt?.lastBlockedOutcome ?? { status: 'blocked', reason: routeError.message }
            };
          }
          await this.finalizeBlocked(config, attempt?.lastBlockedOutcome, this.activeRouteTag, routeError.message);
          return { finalized: true };
        }
        throw routeError;
      }

      if (this.stopRequested || token !== this.runToken) {
        if (route?.cleanup) await route.cleanup().catch(() => {});
        return { aborted: true };
      }

      const resolvedIndex = Number.isInteger(route?.priorityIndex) ? route.priorityIndex : startIndex;
      this.activeRouteIndex = resolvedIndex;
      this.activeRouteProfileId = route?.profileId ?? null;

      let installedVersion = '';
      try {
        if (typeof mod.installedVerStr === 'function') {
          installedVersion = mod.installedVerStr() || '';
        }
      } catch {
        installedVersion = '';
      }

      const routeTag = formatRouteTag(route);
      if (!installedVersion) {
        this.setState({
          status: 'installing',
          message: `Downloading Camoufox browser for ${label} via ${routeTag}${credTag}…`,
          version: '',
          activeRouteName: route.name || '',
          activeRouteScheme: route.scheme || '',
          activeRouteIp: route.ip || '',
          activeCredentialMode: credentialMode,
          activeRouteIndex: resolvedIndex
        });
      } else {
        this.setState({
          status: 'starting',
          message: `Starting Camoufox for ${label} via ${routeTag}${credTag}…`,
          version: installedVersion,
          activeRouteName: route.name || '',
          activeRouteScheme: route.scheme || '',
          activeRouteIp: route.ip || '',
          activeCredentialMode: credentialMode,
          activeRouteIndex: resolvedIndex
        });
      }

      const launchArgs = { headless: false };
      if (route.proxy) launchArgs.proxy = route.proxy;
      if (config.timezone) launchArgs.config = { timezone: config.timezone };
      const bounds = this.getWindowBounds?.();
      if (bounds && bounds.width >= 800 && bounds.height >= 600) {
        launchArgs.window = [bounds.width, bounds.height];
        const sw = Math.max(bounds.width, bounds.screenWidth || bounds.width);
        const sh = Math.max(bounds.height, bounds.screenHeight || bounds.height);
        launchArgs.screen = {
          minWidth: Math.max(800, Math.floor(sw * 0.9)),
          maxWidth: sw,
          minHeight: Math.max(600, Math.floor(sh * 0.9)),
          maxHeight: sh
        };
      }

      await prepareMacCamoucat(mod, {
        onProgress: note => {
          this.setState({
            status: 'installing',
            message: `${label}: ${note}`
          });
        }
      });

      const browser = await launchFn(launchArgs);
      if (this.stopRequested || token !== this.runToken) {
        await browser.close?.().catch(() => {});
        if (route?.cleanup) await route.cleanup().catch(() => {});
        return { aborted: true };
      }
      this.browser = browser;
      this.routeCleanup = route.cleanup ?? null;
      this.page = null;

      let version = installedVersion;
      try {
        if (!version && typeof mod.installedVerStr === 'function') {
          version = mod.installedVerStr() || '';
        }
      } catch {
        // ignore
      }

      browser.once?.('disconnected', () => {
        if (this.browser === browser) {
          const cleanup = this.routeCleanup;
          this.runToken++;
          this.browser = null;
          this.page = null;
          this.routeCleanup = null;
          this.sequenceActive = false;
          this.activeCredentialMode = 'primary';
          this.activeRouteIndex = 0;
          this.blockedAttempts = [];
          if (cleanup) cleanup().catch(() => {});
          this.setState({
            status: 'idle',
            message: '',
            version,
            activeConfigId: null,
            activeSequenceNumber: null,
            activeConfigName: '',
            activeUrl: '',
            activeRouteName: '',
            activeRouteScheme: '',
            activeRouteIp: '',
            activeCredentialMode: 'primary',
            activeRouteIndex: 0
          });
        }
      });

      let page;
      try {
        page = await browser.newPage();
        this.page = page;
        page?.once?.('close', () => {
          if (this.page === page) this.page = null;
          setTimeout(() => {
            if (this.browser !== browser) return;
            const contexts = browser.contexts?.() ?? [];
            const hasPages = contexts.some(ctx => (ctx.pages?.() ?? []).length > 0);
            if (!hasPages) {
              browser.close?.().catch(() => {});
            }
          }, 250);
        });
      } catch (pageError) {
        await this.closeBrowserOnly();
        throw pageError;
      }

      this.sequenceActive = true;
      this.activeConfig = config;
      this.activeRouteTag = routeTag;
      this.activeRouteCountry = route.countryCode || '';
      this.activeCredentialMode = credentialMode;
      this.dialogs = [];
      this.stopOtpWatcher();
      this.awaitingEmailCode = false;
      this.waitingForManualSubmit = false;
      this.autoSubmitAttempted = false;
      page.on?.('dialog', async dialog => {
        try {
          const msg = dialog.message?.();
          if (msg) this.dialogs.push(String(msg));
          await dialog.accept?.();
        } catch {
          // ignore
        }
      });
      this.setState({
        status: 'running',
        version,
        activeConfigId: config.id,
        activeSequenceNumber: seq,
        activeConfigName: config.name || '',
        activeUrl: config.targetUrl || '',
        activeRouteName: route.name || '',
        activeRouteScheme: route.scheme || '',
        activeRouteIp: route.ip || '',
        activeCredentialMode: credentialMode,
        activeRouteIndex: resolvedIndex,
        message: `Opening ${label} via ${routeTag}${credTag} — ${config.targetUrl}`
      });

      let navNotice = '';
      let navFatalNetworkError = '';
      if (config.targetUrl && typeof page.goto === 'function') {
        try {
          await page.goto(config.targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        } catch (navError) {
          navNotice = navError?.message || String(navError || '');
          const isNetErr = /(NS_ERROR_NET_TIMEOUT|NS_ERROR_CONNECTION_REFUSED|NS_ERROR_PROXY_CONNECTION_REFUSED|NS_ERROR_NET_RESET|NS_ERROR_NET_INTERRUPT|NS_ERROR_UNKNOWN_HOST|PR_CONNECT_RESET_ERROR|PR_END_OF_FILE_ERROR|SEC_ERROR_|SSL_ERROR_|ERR_TIMED_OUT|ERR_CONNECTION_|ERR_PROXY_|Timeout\s+\d+ms\s+exceeded)/i.test(navNotice);
          if (isNetErr) {
            // Confirm page didn't actually load usable content before rotating on timeout/network error
            let loadedUsableContent = false;
            if (typeof page.evaluate === 'function') {
              loadedUsableContent = await page.evaluate(() => {
                const url = String(window.location?.href || '');
                const title = String(document.title || '');
                const text = String(document.body?.innerText || '').trim();
                if (/^about:(blank|neterror)/i.test(url)) return false;
                if (/(problem loading page|the connection has timed out|taking too long to respond|unable to connect|the connection was reset|the proxy server is refusing connections)/i.test(`${title} ${text}`)) {
                  return false;
                }
                return text.length > 200;
              }).catch(() => false);
            }
            if (!loadedUsableContent) {
              navFatalNetworkError = navNotice.slice(0, 160);
            }
          }
        }
      }

      if (navFatalNetworkError) {
        const netOutcome = await this.applyClassifiedOutcome({
          status: 'blocked',
          reason: `Connection failed / timed out on ${routeTag}: ${navFatalNetworkError}`,
          source: 'network-timeout'
        }, config, browser, label, routeTag, { inTransition: true });
        if (netOutcome.nextFallback) {
          return {
            nextFallback: netOutcome.nextFallback,
            lastBlockedOutcome: netOutcome.lastBlockedOutcome
          };
        }
        if (netOutcome.finalized) {
          return { finalized: true };
        }
      }

      if (this.fillPage) {
        let pendingLoadDuringInitialFill = false;
        let initialFillActive = true;
        // Watch subsequent page loads (including Cloudflare challenge redirects that complete during or after initial fill):
        // - If waiting for manual submit (after CAPTCHA), classify the post-submit response!
        // - Otherwise (e.g. Cloudflare -> form or Step 1 rules -> Step 2 form), auto-fill the newly loaded form!
        page.on?.('load', () => {
          if (this.rotating || this.attemptToken !== myAttemptToken || this.paused || this.stopRequested || this.browser !== browser || this.state.activeConfigId !== config.id) return;
          if (initialFillActive) {
            if (!this.autoSubmitAttempted) pendingLoadDuringInitialFill = true;
            return;
          }
          if (this.waitingForManualSubmit && this.classifyPage && !this.filling) {
            this.stopOtpWatcher();
            const wasAwaitingOtp = this.awaitingEmailCode;
            this.awaitingEmailCode = false;
            this.waitingForManualSubmit = false;
            // If we never even submitted a registration form yet (e.g. user manually clicked
            // Sign up -> Sign up using email), do NOT evaluate the new empty form as "finished" — autofill it!
            if (!this.autoSubmitAttempted && !wasAwaitingOtp && this.fillPage) {
              void this.runAutofill(page, config, browser, label, routeTag, '', {
                inTransition: false,
                interrupt: true,
                skipInitialWait: false
              }).catch(() => {});
              return;
            }
            const { token: loadToken, signal: loadSignal } = this.beginAction('evaluate');
            this.filling = true;
            void (async () => {
              let retryAfterManualAttention = false;
              let fillNextStepAfterOtp = false;
              try {
                // Brief settle wait so fast Direct post-submit redirects / AJAX popups / Cloudflare
                // checks finish rendering before AI evaluates the response!
                if (typeof page.waitForTimeout === 'function') {
                  await page.waitForTimeout(1100).catch(() => {});
                }
                if (!this.isActionAlive(loadToken, browser, config.id) || this.rotating || this.attemptToken !== myAttemptToken) return;
                this.setState({
                  status: 'running',
                  paused: false,
                  phase: 'evaluate',
                  needsAttention: false,
                  message: `Analyzing registration response for ${label} with Gemini…`
                });
                const outcome = await this.classifyPage(page, config, {
                  dialogs: this.dialogs,
                  initialUrl: config.targetUrl,
                  signal: loadSignal
                });
                if (!this.isActionAlive(loadToken, browser, config.id) || this.rotating || this.attemptToken !== myAttemptToken) return;
                const res = await this.applyClassifiedOutcome(outcome, config, browser, label, routeTag, { inTransition: false, actionToken: loadToken });
                if (!res.handled && outcome?.status === 'needs_attention' && this.isActionAlive(loadToken, browser, config.id)) {
                  if (wasAwaitingOtp && this.fillPage) {
                    fillNextStepAfterOtp = true;
                  } else if (this.needsAttentionRetries < 2 && this.fillPage && this.submitAndClassify) {
                    this.needsAttentionRetries++;
                    retryAfterManualAttention = true;
                  } else {
                    this.waitingForManualSubmit = true;
                    this.phase = 'waiting_manual';
                    if (this.fillPage) {
                      await this.fillPage(page, config, { passwordsOnly: true, credentialMode: this.activeCredentialMode, signal: loadSignal, skipInitialWait: true }).catch(() => {});
                    }
                    if (this.isActionAlive(loadToken, browser, config.id)) {
                      this.setState({
                        status: 'running',
                        paused: false,
                        phase: 'waiting_manual',
                        needsAttention: true,
                        message: `Running ${label} via ${routeTag} — Needs attention (manual work needed): ${outcome.reason || 'Check form'} — Fix & click Continue or Register`
                      });
                    }
                  }
                }
              } catch {
                // ignore transient nav error
              } finally {
                if (this.actionToken === loadToken) {
                  this.filling = false;
                  this.activeAbortController = null;
                }
              }
              if (fillNextStepAfterOtp && this.isActionAlive(loadToken, browser, config.id)) {
                this.autoSubmitAttempted = false;
                void this.runAutofill(page, config, browser, label, routeTag, '', {
                  inTransition: false,
                  interrupt: true,
                  skipInitialWait: true
                }).catch(() => {});
              } else if (retryAfterManualAttention && this.isActionAlive(loadToken, browser, config.id)) {
                void this.runAutofill(page, config, browser, label, routeTag, '', {
                  inTransition: false,
                  forceSubmit: true,
                  interrupt: true,
                  skipInitialWait: true
                }).catch(() => {});
              }
            })();
            return;
          }
          void this.runAutofill(page, config, browser, label, routeTag, '', { inTransition: false }).catch(() => {});
        });

        let fillStep = await this.runAutofill(page, config, browser, label, routeTag, navNotice, {
          inTransition: true
        });
        if (pendingLoadDuringInitialFill && (!fillStep?.filled || fillStep.filled.filledCount === 0) && !fillStep?.nextFallback && !fillStep?.finalized) {
          pendingLoadDuringInitialFill = false;
          fillStep = await this.runAutofill(page, config, browser, label, routeTag, '', {
            inTransition: true
          });
        }
        initialFillActive = false;
        if (fillStep?.nextFallback) {
          return {
            nextFallback: fillStep.nextFallback,
            lastBlockedOutcome: fillStep.lastBlockedOutcome
          };
        }
        if (fillStep?.finalized) {
          return { finalized: true };
        }
      } else if (this.browser === browser && this.state.activeConfigId === config.id) {
        this.setState({
          status: 'running',
          message: navNotice
            ? `Running ${label} via ${routeTag}${credTag} — page load notice: ${navNotice}`
            : `Running ${label} via ${routeTag}${credTag} — ${config.targetUrl}`
        });
      }
      return { running: true };
    } catch (error) {
      if (route?.cleanup && this.routeCleanup !== route.cleanup) {
        await route.cleanup().catch(() => {});
      }
      await this.closeBrowserOnly();
      this.sequenceActive = false;
      this.activeCredentialMode = 'primary';
      this.activeRouteIndex = 0;
      this.blockedAttempts = [];
      const message = error?.message || 'Could not start Camoufox.';
      this.setState({
        status: 'error',
        message,
        activeConfigId: null,
        activeSequenceNumber: null,
        activeConfigName: '',
        activeUrl: '',
        activeRouteName: '',
        activeRouteScheme: '',
        activeRouteIp: '',
        activeCredentialMode: 'primary',
        activeRouteIndex: 0,
        needsAttention: false,
        paused: false,
        phase: 'idle'
      });
      throw Error(message);
    }
  }

  async launchForConfig(config, initialAttempt = null) {
    const isRotation = Boolean(initialAttempt?.isRotation);
    if (!isRotation) {
      this.stopRequested = false;
      this.runToken++;
      this.blockedAttempts = [];
      this.activeCredentialMode = 'primary';
      this.activeRouteIndex = 0;
    }
    const token = this.runToken;
    let attempt = initialAttempt ?? {
      startIndex: 0,
      directOnly: false,
      credentialMode: 'primary',
      isRotation: false,
      lastBlockedOutcome: null
    };

    while (true) {
      if (this.stopRequested || token !== this.runToken) {
        return this.getState();
      }
      const step = await this.launchAttempt(config, attempt, token);
      if (step?.nextFallback) {
        attempt = {
          ...step.nextFallback,
          isRotation: true,
          lastBlockedOutcome: step.lastBlockedOutcome ?? attempt.lastBlockedOutcome
        };
        continue;
      }
      return this.getState();
    }
  }

  enqueue(fn) {
    const task = this.transition.then(fn);
    this.transition = task.catch(() => {});
    return task;
  }

  start(config = null) {
    if (!config) {
      return Promise.reject(Error('No config with NOT STARTED status found. Add a config or set one to NOT STARTED.'));
    }
    return this.enqueue(async () => {
      if (this.isRunning() && this.state.activeConfigId === config.id) {
        return { ...this.getState(), alreadyRunning: true };
      }
      return this.launchForConfig(config);
    });
  }

  syncSequence(configs = []) {
    return this.enqueue(async () => {
      if (!this.isActive()) return this.getState();

      const activeId = this.state.activeConfigId;
      if (activeId) {
        const current = configs.find(c => c.id === activeId);
        if (current && current.status === 'not_started') {
          this.activeConfig = current;
          const seq = current.sequenceNumber ?? 1;
          if (seq !== this.state.activeSequenceNumber || current.name !== this.state.activeConfigName) {
            const label = `#${seq} · ${current.name || current.targetUrl}`;
            const routeTag = formatRouteTag({
              name: this.state.activeRouteName || 'Direct',
              scheme: this.state.activeRouteScheme || 'direct',
              ip: this.state.activeRouteIp || ''
            });
            const credTag = formatCredentialTag(this.activeCredentialMode);
            this.setState({
              activeSequenceNumber: seq,
              activeConfigName: current.name || '',
              message: `Running ${label} via ${routeTag}${credTag} — ${current.targetUrl}`
            });
          }
          return this.getState();
        }
      }

      // Active config became FINISHED, WAITING FOR VERIFICATION, BLOCKED, or was removed:
      // close the old Camoufox instance and launch a fresh Camoufox configured for the next NOT STARTED config.
      const next = findNextRunnableConfig(configs);
      return this.launchForConfig(next);
    });
  }

  stop() {
    this.stopRequested = true;
    this.paused = false;
    this.pausedPhase = '';
    this.runToken++;
    this.abortActiveAction();
    return this.enqueue(async () => {
      this.sequenceActive = false;
      this.activeCredentialMode = 'primary';
      this.activeRouteIndex = 0;
      this.blockedAttempts = [];
      await this.closeBrowserOnly();
      this.setState({
        status: 'idle',
        message: '',
        activeConfigId: null,
        activeSequenceNumber: null,
        activeConfigName: '',
        activeUrl: '',
        activeRouteName: '',
        activeRouteScheme: '',
        activeRouteIp: '',
        activeCredentialMode: 'primary',
        activeRouteIndex: 0,
        needsAttention: false,
        paused: false,
        phase: 'idle'
      });
      return this.getState();
    });
  }
}

module.exports = {
  CamoufoxManager,
  buildCamoufoxProxy,
  formatRouteTag,
  hasSecondaryCredentials,
  prepareMacCamoucat,
  resolveConfigRoute
};
