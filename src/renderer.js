const $ = id => document.getElementById(id);
const api = window.desk;
let workspace = {
  chrome: false,
  profiles: [],
  automationConfigs: [],
  camoufox: {status: 'idle', message: '', version: '', activeConfigId: null, activeSequenceNumber: null, activeConfigName: '', activeUrl: '', activeRouteName: '', activeRouteScheme: '', activeRouteIp: '', activeCredentialMode: 'primary', activeRouteIndex: 0, needsAttention: false, paused: false, phase: 'idle'},
  loginSessions: [],
  aiSettings: {enabled: true, provider: 'builtin', baseUrl: '', model: 'gemini-2.5-flash', hasApiKey: false}
};
let view = 'profiles';
let editing;
let noticeTimeout;
let refreshId = 0;
const pending = new Map();
const browserNames = {brave:'Brave', chrome:'Google Chrome', chromium:'Chromium', edge:'Microsoft Edge', tor:'Tor Browser'};
const regularBrowsers = ['brave','chrome','chromium','edge'];
function preferredBrowser(profile) {
  return profile?.browser ?? regularBrowsers.find(key => workspace[key]) ?? 'chrome';
}
const torWarning = 'Brave and Chrome via Tor can reveal identifying information and store cookies. For anonymity, use Tor Browser.';

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

function icon(name) {
  const node = element('i', 'ti ti-' + name);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function notify(message, error = false) {
  clearTimeout(noticeTimeout);
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.toggle('error', error);
  toast.hidden = false;
  noticeTimeout = setTimeout(() => {toast.hidden = true;}, error ? 8500 : 4200);
}

async function refresh() {
  const current = ++refreshId;
  try {
    const snapshot = await api.read();
    if (current !== refreshId) return;
    workspace = snapshot;
    render();
  } catch (error) {
    notify(error.message, true);
  }
}

function action(label, symbol, handler, disabled, primary = false) {
  const button = element('button', primary ? 'btn btn-sm btn-primary' : 'icon-button');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.disabled = disabled;
  button.append(icon(symbol));
  if (primary) button.append(document.createTextNode(label));
  button.addEventListener('click', handler);
  return button;
}

async function run(profile, fn, message) {
  pending.set(profile.id, fn);
  render();
  try {
    const value = await fn(profile.id);
    if (message) notify(message(value));
  } catch (error) {
    notify(error.message, true);
  } finally {
    pending.delete(profile.id);
    await refresh();
  }
}

const countryNames = new Intl.DisplayNames(['en'], {type:'region'});

function ipLocation(result) {
  const box = element('div', 'ip-location');
  if (result.location === undefined) {
    box.append(element('span', 'meta', 'Looking up location…'));
    return box;
  }
  const location = result.location ?? {};
  const code = location.country || result.country;
  const country = /^[A-Z]{2}$/.test(code) ? countryNames.of(code) : '';
  for (const [label, value] of [['Country', country], ['State', location.state], ['City', location.city], ['ZIP code', location.zip]]) {
    const field = element('span', 'ip-field');
    field.append(element('span', 'ip-label', label), document.createTextNode(value || '—'));
    box.append(field);
  }
  return box;
}

function chooseBrowser(profile, phoneSize = false) {
  const dialog = $('browser-picker');
  const tor = profile.scheme === 'tor';
  const keys = tor ? ['tor', 'brave', 'chrome'] : [...regularBrowsers];
  const preferred = tor ? profile.torBrowser ?? 'tor' : preferredBrowser(profile);
  keys.sort((a,b) => Number(b === preferred) - Number(a === preferred));
  $('browser-profile').textContent = profile.name + ' · ' + (tor ? 'Tor' : profile.scheme.toUpperCase());
  $('browser-privacy').textContent = tor ? torWarning : 'Each browser keeps separate cookies and browsing data for this profile.';
  const note = $('browser-install-note');
  note.hidden = keys.every(key => workspace[key] || key === 'edge' || key === 'chromium');
  note.textContent = workspace.hostOs === 'macOS'
    ? 'Install & Open downloads the selected browser over your regular connection and installs it in ~/Applications.'
    : 'Install & Open uses WinGet over your regular connection. Selecting it accepts the browser and source agreements. Windows may ask for approval.';
  const options = $('browser-options');
  options.replaceChildren();
  for (const key of keys) {
    const installed = Boolean(workspace[key]);
    const manual = !installed && (key === 'edge' || key === 'chromium' || (key === 'tor' && workspace.hostOs !== 'macOS'));
    const button = element('button', 'browser-option');
    button.disabled = manual;
    button.type = 'button';
    button.dataset.browser = key;
    const label = element('span');
    label.append(element('strong', '', browserNames[key] + (tor && key !== 'tor' ? ' via Tor' : '')),
      element('span', 'meta', installed ? 'Installed' : 'Not installed'));
    button.append(icon({brave:'shield-check', chrome:'brand-chrome', tor:'brand-firefox',edge:'brand-edge',chromium:'browser'}[key]), label,
      element('b', '', manual ? 'Install manually' : installed ? 'Open' : 'Install & Open'));
    button.addEventListener('click', () => {
      dialog.close();
      if (phoneSize) $('android').close();
      run(profile, id => api.open(id, key, !installed && !manual, phoneSize));
    });
    options.append(button);
  }
  dialog.showModal();
  (options.querySelector('[data-browser="' + keys.find(key => workspace[key]) + '"]') ?? $('browser-cancel')).focus();
}

$('browser-cancel').addEventListener('click', () => $('browser-picker').close());

function profileRow(profile) {
  const tor = profile.scheme === 'tor';
  const browser = browserNames[profile.activeBrowser] ?? 'Browser';
  const busy = pending.has(profile.id);
  const testing = pending.get(profile.id) === api.test;
  const row = element('tr', tor ? 'tor-row' : '');
  const title = element('td');
  const name = element('div', 'profile-label');
  name.append(element('span', 'avatar-mark', Array.from(profile.name).slice(0, 2).join('').toUpperCase()));
  const labels = element('div');
  labels.append(element('strong', '', profile.name), element('span', profile.running ? 'meta running' : 'meta', profile.running ? browser + ' open' : 'Closed'));
  if (profile.notes) {
    const note = element('span', 'meta profile-note', profile.notes);
    note.title = profile.notes;
    labels.append(note);
  }
  name.append(labels);
  title.append(name);

  const connection = element('td');
  connection.append(element('strong', '', tor ? 'Tor' : profile.scheme === 'direct' ? 'Direct' : profile.scheme.toUpperCase()));
  if (tor) connection.append(element('span', 'meta', profile.torExit === 'us' ? 'US exits only' : 'Any country'));
  if (profile.host) connection.append(element('span', 'meta', profile.host + ':' + profile.port));

  const checked = element('td');
  if (tor && profile.result?.progress) {
    const progress = profile.result.progress;
    checked.append(element('span', 'meta', progress === '100%' ? 'Checking exit IP…' : 'Connecting to Tor · ' + progress));
  } else if (tor && busy) {
    checked.append(element('span', 'meta', testing ? 'Testing connection…' : profile.running ? 'Requesting a new circuit…' : 'Connecting to Tor…'));
  } else if (profile.result?.ip) {
    const details = element('span', 'meta', profile.result.duration + ' ms · ' + new Date(profile.result.checkedAt).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}));
    if (tor) details.append(document.createTextNode(' · Tor sample ' + (profile.result.country || '')));
    checked.append(element('strong', '', profile.result.ip), details, ipLocation(profile.result));
    if (profile.result.warning) {
      const source = element('span', 'meta', 'Verified via ' + new URL(profile.result.source).hostname);
      source.title = profile.result.warning;
      checked.append(source);
    }
  } else if (profile.result?.error) {
    checked.append(element('span', 'meta failed', profile.result.error));
  } else if (tor) {
    checked.append(element('span', 'meta', workspace.tor ? 'Not checked' : workspace.hostOs === 'macOS' ? 'Tor setup required' : 'Tor Browser not found'));
  } else {
    checked.append(element('span', 'meta', 'Not checked'));
  }

  const controls = element('td');
  const buttons = element('div', 'actions');
  buttons.append(action('Test connection', 'activity', () => run(profile, api.test, result => 'Connection verified · ' + result.ip), busy));
  if (!tor) buttons.append(action('Network and privacy diagnostics', 'shield-check', () => showDiagnostics(profile), busy));
  buttons.append(
    action('Edit profile', 'pencil', () => showEditor(profile), busy || profile.running),
    action('Remove profile', 'trash', () => askRemove(profile), busy || profile.running)
  );
  if (!tor) {
    if (view === 'profiles') {
      buttons.append(action('Open in Android', 'device-mobile', () => showAndroid(profile), busy));
    }
    const toolsButton = action('SSH Tools', 'tool', () => showTools(profile), busy);
    toolsButton.className = 'btn btn-sm tools-button';
    toolsButton.append(document.createTextNode('Tools'));
    buttons.append(toolsButton);
  } else {
    const rotate = action('Rotate IP', 'refresh', () => run(profile, api.rotateTor, result => {
      const label = !result.previous ? 'Tor sample' : result.ip === result.previous ? 'Same sampled IP' : 'New sampled IP';
      return label + ' · ' + result.ip + ' · Reload open tabs';
    }), busy || !profile.running, true);
    rotate.className = 'btn btn-sm rotate-button';
    rotate.title = profile.running ? 'Request new circuits. Active transfers may stop. Reload tabs afterward.' : 'Open the profile first';
    buttons.append(rotate);
  }
  const label = profile.running ? 'Running' : busy && !testing ? 'Opening…' : 'Open';
  buttons.append(action(label, profile.running ? 'check' : 'external-link', () => chooseBrowser(profile), busy || profile.running, true));
  controls.append(buttons);
  row.append(title, connection, checked, controls);
  return row;
}

function render() {
  const profiles = workspace.profiles;
  const proxied = profiles.filter(profile => profile.scheme !== 'direct' && profile.scheme !== 'tor');
  const connections = view === 'connections';
  const automation = view === 'automation';
  const settings = view === 'settings';
  const nonProfiles = automation || settings;
  const setup = $('tor-setup');
  setup.hidden = nonProfiles || !workspace.torSetup || workspace.tor;
  setup.textContent = workspace.torSetup?.message ?? '';
  setup.classList.toggle('failed', !workspace.torSetup?.running);
  const list = connections ? profiles.filter(profile => profile.scheme !== 'direct') : profiles;
  const query = $('search').value.trim().toLowerCase();
  const shown = list.filter(profile => [profile.name, profile.notes, profile.host, profile.scheme, profile.result?.ip].some(value => value?.toLowerCase().includes(query)));

  const setupMessages = Object.values(workspace.browserSetup ?? {}).filter(Boolean);
  $('browser-setup').hidden = nonProfiles || !setupMessages.length;
  $('browser-setup').textContent = setupMessages.join(' · ');
  const detected = regularBrowsers.filter(key => workspace[key]).map(key => browserNames[key]);
  $('chrome-state').classList.toggle('missing', !detected.length);
  $('chrome-label').textContent = detected.length ? detected.join(' & ') + ' detected' : 'Open to install a browser';
  $('count-profiles').textContent = profiles.length;
  $('count-running').textContent = profiles.filter(profile => profile.running).length;
  $('count-proxies').textContent = proxied.length;
  $('crumb-view').textContent = settings ? 'Settings' : automation ? 'Automation' : connections ? 'Connections' : 'Profiles';
  $('heading').textContent = settings ? 'Settings' : automation ? 'Automation' : connections ? 'Connections' : 'Browser profiles';
  $('description').textContent = settings
    ? 'Configure your Google Gemini API key and model for smart form filling.'
    : automation
      ? 'Create registration configs, parse page HTML fields, and set connection fallback order.'
      : connections ? 'Check routing and exit IP for proxy and Tor profiles.' : 'Manage browser profiles and Tor connections.';

  $('import-proxies').hidden = nonProfiles;
  $('new-profile').hidden = nonProfiles;
  $('automation-start').hidden = !automation;
  $('add-automation-config').hidden = !automation;
  $('profiles-overview').hidden = nonProfiles;
  $('automation-overview').hidden = !automation;
  $('profiles-card').hidden = nonProfiles;
  $('automation-section').hidden = !automation;
  $('settings-section').hidden = !settings;
  $('settings-backup-section').hidden = !settings;
  $('profiles-footnote').hidden = nonProfiles;
  $('automation-footnote').hidden = !automation;
  if (!automation) {
    $('automation-camoufox-banner').hidden = true;
    $('automation-login-banner').hidden = true;
  }

  if (settings) {
    renderSettings(false);
    return;
  }

  if (automation) {
    renderAutomation(false);
    return;
  }

  $('table-heading').textContent = connections ? 'Proxy and Tor profiles' : 'All profiles';
  $('rows').replaceChildren(...shown.map(profileRow));
  $('table-wrap').hidden = !shown.length;
  $('empty').hidden = Boolean(shown.length);
  $('empty-create').hidden = Boolean(list.length);
  $('empty-title').textContent = list.length ? 'No matches' : connections ? 'No connections yet' : 'Create your first profile';
  $('empty-description').textContent = list.length ? 'Try a different search.' : connections ? 'Add a proxy or Tor profile.' : 'Choose a connection to get started.';
}

function updateFields() {
  const form = $('profile-form');
  const tor = form.scheme.value === 'tor';
  const hasProxy = !tor && form.scheme.value !== 'direct';
  $('tor-info').hidden = !tor;
  $('browser-default').hidden = tor;
  $('browser').disabled = tor;
  $('tor-status').textContent = workspace.tor ? 'Tor Browser detected' : workspace.hostOs === 'macOS'
    ? 'Saving installs Tor Browser in ~/Applications. The download uses your regular connection.'
    : 'All Tor modes require Tor Browser on the Desktop (Windows).';
  $('tor-help').textContent = $('tor-browser').value !== 'tor' ? torWarning : 'Tor Browser isolates sites. Each browser uses a separate data folder.';
  $('advanced').hidden = tor;
  for (const field of $('advanced').querySelectorAll('input, textarea, select')) field.disabled = tor;
  if (!tor) updateWindowFields();
  $('proxy-fields').hidden = !hasProxy;
  form.host.required = hasProxy;
  form.port.required = hasProxy;
  for (const field of ['host', 'port', 'username', 'password', 'clearPassword', 'changeIpUrl', 'clearChangeIpUrl']) {
    form.elements[field].disabled = !hasProxy;
  }
}

function showEditor(profile) {
  const form = $('profile-form');
  form.reset();
  editing = profile;
  const isTor = profile?.scheme === 'tor';
  for (const option of form.scheme.options) {
    option.disabled = false;
  }
  $('browser').value = preferredBrowser(profile);
  $('tor-browser').value = profile?.torBrowser ?? 'tor';
  $('tor-exit').value = isTor ? profile.torExit ?? 'any' : 'us';
  $('tor-notes').value = profile?.notes ?? '';
  $('editor-title').textContent = profile ? 'Edit profile' : 'New profile';
  $('form-error').hidden = true;
  $('clear-wrap').hidden = !profile?.hasPassword;
  $('clear-rotation-wrap').hidden = !profile?.hasChangeIpUrl;
  $('host-os').textContent = workspace.hostOs ?? 'Unknown';
  $('advanced').open = false;
  form.password.placeholder = profile?.hasPassword ? 'Saved password' : 'Optional';
  form.elements.changeIpUrl.placeholder = profile?.hasChangeIpUrl ? 'Saved URL' : 'Optional';
  if (profile) {
    for (const field of ['name', 'scheme', 'host', 'port', 'username', 'notes', 'windowWidth', 'windowHeight',
      'scaleFactor', 'browserLanguage', 'qaUserAgent', 'qaTimezone', 'qaLatitude', 'qaLongitude']) {
      form.elements[field].value = profile[field] ?? '';
    }
    form.elements.startupUrls.value = (profile.startupUrls ?? []).join('\n');
    form.elements.preferredLanguages.value = (profile.preferredLanguages ?? []).join(', ');
    form.elements.windowPreset.value = profile.windowPreset ?? 'default';
    for (const field of ['webRtcPolicy', 'locationPermission', 'graphicsPrivacy']) {
      form.elements[field].value = profile[field] ?? 'chrome-default';
    }
  } else if (view === 'connections') {
    form.scheme.value = 'http';
  }
  updateFields();
  $('editor').showModal();
  form.elements.name.focus();
}

let proxyPreviewSequence = 0;
let proxyPreviewTimer;
let proxyImportBusy = false;

function proxyImportInput() {
  return {text:$('proxy-import-text').value, scheme:$('proxy-import-scheme').value,
    skipDuplicates:$('proxy-import-duplicates').checked};
}

function scheduleProxyPreview() {
  proxyPreviewSequence++;
  clearTimeout(proxyPreviewTimer);
  $('proxy-import-save').disabled = true;
  $('proxy-import-preview').hidden = true;
  $('proxy-import-error').hidden = true;
  $('proxy-import-status').textContent = 'Reading proxy list…';
  proxyPreviewTimer = setTimeout(previewProxyImport,250);
}

async function previewProxyImport() {
  const sequence = proxyPreviewSequence;
  if (!$('proxy-import-text').value.trim()) {
    $('proxy-import-status').textContent = 'Paste proxies to preview them.';
    return;
  }
  try {
    const preview = await api.previewProxies(proxyImportInput());
    if (sequence !== proxyPreviewSequence || !$('proxy-import').open) return;
    const count = preview.entries.filter(entry => !entry.skip).length;
    const skipped = preview.entries.filter(entry => entry.skip).length;
    const rows = preview.entries.map(entry => {
      const row = element('tr');
      const host = entry.host.includes(':') ? '[' + entry.host + ']' : entry.host;
      const status = entry.skip ? 'Duplicate · skipped' : entry.duplicate ? 'Duplicate · included' : 'Ready';
      row.append(...[entry.line,entry.scheme.toUpperCase() + ' · ' + host + ':' + entry.port,
        entry.username || '—', entry.hasPassword ? '••••••••' : '—',entry.changeIpHost || '—',entry.notes || '—',status]
        .map(value => element('td','',String(value))));
      row.lastElementChild.className = entry.skip ? 'import-skipped' : 'running';
      return row;
    });
    for (const error of preview.errors) {
      const row = element('tr');
      const message = element('td','failed',error.message);
      message.colSpan = 6;
      row.append(element('td','',String(error.line)),message);
      rows.push(row);
    }
    $('proxy-import-rows').replaceChildren(...rows);
    $('proxy-import-preview').hidden = !rows.length;
    $('proxy-import-status').textContent = count + ' ready · ' + skipped + ' skipped · ' + preview.errors.length + ' errors';
    $('proxy-import-save').disabled = proxyImportBusy || !count || Boolean(preview.errors.length);
  } catch (error) {
    if (sequence !== proxyPreviewSequence || !$('proxy-import').open) return;
    $('proxy-import-status').textContent = error.message;
  }
}

$('import-proxies').addEventListener('click', () => {
  $('proxy-import-form').reset();
  $('proxy-import-rows').replaceChildren();
  $('proxy-import-preview').hidden = true;
  $('proxy-import-error').hidden = true;
  $('proxy-import-save').disabled = true;
  $('proxy-import-status').textContent = 'Paste proxies to preview them.';
  $('proxy-import').showModal();
  $('proxy-import-text').focus();
});
$('proxy-import-text').addEventListener('input',scheduleProxyPreview);
for (const id of ['proxy-import-scheme','proxy-import-duplicates']) $(id).addEventListener('change',scheduleProxyPreview);
for (const id of ['proxy-import-dismiss','proxy-import-cancel']) $(id).addEventListener('click', () => $('proxy-import').close());
$('proxy-import').addEventListener('cancel', event => {if (proxyImportBusy) event.preventDefault();});
$('proxy-import').addEventListener('close', () => {
  proxyPreviewSequence++;
  clearTimeout(proxyPreviewTimer);
  $('proxy-import-text').value = '';
  $('proxy-import-rows').replaceChildren();
});
$('proxy-import-form').addEventListener('submit',async event => {
  event.preventDefault();
  if (proxyImportBusy || $('proxy-import-save').disabled) return;
  proxyImportBusy = true;
  const input = proxyImportInput();
  for (const control of event.currentTarget.elements) control.disabled = true;
  $('proxy-import-error').hidden = true;
  $('proxy-import-status').textContent = 'Saving proxy profiles…';
  try {
    const result = await api.importProxies(input);
    $('proxy-import').close();
    notify(result.imported + ' proxy profiles imported · ' + result.skipped + ' duplicates skipped');
    await refresh();
  } catch (error) {
    $('proxy-import-error').textContent = error.message;
    $('proxy-import-error').hidden = false;
  } finally {
    proxyImportBusy = false;
    for (const control of $('proxy-import-form').elements) control.disabled = false;
    if ($('proxy-import').open) await previewProxyImport();
  }
});

let diagnosticSequence = 0;
let androidSequence = 0;
let androidProfile;
let androidViewer;
let androidFrameTimer;
let androidFrameSequence = 0;
let androidPointer;
let androidInputPending = false;

async function showAndroid(profile) {
  const form = $('android-form');
  androidProfile = profile;
  form.reset();
  $('android-profile').textContent = profile.name;
  $('android').showModal();
  await refreshAndroidDevices();
}

async function refreshAndroidDevices() {
  const sequence = ++androidSequence;
  const status = $('android-status');
  $('android-controls').hidden = true;
  $('android-refresh').hidden = true;
  $('android-setup').hidden = true;
  $('android-consent').hidden = true;
  $('android-setup').disabled = !$('android-license').checked;
  $('android-launch').hidden = true;
  $('android-launch').disabled = true;
  hideAndroidViewer();
  $('android-phone-size').hidden = androidProfile.running;
  $('android-phone-size').disabled = false;
  status.classList.remove('failed');
  status.textContent = 'Finding Android virtual devices…';
  try {
    const {sdkReady, devices, startupUrl, setupSupported, setup, hypervisorOption, viewer, proxied} = await api.androidDevices(androidProfile.id);
    if (sequence !== androidSequence) return;
    renderAndroidSetup(setup);
    if (setup.status === 'running') return;
    if (viewer) {
      showAndroidViewer(viewer);
      return;
    }
    $('android-refresh').hidden = false;
    $('android-consent').hidden = $('android-setup').hidden = !setupSupported || Boolean(devices.length);
    $('android-hypervisor-option').hidden = !hypervisorOption;
    if (setup.status === 'failed' && !devices.length) return;
    if (!sdkReady) {
      status.textContent = setupSupported
        ? 'Android SDK not found. Install the emulator and create a test phone from here.'
        : 'Android SDK not found. Install Android Emulator and SDK Platform-Tools in Android Studio.';
      return;
    }
    if (!devices.length) {
      status.textContent = setupSupported
        ? 'No virtual devices found. Install Android tools to create a test phone.'
        : 'No virtual devices found. Create a device with Chrome in Android Studio Device Manager.';
      return;
    }
    $('android-device').replaceChildren(...devices.map(device => {
      const option = element('option', '', device);
      option.value = device;
      return option;
    }));
    $('android-url').value = startupUrl;
    $('android-url').disabled = proxied;
    $('android-url-help').textContent = proxied
      ? 'Chrome opens a fresh IP check through this profile’s proxy. Local QA URLs need a Direct profile.'
      : 'Leave blank to open Chrome. Android uses its own browser data.';
    status.textContent = setup.restartRequired ? 'Restart Windows before opening the emulator.' : 'Choose a virtual device with Chrome installed.';
    $('android-controls').hidden = false;
    $('android-launch').hidden = false;
    $('android-launch').disabled = setup.restartRequired;
  } catch (error) {
    if (sequence !== androidSequence) return;
    $('android-refresh').hidden = false;
    status.classList.add('failed');
    status.textContent = error.message;
  }
}

function pauseAndroidFrames() {
  androidFrameSequence++;
  clearTimeout(androidFrameTimer);
}

function hideAndroidViewer() {
  pauseAndroidFrames();
  androidViewer = undefined;
  androidPointer = undefined;
  $('android').classList.remove('has-android-viewer', 'is-expanded');
  setAndroidExpanded(false);
  $('android-status').parentElement.removeAttribute('data-state');
  $('android-viewer').hidden = true;
  $('android-stop').hidden = true;
  $('android-frame-placeholder').hidden = false;
  $('android-screen').hidden = true;
  $('android-screen').removeAttribute('src');
}

function showAndroidViewer(viewer) {
  pauseAndroidFrames();
  androidViewer = viewer;
  const id = androidProfile.id;
  const sequence = androidFrameSequence;
  const status = $('android-status');
  const screen = $('android-screen');
  const statusBar = status.parentElement;
  $('android').classList.add('has-android-viewer');
  for (const control of ['android-controls', 'android-consent', 'android-setup-log', 'android-setup', 'android-refresh', 'android-launch', 'android-phone-size']) {
    $(control).hidden = true;
  }
  $('android-viewer').hidden = false;
  $('android-active-device').textContent = viewer.avd;
  $('android-viewer').dataset.zoom = $('android-zoom').value;
  $('android-viewer').inert = false;
  $('android-stop').hidden = false;
  $('android-stop').disabled = false;
  status.classList.remove('failed');
  statusBar.dataset.state = 'waiting';
  status.textContent = 'Connecting to the Android screen…';
  const route = viewer.proxyIp ? 'Chrome proxy configured · Gateway IP ' + viewer.proxyIp : 'Direct connection';
  const connected = viewer.warning ? route + ' · ' + viewer.warning : route;
  const update = async () => {
    let interval = 350;
    try {
      const src = await api.androidFrame(id);
      if (sequence !== androidFrameSequence) return;
      screen.src = src;
      screen.hidden = false;
      $('android-frame-placeholder').hidden = true;
      status.classList.remove('failed');
      statusBar.dataset.state = viewer.warning ? 'waiting' : 'live';
      if (status.textContent !== connected) status.textContent = connected;
    } catch {
      if (sequence !== androidFrameSequence) return;
      status.classList.add('failed');
      statusBar.dataset.state = 'waiting';
      if (status.textContent !== 'Waiting for the Android screen…') status.textContent = 'Waiting for the Android screen…';
      interval = 1300;
    }
    if (sequence === androidFrameSequence) androidFrameTimer = setTimeout(update, interval);
  };
  update();
}

$('android-zoom').addEventListener('change', event => {$('android-viewer').dataset.zoom = event.target.value;});
function setAndroidExpanded(expanded) {
  const button = $('android-expand');
  $('android').classList.toggle('is-expanded', expanded);
  button.setAttribute('aria-pressed', String(expanded));
  button.title = expanded ? 'Restore viewer' : 'Expand viewer';
  button.setAttribute('aria-label', button.title);
  button.firstElementChild.className = expanded ? 'ti ti-minimize' : 'ti ti-maximize';
}
$('android-expand').addEventListener('click', () => {
  setAndroidExpanded(!$('android').classList.contains('is-expanded'));
});
$('android-phone-size').addEventListener('click', () => chooseBrowser(androidProfile, true));

async function sendAndroidInput(action) {
  if (!androidViewer || androidInputPending || $('android-viewer').inert) return false;
  androidInputPending = true;
  try {
    await api.androidInput(androidProfile.id, action);
    return true;
  } catch (error) {
    notify(error.message, true);
    return false;
  } finally {
    androidInputPending = false;
  }
}

function androidScreenPoint(event) {
  const screen = $('android-screen');
  const bounds = screen.getBoundingClientRect();
  if (!screen.naturalWidth || !screen.naturalHeight || !bounds.width || !bounds.height) return null;
  const translate = (value, start, length, pixels) => Math.max(0, Math.min(pixels - 1, Math.floor((value - start) * pixels / length)));
  return {x:translate(event.clientX, bounds.left, bounds.width, screen.naturalWidth),
    y:translate(event.clientY, bounds.top, bounds.height, screen.naturalHeight)};
}

$('android-screen').addEventListener('pointerdown', event => {
  if (event.button !== 0 || !androidViewer) return;
  const point = androidScreenPoint(event);
  if (!point) return;
  androidPointer = {id:event.pointerId, point, time:performance.now(), left:event.clientX, top:event.clientY};
  event.currentTarget.setPointerCapture(event.pointerId);
});
$('android-screen').addEventListener('pointercancel', () => {androidPointer = undefined;});
$('android-screen').addEventListener('pointerup', event => {
  const start = androidPointer;
  androidPointer = undefined;
  if (!start || start.id !== event.pointerId) return;
  const end = androidScreenPoint(event);
  if (!end) return;
  if (Math.hypot(event.clientX - start.left, event.clientY - start.top) < 8) {
    sendAndroidInput({kind:'tap', ...end});
  } else {
    const duration = Math.max(120, Math.min(900, Math.round(performance.now() - start.time)));
    sendAndroidInput({kind:'swipe', ...start.point, endX:end.x, endY:end.y, duration});
  }
});
for (const button of document.querySelectorAll('[data-android-key]')) {
  button.addEventListener('click', () => sendAndroidInput({kind:'key', key:button.dataset.androidKey}));
}
$('android-send-text').addEventListener('click', async () => {
  const field = $('android-type');
  if (field.value && await sendAndroidInput({kind:'text', text:field.value})) field.value = '';
});
$('android-type').addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  $('android-send-text').click();
});
$('android-stop').addEventListener('click', async () => {
  const viewer = androidViewer;
  const sequence = androidSequence;
  if (!viewer) return;
  pauseAndroidFrames();
  $('android-viewer').inert = true;
  $('android-stop').disabled = true;
  $('android-status').parentElement.dataset.state = 'waiting';
  $('android-status').textContent = 'Stopping Android…';
  try {
    await api.stopAndroid(androidProfile.id);
    if (sequence !== androidSequence) return;
    await refreshAndroidDevices();
    notify('Android stopped.');
  } catch (error) {
    if (sequence !== androidSequence) return;
    showAndroidViewer(viewer);
    notify(error.message, true);
  }
});

function renderAndroidSetup(setup) {
  const log = $('android-setup-log');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 35;
  log.hidden = !setup.log;
  log.textContent = setup.log.replace(/\[PROFILE_DESK_RESTART_REQUIRED\]\s*/g, '');
  if (atBottom) log.scrollTop = log.scrollHeight;
  const status = $('android-status');
  if (setup.status === 'running') {
    $('android-controls').hidden = true;
    $('android-consent').hidden = true;
    $('android-setup').hidden = true;
    $('android-refresh').hidden = true;
    $('android-launch').hidden = true;
    status.classList.remove('failed');
    status.textContent = 'Installing Android tools…';
  } else if (setup.status === 'failed') {
    status.classList.add('failed');
    status.textContent = 'Android setup failed. Check the output and retry.';
  }
}

$('android-refresh').addEventListener('click', refreshAndroidDevices);
$('android-license').addEventListener('change', () => {$('android-setup').disabled = !$('android-license').checked;});
$('android-read-license').addEventListener('click', () => api.openAndroidLicense().catch(error => notify(error.message, true)));
api.onAndroidSetup(setup => {
  if (!$('android').open) return;
  renderAndroidSetup(setup);
  if (setup.status === 'success' || setup.status === 'failed') refreshAndroidDevices();
});
$('android-setup').addEventListener('click', async () => {
  const sequence = androidSequence;
  const button = $('android-setup');
  const status = $('android-status');
  button.disabled = true;
  status.classList.remove('failed');
  status.textContent = 'Starting Android setup…';
  try {
    await api.setupAndroid({acceptLicense:$('android-license').checked, enableHypervisor:$('android-hypervisor').checked});
  } catch (error) {
    if (sequence !== androidSequence) return;
    status.classList.add('failed');
    status.textContent = error.message;
  } finally {
    if (sequence === androidSequence) button.disabled = !$('android-license').checked;
  }
});

$('android-form').addEventListener('submit', async event => {
  event.preventDefault();
  const sequence = androidSequence;
  const button = $('android-launch');
  const status = $('android-status');
  const avd = $('android-device').value;
  button.disabled = true;
  status.classList.remove('failed');
  status.textContent = 'Waiting for ' + avd + ' to start…';
  try {
    const viewer = await api.openAndroid({id:androidProfile.id, avd, url:$('android-url').value});
    if (sequence === androidSequence) showAndroidViewer(viewer);
  } catch (error) {
    if (sequence !== androidSequence) return;
    status.classList.add('failed');
    status.textContent = error.message;
  } finally {
    if (sequence === androidSequence) button.disabled = false;
  }
});

$('android-dismiss').addEventListener('click', () => $('android').close());
$('android').addEventListener('close', () => {androidSequence++; hideAndroidViewer();});

async function showDiagnostics(profile) {
  const dialog = $('diagnostics');
  const status = $('diagnostics-status');
  const rows = $('diagnostics-rows');
  const sequence = ++diagnosticSequence;
  $('diagnostics-profile').textContent = profile.name;
  status.textContent = 'Checking IPv4, IPv6 and a local Chrome sample…';
  rows.replaceChildren();
  dialog.showModal();
  const add = (key, value) => rows.append(element('dt', '', key), element('dd', '', value));
  try {
    const {route, browser} = await api.diagnose(profile.id);
    if (sequence !== diagnosticSequence) return;
    const address = result => result.ip ? result.ip + ' · ' + result.duration + ' ms' : result.error;
    add('Public IPv4', address(route.ipv4));
    add('Public IPv6', address(route.ipv6));
    if (route.ipv4.source) add('IPv4 check service', new URL(route.ipv4.source).hostname);
    if (route.ipv4.warning) add('IPv4 check warning', route.ipv4.warning);
    add('Proxy authentication', route.authentication);
    if (browser.error) {
      status.textContent = 'Network checks complete. Browser diagnostics unavailable.';
      add('Browser sample', browser.error);
      return;
    }
    const {native, qa, dns, warnings} = browser;
    status.textContent = 'IP and response time measured through the configured connection. Browser values measured in a separate, local headless session.';
    add('DNS sample', dns);
    add('WebRTC IP sample', native.ice
      ? native.ice.numericAddresses + ' numeric IP candidate(s), ' + native.ice.mdnsAddresses + ' mDNS, ' + native.ice.udpCandidates + ' UDP. ' +
        (native.ice.complete ? 'Gathering finished.' : 'Gathering timed out.') + ' No STUN server used.'
      : 'WebRTC API unavailable in the sample.');
    add('Chrome User-Agent', native.userAgent);
    add('Accept-Language', native.acceptLanguageHeader ?? 'Unavailable');
    add('Browser languages', native.languages.join(', '));
    add('Time zone', native.timeZone);
    add('Screen / viewport', native.screen.join(' × ') + ' / ' + native.viewport.join(' × '));
    add('Device scale factor', String(native.scaleFactor));
    add('Location permission', native.locationPermission);
    add('Graphics APIs', 'Canvas 2D ' + (native.canvas ? 'available' : 'unavailable') + ' · WebGL ' + (native.webgl ? 'available' : 'unavailable'));
    add('Canvas readback', native.canvasReadback ? 'Available' : 'Unavailable in the sample');
    if (qa.userAgent) add('Local QA User-Agent', qa.userAgent);
    if (qa.timeZone) add('Local QA time zone', qa.timeZone);
    if (qa.location) add('Local QA position', qa.location.join(', '));
    for (const warning of warnings) add('Warning', warning);
  } catch (error) {
    if (sequence === diagnosticSequence) status.textContent = error.message;
  }
}

function updateWindowFields() {
  const form = $('profile-form');
  const custom = form.elements.windowPreset.value === 'custom';
  $('custom-size').hidden = !custom;
  for (const name of ['windowWidth', 'windowHeight']) {
    form.elements[name].disabled = !custom;
    form.elements[name].required = custom;
  }
}

function askRemove(profile) {
  const dialog = $('remove-dialog');
  $('remove-title').textContent = 'Remove profile?';
  dialog.querySelector('.btn-danger').textContent = 'Remove profile';
  $('remove-message').textContent = 'Remove ' + profile.name + ' from Profile Desk? ' +
    (profile.scheme === 'tor' ? 'Tor and browser data stay on this device.' : 'Browser data stays on this device.');
  dialog.returnValue = 'cancel';
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'remove') run(profile, api.remove, () => {
      return 'Profile removed';
    });
  }, {once: true});
  dialog.showModal();
}

$('profile-form').addEventListener('submit', async event => {
  event.preventDefault();
  const save = $('save');
  save.disabled = true;
  $('form-error').hidden = true;
  try {
    const data = Object.fromEntries(new FormData(event.currentTarget));
    if (data.scheme === 'tor') data.notes = data.torNotes;
    delete data.torNotes;
    await api.save({...data, id: editing?.id});
    if (view === 'connections' && data.scheme === 'direct') document.querySelector('[data-view="profiles"]').click();
    $('search').value = '';
    $('editor').close();
    notify('Profile saved');
    await refresh();
  } catch (error) {
    $('form-error').textContent = error.message;
    $('form-error').hidden = false;
    $('form-error').scrollIntoView({block: 'nearest'});
  } finally {
    save.disabled = false;
  }
});
$('scheme').addEventListener('change', updateFields);
$('tor-browser').addEventListener('change', updateFields);
$('window-preset').addEventListener('change', updateWindowFields);
$('diagnostics-close').addEventListener('click', () => $('diagnostics').close());
for (const id of ['new-profile', 'empty-create']) $(id).addEventListener('click', () => showEditor());
for (const id of ['dismiss', 'cancel']) $(id).addEventListener('click', () => $('editor').close());
$('search').addEventListener('input', render);
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => {
    view = button.dataset.view;
    $('search').value = '';
    $('automation-search').value = '';
    for (const item of document.querySelectorAll('[data-view]')) {
      item.classList.toggle('selected', item === button);
      if (item === button) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    if (view === 'automation') renderAutomation(true);
    if (view === 'settings') renderSettings(true);
    render();
  });
}

api.onChange(refresh);
api.onQuitBlocked(message => notify(message, true));

let toolsSequence = 0;
let toolsProfile = null;
let toolsConfig = null;
let toolsPresets = [];
let toolsTab = 'manual';
let sshTerm = null;
let sshFitAddon = null;
let sshResizeObserver = null;
let sshSessionId = null;
let sshConnecting = false;
let sshRunId = null;
let sshPresetEditingId = null;
const pendingShellEvents = new Map();
const pendingRunEvents = new Map();

function formatSshTarget(config) {
  if (!config) return 'Not configured';
  const host = config.effectiveHost || 'No host';
  const user = config.username || 'root';
  const port = config.port || 22;
  return `${user}@${host}:${port}`;
}

function setToolsStatus(state, text) {
  $('tools-status-bar').dataset.state = state;
  $('tools-status').textContent = text;
}

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\r\n?/g, '\n');
}

function setToolsExpanded(expanded) {
  const button = $('tools-expand');
  $('tools').classList.toggle('is-expanded', expanded);
  button.setAttribute('aria-pressed', String(expanded));
  button.title = expanded ? 'Restore SSH Tools' : 'Expand SSH Tools';
  button.setAttribute('aria-label', button.title);
  button.firstElementChild.className = expanded ? 'ti ti-minimize' : 'ti ti-maximize';
  fitTerminalSoon();
}

function fitTerminalSoon() {
  requestAnimationFrame(() => {
    if (!sshFitAddon || !$('tools').open || $('tools-panel-manual').hidden) return;
    try { sshFitAddon.fit(); } catch {}
  });
}

function ensureTerminal() {
  if (sshTerm || typeof window.Terminal !== 'function') return sshTerm;
  const FitCtor = window.FitAddon?.FitAddon ?? window.FitAddon;
  sshTerm = new window.Terminal({
    cursorBlink: true,
    convertEol: false,
    fontFamily: "ui-monospace, 'Cascadia Mono', Consolas, 'SFMono-Regular', monospace",
    fontSize: 13,
    lineHeight: 1.35,
    scrollback: 5000,
    theme: {
      background: '#121714',
      foreground: '#e9f0ea',
      cursor: '#cde9ae',
      cursorAccent: '#121714',
      selectionBackground: '#365842',
      black: '#1c241f',
      red: '#e07a72',
      green: '#82c896',
      yellow: '#e3bc72',
      blue: '#7fb3d5',
      magenta: '#c59ad6',
      cyan: '#7ac7be',
      white: '#e6eee7',
      brightBlack: '#66756b',
      brightRed: '#f29b94',
      brightGreen: '#a8e2b8',
      brightYellow: '#f2d394',
      brightBlue: '#a4ceeb',
      brightMagenta: '#d8b7e6',
      brightCyan: '#9fe0d8',
      brightWhite: '#ffffff'
    }
  });
  if (typeof FitCtor === 'function') {
    sshFitAddon = new FitCtor();
    sshTerm.loadAddon(sshFitAddon);
  }
  const host = $('ssh-terminal-host');
  sshTerm.open(host);
  sshTerm.onData(data => {
    if (sshSessionId) api.sshWriteShell(sshSessionId, data).catch(() => {});
  });
  sshTerm.onResize(({cols, rows}) => {
    if (sshSessionId) api.sshResizeShell(sshSessionId, cols, rows).catch(() => {});
  });
  sshTerm.attachCustomKeyEventHandler(event => {
    if (event.type !== 'keydown') return true;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'c' && sshTerm.hasSelection()) {
      navigator.clipboard?.writeText(sshTerm.getSelection()).catch(() => {});
      sshTerm.clearSelection();
      return false;
    }
    if (mod && event.key.toLowerCase() === 'v') {
      navigator.clipboard?.readText().then(text => {
        if (text && sshSessionId) api.sshWriteShell(sshSessionId, text).catch(() => {});
      }).catch(() => {});
      return false;
    }
    return true;
  });
  host.addEventListener('contextmenu', event => {
    event.preventDefault();
    if (sshTerm.hasSelection()) {
      navigator.clipboard?.writeText(sshTerm.getSelection()).catch(() => {});
      sshTerm.clearSelection();
    } else if (sshSessionId) {
      navigator.clipboard?.readText().then(text => {
        if (text && sshSessionId) api.sshWriteShell(sshSessionId, text).catch(() => {});
      }).catch(() => {});
    }
  });
  if (typeof ResizeObserver === 'function') {
    sshResizeObserver = new ResizeObserver(() => fitTerminalSoon());
    sshResizeObserver.observe(host);
  }
  return sshTerm;
}

function updateToolsChrome() {
  if (!toolsProfile) return;
  const target = formatSshTarget(toolsConfig);
  $('tools-subtitle').textContent = toolsProfile.name + ' · ' + target;
  $('ssh-manual-target').textContent = target;
  $('ssh-presets-target').textContent = 'Target: ' + target;
  $('ssh-overlay-target').textContent = target;
  $('tools-presets-count').textContent = String(toolsPresets.length);
  const missingCreds = !toolsConfig?.effectiveHost || !toolsConfig?.hasPassword;
  $('tools-config-dot').hidden = !missingCreds;
  $('ssh-manual-hint').hidden = Boolean(sshSessionId) || !missingCreds;
  $('ssh-presets-hint').hidden = !missingCreds;
  $('ssh-manual-hint-text').textContent = !toolsConfig?.effectiveHost
    ? 'Set an SSH host and password in Config before connecting.'
    : 'Save your SSH password in Config once so Manual SSH and Presets connect automatically without asking.';
  $('ssh-presets-hint-text').textContent = !toolsConfig?.effectiveHost
    ? 'Set an SSH host and password in Config so presets know where to connect.'
    : 'Save your SSH password in Config once so presets run immediately in one click.';
  updateManualButtons();
  updateConfigResetRow();
}

function updateManualButtons() {
  const connected = Boolean(sshSessionId);
  const save = $('ssh-config-save');
  save.disabled = connected || sshConnecting;
  save.title = save.disabled ? 'Disconnect Manual SSH before changing the target.' : '';
  $('ssh-config-lock').hidden = !save.disabled;
  const connectBtn = $('ssh-manual-connect');
  const overlayBtn = $('ssh-overlay-connect');
  connectBtn.disabled = sshConnecting;
  overlayBtn.disabled = sshConnecting;
  connectBtn.replaceChildren(
    icon(connected ? 'refresh' : 'plug-connected'),
    document.createTextNode(sshConnecting ? 'Connecting…' : connected ? 'Reconnect' : 'Connect')
  );
  overlayBtn.replaceChildren(
    icon('plug-connected'),
    document.createTextNode(sshConnecting ? 'Connecting…' : 'Connect SSH')
  );
  $('ssh-manual-disconnect').hidden = !connected;
  $('ssh-terminal-overlay').hidden = connected || sshConnecting;
}

function setToolsTab(tab) {
  toolsTab = tab;
  for (const button of document.querySelectorAll('[data-tools-tab]')) {
    const active = button.dataset.toolsTab === tab;
    button.classList.toggle('selected', active);
    button.setAttribute('aria-selected', String(active));
  }
  $('tools-panel-manual').hidden = tab !== 'manual';
  $('tools-panel-presets').hidden = tab !== 'presets';
  $('tools-panel-config').hidden = tab !== 'config';
  if (tab === 'manual') {
    ensureTerminal();
    fitTerminalSoon();
    if (sshSessionId) sshTerm?.focus();
  }
}

function populateConfigForm() {
  if (!toolsConfig) return;
  const form = $('ssh-config-form');
  form.reset();
  $('ssh-cfg-host').value = toolsConfig.effectiveHost || '';
  $('ssh-cfg-port').value = toolsConfig.port ?? 22;
  $('ssh-cfg-username').value = toolsConfig.username || 'root';
  const passInput = $('ssh-cfg-password');
  passInput.type = 'password';
  passInput.value = '';
  passInput.placeholder = toolsConfig.hasPassword ? 'Saved password (leave blank to keep)' : 'Enter SSH password';
  $('ssh-cfg-toggle-pass').firstElementChild.className = 'ti ti-eye';
  $('ssh-cfg-clear').checked = false;
  $('ssh-cfg-clear-wrap').hidden = !toolsConfig.hasPassword;
  $('ssh-config-feedback').hidden = true;
  const info = $('ssh-config-proxy-info');
  info.replaceChildren(
    icon('route'),
    document.createTextNode(toolsConfig.proxyHost
      ? 'Auto-detected proxy IP: ' + toolsConfig.proxyHost + ' (editable below if SSH uses a different IP).'
      : 'Direct profile — enter the SSH host IP or hostname below.')
  );
  updateConfigResetRow();
}

function updateConfigResetRow() {
  const row = $('ssh-host-reset-row');
  if (!toolsConfig?.proxyHost) {
    row.hidden = true;
    return;
  }
  const current = $('ssh-cfg-host').value.trim();
  const differs = current !== toolsConfig.proxyHost;
  row.hidden = !differs;
  $('ssh-host-reset-note').textContent = 'Default proxy IP: ' + toolsConfig.proxyHost;
}

function renderPresets() {
  const list = $('ssh-presets-list');
  const empty = $('ssh-presets-empty');
  $('tools-presets-count').textContent = String(toolsPresets.length);
  empty.hidden = Boolean(toolsPresets.length);
  const running = Boolean(sshRunId);
  const cards = toolsPresets.map(preset => {
    const card = element('div', 'ssh-preset-card');
    const meta = element('div', 'ssh-preset-meta');
    const head = element('div', 'ssh-preset-head');
    const lineCount = preset.command.split('\n').length;
    head.append(
      element('strong', '', preset.name),
      element('span', 'ssh-preset-lines', lineCount === 1 ? '1 line' : lineCount + ' lines')
    );
    const previewLines = preset.command.split('\n').slice(0, 2).join('\n');
    const preview = element('pre', 'ssh-preset-preview', lineCount > 2 ? previewLines + '\n…' : previewLines);
    preview.title = preset.command;
    meta.append(head, preview);

    const actions = element('div', 'ssh-preset-actions');
    const runBtn = element('button', 'btn btn-sm btn-primary');
    runBtn.type = 'button';
    runBtn.disabled = running;
    runBtn.title = 'Run preset via SSH';
    runBtn.append(icon('bolt'), document.createTextNode('Run'));
    runBtn.addEventListener('click', () => runPreset(preset));

    const editBtn = action('Edit preset', 'pencil', () => openPresetEditor(preset), running);
    const deleteBtn = action('Delete preset', 'trash', () => deletePreset(preset), running);
    actions.append(runBtn, editBtn, deleteBtn);
    card.append(meta, actions);
    return card;
  });
  list.replaceChildren(...cards);
}

function openPresetEditor(preset = null) {
  sshPresetEditingId = preset?.id ?? null;
  $('ssh-preset-form-title').textContent = preset ? 'Edit preset' : 'New preset';
  $('ssh-preset-name').value = preset?.name ?? '';
  $('ssh-preset-command').value = preset?.command ?? '';
  $('ssh-preset-error').hidden = true;
  $('ssh-preset-form').hidden = false;
  $('ssh-preset-name').focus();
}

function closePresetEditor() {
  sshPresetEditingId = null;
  $('ssh-preset-form').hidden = true;
  $('ssh-preset-error').hidden = true;
  $('ssh-preset-form').reset();
}

async function deletePreset(preset) {
  const sequence = toolsSequence;
  try {
    const {presets} = await api.sshRemovePreset(preset.id);
    if (sequence !== toolsSequence) return;
    toolsPresets = presets;
    if (sshPresetEditingId === preset.id) closePresetEditor();
    renderPresets();
    notify('Preset removed');
  } catch (error) {
    notify(error.message, true);
  }
}

function appendPresetOutput(text, kind = 'stdout') {
  const log = $('ssh-output-log');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const cleaned = stripAnsi(text);
  if (kind === 'stdout') {
    log.append(document.createTextNode(cleaned));
  } else {
    log.append(element('span', kind === 'stderr' ? 'ssh-output-stderr' : 'ssh-output-sys', cleaned));
  }
  if (atBottom) log.scrollTop = log.scrollHeight;
}

async function runPreset(preset) {
  if (!toolsProfile || sshRunId) return;
  if (!toolsConfig?.effectiveHost) {
    setToolsTab('config');
    setToolsStatus('error', 'Configure an SSH host first.');
    $('ssh-cfg-host').focus();
    return;
  }
  const sequence = toolsSequence;
  const target = formatSshTarget(toolsConfig);
  $('ssh-output-panel').hidden = false;
  $('ssh-output-name').textContent = preset.name;
  const badge = $('ssh-output-badge');
  badge.className = 'ssh-output-badge running';
  badge.textContent = 'Running…';
  $('ssh-output-stop').hidden = false;
  $('ssh-output-stop').disabled = false;
  $('ssh-output-log').replaceChildren();
  appendPresetOutput(`$ Running "${preset.name}" on ${target}…\n`, 'sys');
  setToolsStatus('busy', `Running preset "${preset.name}" on ${target}…`);
  sshRunId = 'starting';
  renderPresets();
  try {
    const started = await api.sshRunPreset(toolsProfile.id, preset.id);
    if (sequence !== toolsSequence) {
      api.sshCancelRun(started.runId).catch(() => {});
      return;
    }
    sshRunId = started.runId;
    const queued = pendingRunEvents.get(started.runId);
    if (queued) {
      pendingRunEvents.delete(started.runId);
      for (const item of queued) {
        if (item.type === 'data') handleRunData(item.payload);
        else if (item.type === 'done') handleRunDone(item.payload);
      }
    }
  } catch (error) {
    if (sequence !== toolsSequence) return;
    sshRunId = null;
    badge.className = 'ssh-output-badge err';
    badge.textContent = 'Error';
    $('ssh-output-stop').hidden = true;
    appendPresetOutput('\n[Error] ' + error.message + '\n', 'stderr');
    setToolsStatus('error', error.message);
    renderPresets();
  }
}

async function connectManualSsh() {
  if (!toolsProfile || sshConnecting) return;
  if (!toolsConfig?.effectiveHost) {
    setToolsTab('config');
    setToolsStatus('error', 'Configure an SSH host first.');
    $('ssh-cfg-host').focus();
    return;
  }
  const sequence = toolsSequence;
  if (sshSessionId) {
    const previous = sshSessionId;
    sshSessionId = null;
    await api.sshCloseShell(previous).catch(() => {});
  }
  ensureTerminal();
  fitTerminalSoon();
  sshConnecting = true;
  updateManualButtons();
  const target = formatSshTarget(toolsConfig);
  setToolsStatus('busy', 'Connecting to ' + target + '…');
  sshTerm?.reset();
  sshTerm?.writeln('\x1b[90mConnecting to ' + target + '…\x1b[0m');
  const cols = sshTerm?.cols || 80;
  const rows = sshTerm?.rows || 24;
  try {
    const session = await api.sshOpenShell({profileId: toolsProfile.id, cols, rows});
    if (sequence !== toolsSequence) {
      api.sshCloseShell(session.sessionId).catch(() => {});
      return;
    }
    sshSessionId = session.sessionId;
    sshConnecting = false;
    updateToolsChrome();
    setToolsStatus('live', 'Connected · ' + target);
    fitTerminalSoon();
    sshTerm?.focus();
    const queuedShell = pendingShellEvents.get(session.sessionId);
    if (queuedShell) {
      pendingShellEvents.delete(session.sessionId);
      for (const item of queuedShell) {
        if (item.type === 'data') handleShellData(item.payload);
        else if (item.type === 'close') handleShellClose(item.payload);
      }
    }
  } catch (error) {
    if (sequence !== toolsSequence) return;
    sshConnecting = false;
    sshSessionId = null;
    updateToolsChrome();
    setToolsStatus('error', error.message);
    sshTerm?.writeln('\x1b[31m' + error.message + '\x1b[0m');
  }
}

async function disconnectManualSsh() {
  if (!sshSessionId) return;
  const id = sshSessionId;
  sshSessionId = null;
  updateToolsChrome();
  setToolsStatus('idle', 'Disconnected.');
  sshTerm?.writeln('\r\n\x1b[90m[Disconnected]\x1b[0m');
  await api.sshCloseShell(id).catch(() => {});
}

async function showTools(profile) {
  const sequence = ++toolsSequence;
  toolsProfile = profile;
  toolsConfig = {
    profileId: profile.id,
    host: '',
    proxyHost: profile.host || '',
    effectiveHost: profile.host || '',
    port: 22,
    username: 'root',
    hasPassword: false
  };
  toolsPresets = [];
  sshSessionId = null;
  sshConnecting = false;
  sshRunId = null;
  closePresetEditor();
  $('ssh-output-panel').hidden = true;
  $('ssh-output-log').replaceChildren();
  setToolsExpanded(false);
  setToolsTab('manual');
  updateToolsChrome();
  setToolsStatus('busy', 'Loading SSH configuration…');
  $('tools').showModal();
  ensureTerminal();
  sshTerm?.reset();
  fitTerminalSoon();
  try {
    const state = await api.sshState(profile.id);
    if (sequence !== toolsSequence) return;
    toolsConfig = state.config;
    toolsPresets = state.presets;
    populateConfigForm();
    renderPresets();
    updateToolsChrome();
    if (!toolsConfig.effectiveHost) {
      setToolsStatus('idle', 'Configure an SSH host and password in the Config tab.');
    } else if (!toolsConfig.hasPassword) {
      setToolsStatus('idle', 'Save your SSH password in Config for automatic login.');
    } else {
      setToolsStatus('idle', 'Ready · ' + formatSshTarget(toolsConfig));
    }
  } catch (error) {
    if (sequence !== toolsSequence) return;
    setToolsStatus('error', error.message);
  }
}

for (const button of document.querySelectorAll('[data-tools-tab]')) {
  button.addEventListener('click', () => setToolsTab(button.dataset.toolsTab));
}
for (const id of ['ssh-manual-open-config', 'ssh-presets-open-config']) {
  $(id).addEventListener('click', () => {
    setToolsTab('config');
    (toolsConfig?.effectiveHost ? $('ssh-cfg-password') : $('ssh-cfg-host')).focus();
  });
}
$('tools-expand').addEventListener('click', () => setToolsExpanded(!$('tools').classList.contains('is-expanded')));
$('tools-dismiss').addEventListener('click', () => $('tools').close());
$('tools').addEventListener('close', () => {
  toolsSequence++;
  if (sshSessionId) {
    api.sshCloseShell(sshSessionId).catch(() => {});
    sshSessionId = null;
  }
  if (sshRunId && sshRunId !== 'starting') {
    api.sshCancelRun(sshRunId).catch(() => {});
  }
  sshRunId = null;
  sshConnecting = false;
  pendingShellEvents.clear();
  pendingRunEvents.clear();
  closePresetEditor();
  setToolsExpanded(false);
});

for (const id of ['ssh-manual-connect', 'ssh-overlay-connect']) {
  $(id).addEventListener('click', connectManualSsh);
}
$('ssh-manual-disconnect').addEventListener('click', disconnectManualSsh);
$('ssh-manual-clear').addEventListener('click', () => sshTerm?.clear());

for (const id of ['ssh-preset-new', 'ssh-presets-empty-new']) {
  $(id).addEventListener('click', () => openPresetEditor(null));
}
for (const id of ['ssh-preset-cancel', 'ssh-preset-cancel-x']) {
  $(id).addEventListener('click', closePresetEditor);
}
$('ssh-preset-form').addEventListener('submit', async event => {
  event.preventDefault();
  const sequence = toolsSequence;
  const saveBtn = $('ssh-preset-save');
  saveBtn.disabled = true;
  $('ssh-preset-error').hidden = true;
  try {
    const {presets} = await api.sshSavePreset({
      id: sshPresetEditingId ?? undefined,
      name: $('ssh-preset-name').value,
      command: $('ssh-preset-command').value
    });
    if (sequence !== toolsSequence) return;
    toolsPresets = presets;
    closePresetEditor();
    renderPresets();
    notify('Preset saved');
  } catch (error) {
    if (sequence !== toolsSequence) return;
    $('ssh-preset-error').textContent = error.message;
    $('ssh-preset-error').hidden = false;
  } finally {
    saveBtn.disabled = false;
  }
});

$('ssh-output-stop').addEventListener('click', () => {
  if (!sshRunId || sshRunId === 'starting') return;
  $('ssh-output-stop').disabled = true;
  api.sshCancelRun(sshRunId).catch(() => {});
});
$('ssh-output-copy').addEventListener('click', () => {
  const text = $('ssh-output-log').textContent;
  if (!text) return;
  navigator.clipboard?.writeText(text).then(() => notify('Output copied')).catch(() => notify('Could not copy output', true));
});
$('ssh-output-clear').addEventListener('click', () => {
  $('ssh-output-log').replaceChildren();
  if (!sshRunId) $('ssh-output-panel').hidden = true;
});

$('ssh-cfg-host').addEventListener('input', updateConfigResetRow);
$('ssh-host-reset').addEventListener('click', () => {
  if (!toolsConfig?.proxyHost) return;
  $('ssh-cfg-host').value = toolsConfig.proxyHost;
  updateConfigResetRow();
});
$('ssh-cfg-toggle-pass').addEventListener('click', () => {
  const input = $('ssh-cfg-password');
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  $('ssh-cfg-toggle-pass').firstElementChild.className = reveal ? 'ti ti-eye-off' : 'ti ti-eye';
  $('ssh-cfg-toggle-pass').title = reveal ? 'Hide password' : 'Show password';
  $('ssh-cfg-toggle-pass').setAttribute('aria-label', $('ssh-cfg-toggle-pass').title);
});

function readConfigForm() {
  return {
    profileId: toolsProfile?.id,
    host: $('ssh-cfg-host').value,
    port: $('ssh-cfg-port').value,
    username: $('ssh-cfg-username').value,
    password: $('ssh-cfg-password').value,
    clearPassword: $('ssh-cfg-clear').checked
  };
}

$('ssh-config-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!toolsProfile || sshSessionId || sshConnecting) return;
  const sequence = toolsSequence;
  const saveBtn = $('ssh-config-save');
  const feedback = $('ssh-config-feedback');
  saveBtn.disabled = true;
  feedback.hidden = true;
  try {
    const saved = await api.sshSaveConfig(readConfigForm());
    if (sequence !== toolsSequence) return;
    toolsConfig = saved;
    populateConfigForm();
    updateToolsChrome();
    feedback.className = 'ssh-config-feedback ok';
    feedback.textContent = 'SSH config saved · ' + formatSshTarget(saved);
    feedback.hidden = false;
    setToolsStatus('live', 'Config saved · ' + formatSshTarget(saved));
    notify('SSH config saved');
  } catch (error) {
    if (sequence !== toolsSequence) return;
    feedback.className = 'ssh-config-feedback err';
    feedback.textContent = error.message;
    feedback.hidden = false;
    setToolsStatus('error', error.message);
  } finally {
    saveBtn.disabled = Boolean(sshSessionId) || sshConnecting;
  }
});

$('ssh-config-test').addEventListener('click', async () => {
  if (!toolsProfile) return;
  const sequence = toolsSequence;
  const testBtn = $('ssh-config-test');
  const feedback = $('ssh-config-feedback');
  testBtn.disabled = true;
  feedback.hidden = true;
  setToolsStatus('busy', 'Testing SSH connection…');
  try {
    const result = await api.sshTest({...readConfigForm(), useOverrides: true});
    if (sequence !== toolsSequence) return;
    const summary = 'Connected to ' + result.username + '@' + result.host + ':' + result.port +
      (result.system ? ' · ' + result.system : '') + ' (' + result.duration + ' ms)';
    feedback.className = 'ssh-config-feedback ok';
    feedback.textContent = summary;
    feedback.hidden = false;
    setToolsStatus('live', summary);
  } catch (error) {
    if (sequence !== toolsSequence) return;
    feedback.className = 'ssh-config-feedback err';
    feedback.textContent = error.message;
    feedback.hidden = false;
    setToolsStatus('error', error.message);
  } finally {
    testBtn.disabled = false;
  }
});

function handleShellData({sessionId, data}) {
  if (sessionId !== sshSessionId || !sshTerm) return;
  sshTerm.write(data);
}

function handleShellClose({sessionId, reason}) {
  if (sessionId !== sshSessionId) return;
  sshSessionId = null;
  updateToolsChrome();
  const message = reason && reason !== 'closed' ? 'Disconnected · ' + reason : 'SSH session closed.';
  setToolsStatus(reason && reason !== 'closed' ? 'error' : 'idle', message);
  sshTerm?.writeln('\r\n\x1b[90m[' + message + ']\x1b[0m');
}

function handleRunData({runId, stream, data}) {
  if (runId !== sshRunId) return;
  appendPresetOutput(data, stream === 'stderr' ? 'stderr' : 'stdout');
}

function handleRunDone({runId, code, signal, error, cancelled, duration}) {
  if (runId !== sshRunId) return;
  sshRunId = null;
  $('ssh-output-stop').hidden = true;
  const badge = $('ssh-output-badge');
  const secs = duration >= 1000 ? (duration / 1000).toFixed(1) + ' s' : duration + ' ms';
  if (cancelled) {
    badge.className = 'ssh-output-badge';
    badge.textContent = 'Cancelled · ' + secs;
    appendPresetOutput('\n[Cancelled]\n', 'sys');
    setToolsStatus('idle', 'Preset execution cancelled.');
  } else if (error) {
    badge.className = 'ssh-output-badge err';
    badge.textContent = 'Error';
    appendPresetOutput('\n[Error] ' + error + '\n', 'stderr');
    setToolsStatus('error', error);
  } else if (code === 0) {
    badge.className = 'ssh-output-badge ok';
    badge.textContent = 'Exit 0 · ' + secs;
    appendPresetOutput('\n[Done · exit 0 in ' + secs + ']\n', 'sys');
    setToolsStatus('live', 'Preset finished (exit 0 · ' + secs + ')');
  } else {
    const label = signal ? 'Signal ' + signal : 'Exit ' + code;
    badge.className = 'ssh-output-badge err';
    badge.textContent = label + ' · ' + secs;
    appendPresetOutput('\n[Finished · ' + label + ' in ' + secs + ']\n', 'stderr');
    setToolsStatus('error', 'Preset exited with ' + label);
  }
  renderPresets();
}

api.onSshShellData(payload => {
  if (sshConnecting && payload.sessionId !== sshSessionId) {
    const list = pendingShellEvents.get(payload.sessionId) ?? [];
    list.push({type: 'data', payload});
    pendingShellEvents.set(payload.sessionId, list);
    return;
  }
  handleShellData(payload);
});

api.onSshShellClose(payload => {
  if (sshConnecting && payload.sessionId !== sshSessionId) {
    const list = pendingShellEvents.get(payload.sessionId) ?? [];
    list.push({type: 'close', payload});
    pendingShellEvents.set(payload.sessionId, list);
    return;
  }
  handleShellClose(payload);
});

api.onSshRunData(payload => {
  if (sshRunId === 'starting') {
    const list = pendingRunEvents.get(payload.runId) ?? [];
    list.push({type: 'data', payload});
    pendingRunEvents.set(payload.runId, list);
    return;
  }
  handleRunData(payload);
});

api.onSshRunDone(payload => {
  if (sshRunId === 'starting') {
    const list = pendingRunEvents.get(payload.runId) ?? [];
    list.push({type: 'done', payload});
    pendingRunEvents.set(payload.runId, list);
    return;
  }
  handleRunDone(payload);
});

const AUTOMATION_MAX_PRIORITY = 5;
const AUTOMATION_MAX_FALLBACK_EMAILS = 50;
const FALLBACK_ROUTE_MODE_OPTIONS = [
  ['direct', 'Direct only'],
  ['all', 'Rotate all routes (primary order)'],
  ['custom', 'Custom proxy order']
];
const AUTOMATION_STATUS_OPTIONS = [
  ['not_started', 'NOT STARTED'],
  ['finished', 'FINISHED'],
  ['waiting_for_verification', 'WAITING FOR VERIFICATION'],
  ['to_be_approved', 'TO BE APPROVED'],
  ['on_hold', 'ON HOLD'],
  ['rejected_account', 'REJECTED ACCOUNT'],
  ['blocked', 'BLOCKED']
];
const AUTOMATION_STATUS_LABELS = Object.fromEntries(AUTOMATION_STATUS_OPTIONS);

function formatActiveCredentialLabel(mode) {
  if (!mode || mode === 'primary') return '';
  if (mode === 'secondary') return ' · Secondary';
  if (typeof mode === 'string' && mode.startsWith('fallback:')) {
    const idx = Number.parseInt(mode.slice('fallback:'.length), 10);
    if (Number.isInteger(idx) && idx >= 0) return ` · Email #${idx + 2}`;
  }
  return '';
}

let fallbackEmailLocalSeq = 0;

function createEmptyFallbackEmail(routeMode = 'direct') {
  return {
    id: `fb-local-${++fallbackEmailLocalSeq}`,
    email: '',
    username: '',
    password: '',
    hasPassword: false,
    clearPassword: false,
    routeMode,
    connectionPriority: []
  };
}

function defaultCustomFallbackPriority() {
  const profiles = workspace.profiles ?? [];
  const direct = profiles.find(p => p.scheme === 'direct');
  const first = direct ?? profiles[0] ?? null;
  return first ? [{ profileId: first.id, profileName: first.name }] : [];
}

function cloneFallbackEmailsForEdit(source = null, { includeBlankSlot = false, keepPasswordFlags = false } = {}) {
  const rawList = Array.isArray(source?.fallbackEmails) && source.fallbackEmails.length > 0
    ? source.fallbackEmails
    : (source?.secondaryEmail || source?.secondaryUsername || (keepPasswordFlags && source?.hasSecondaryPassword))
      ? [{
          id: 'secondary',
          email: source.secondaryEmail ?? '',
          username: source.secondaryUsername ?? '',
          routeMode: 'direct',
          connectionPriority: [],
          hasPassword: Boolean(source.hasSecondaryPassword)
        }]
      : [];
  const cloned = rawList.map(item => ({
    id: item.id || `fb-local-${++fallbackEmailLocalSeq}`,
    email: item.email ?? '',
    username: item.username ?? '',
    password: '',
    hasPassword: keepPasswordFlags ? Boolean(item.hasPassword) : false,
    clearPassword: false,
    routeMode: ['direct', 'all', 'custom'].includes(item.routeMode) ? item.routeMode : 'direct',
    connectionPriority: Array.isArray(item.connectionPriority)
      ? item.connectionPriority.map(c => ({ profileId: c.profileId, profileName: c.profileName }))
      : []
  }));
  if (includeBlankSlot && !cloned.length) {
    cloned.push(createEmptyFallbackEmail('direct'));
  }
  return cloned;
}
const AUTOMATION_MONTHS = [
  [1, '01 · January'], [2, '02 · February'], [3, '03 · March'], [4, '04 · April'],
  [5, '05 · May'], [6, '06 · June'], [7, '07 · July'], [8, '08 · August'],
  [9, '09 · September'], [10, '10 · October'], [11, '11 · November'], [12, '12 · December']
];
const AUTOMATION_ROLE_LABELS = {
  email: 'Email',
  confirm_email: 'Confirm email',
  username: 'Username',
  password: 'Password',
  confirm_password: 'Confirm password',
  dob_day: 'DOB day',
  dob_month: 'DOB month',
  dob_year: 'DOB year',
  dob_full: 'Date of birth',
  location: 'Location',
  timezone: 'Timezone',
  phone: 'Phone',
  first_name: 'First name',
  last_name: 'Last name',
  full_name: 'Full name',
  tos_consent: 'Terms / Consent',
  marketing_consent: 'Marketing',
  csrf_token: 'CSRF token',
  captcha: 'Captcha',
  submit: 'Submit',
  hidden: 'Hidden',
  other: 'Field'
};

let automationDraftSeq = 0;
let automationDrafts = [];
const automationEdits = new Map();
const automationReportEdits = new Set();
const automationSaving = new Set();
const automationParseTimers = new Map();
const automationParseSeq = new Map();

function defaultAutomationPriority() {
  const profiles = workspace.profiles ?? [];
  const chosen = [];
  const seen = new Set();
  const pick = predicate => {
    const match = profiles.find(profile => profile && !seen.has(profile.id) && predicate(profile));
    if (match && chosen.length < AUTOMATION_MAX_PRIORITY) {
      seen.add(match.id);
      chosen.push({profileId: match.id, profileName: match.name});
    }
  };
  pick(p => /\bgateway\b/i.test(p.name || '') || /\bgateway\b/i.test(p.notes || ''));
  pick(p => /\bvps\b/i.test(p.name || '') || /\bvps\b/i.test(p.notes || ''));
  pick(p => p.scheme === 'direct' || /\bdirect\b/i.test(p.name || ''));
  return chosen;
}

function emptyParsedHtml() {
  return {
    formsCount: 0,
    fields: [],
    captchaHints: [],
    summary: {total: 0, visible: 0, hidden: 0, required: 0, roles: []}
  };
}

function createAutomationDraft(source = null) {
  const localId = 'draft-' + (++automationDraftSeq);
  const priority = source?.connectionPriority
    ? source.connectionPriority.map(item => ({profileId: item.profileId, profileName: item.profileName}))
    : defaultAutomationPriority();
  const fallbackEmails = cloneFallbackEmailsForEdit(source, { includeBlankSlot: true, keepPasswordFlags: false });
  return {
    key: localId,
    id: null,
    isDraft: true,
    dirty: true,
    status: 'not_started',
    sequenceNumber: null,
    name: source?.name ? (source.name + ' (copy)').slice(0, 100) : '',
    primaryEmail: source?.primaryEmail ?? '',
    secondaryEmail: fallbackEmails[0]?.email ?? '',
    username: source?.username ?? '',
    secondaryUsername: fallbackEmails[0]?.username ?? '',
    password: '',
    hasPassword: false,
    clearPassword: false,
    secondaryPassword: '',
    hasSecondaryPassword: false,
    clearSecondaryPassword: false,
    swapSavedPasswords: false,
    fallbackEmails,
    targetUrl: source?.targetUrl ?? '',
    rawHtml: source?.rawHtml ?? '',
    parsedHtml: source?.parsedHtml ? structuredClone(source.parsedHtml) : emptyParsedHtml(),
    dob: {
      day: source?.dob?.day ?? '',
      month: source?.dob?.month ?? '',
      year: source?.dob?.year ?? ''
    },
    location: source?.location ?? '',
    timezone: source?.timezone ?? '',
    customReport: source?.customReport ?? '',
    connectionPriority: priority,
    error: ''
  };
}

function cloneSavedForEdit(config) {
  const fallbackEmails = cloneFallbackEmailsForEdit(config, { includeBlankSlot: false, keepPasswordFlags: true });
  return {
    key: config.id,
    id: config.id,
    isDraft: false,
    dirty: false,
    status: config.status ?? 'not_started',
    sequenceNumber: config.sequenceNumber ?? null,
    name: config.name ?? '',
    primaryEmail: config.primaryEmail ?? '',
    secondaryEmail: fallbackEmails[0]?.email ?? (config.secondaryEmail ?? ''),
    username: config.username ?? '',
    secondaryUsername: fallbackEmails[0]?.username ?? (config.secondaryUsername ?? ''),
    password: '',
    hasPassword: Boolean(config.hasPassword),
    clearPassword: false,
    secondaryPassword: '',
    hasSecondaryPassword: Boolean(fallbackEmails[0]?.hasPassword ?? config.hasSecondaryPassword),
    clearSecondaryPassword: false,
    swapSavedPasswords: false,
    fallbackEmails,
    targetUrl: config.targetUrl ?? '',
    rawHtml: config.rawHtml ?? '',
    parsedHtml: config.parsedHtml ? structuredClone(config.parsedHtml) : emptyParsedHtml(),
    dob: {
      day: config.dob?.day ?? '',
      month: config.dob?.month ?? '',
      year: config.dob?.year ?? ''
    },
    location: config.location ?? '',
    timezone: config.timezone ?? '',
    customReport: config.customReport ?? '',
    connectionPriority: (config.connectionPriority ?? []).map(item => ({
      profileId: item.profileId,
      profileName: item.profileName
    })),
    error: ''
  };
}

function profileSchemeLabel(profile) {
  if (!profile) return 'Missing';
  if (profile.scheme === 'tor') return 'Tor';
  if (profile.scheme === 'direct') return 'Direct';
  return profile.scheme.toUpperCase();
}

function resolvePriorityEntry(entry) {
  const live = (workspace.profiles ?? []).find(p => p.id === entry.profileId);
  return {
    profileId: entry.profileId,
    name: live ? live.name : (entry.profileName || entry.profileId),
    scheme: live ? profileSchemeLabel(live) : 'Removed',
    missing: !live
  };
}

function formatDobDisplay(dob) {
  if (!dob || !dob.day || !dob.month || !dob.year) return '';
  return String(dob.day).padStart(2, '0') + '/' + String(dob.month).padStart(2, '0') + '/' + dob.year;
}

function formatRegisteredAtDisplay(isoString, includeSeconds = false) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  if (!includeSeconds) return `${dd}.${mm}.${yyyy} ${hh}:${min}`;
  const sec = String(d.getSeconds()).padStart(2, '0');
  return `${dd}.${mm}.${yyyy} ${hh}:${min}:${sec}`;
}

function deriveDisplayTitle(entry) {
  if (entry.name?.trim()) return entry.name.trim();
  const host = (() => {
    try { return entry.targetUrl ? new URL(entry.targetUrl).hostname : ''; } catch { return ''; }
  })();
  if (host && entry.username?.trim()) return host + ' · ' + entry.username.trim();
  if (host) return host;
  if (entry.username?.trim()) return entry.username.trim();
  if (entry.primaryEmail?.trim()) return entry.primaryEmail.trim();
  return 'New automation config';
}

function renderPriorityChain(priority) {
  const wrap = element('div', 'automation-summary-chain');
  if (!priority?.length) {
    wrap.append(element('span', 'meta', 'No connection priority selected'));
    return wrap;
  }
  priority.forEach((entry, index) => {
    const resolved = resolvePriorityEntry(entry);
    if (index > 0) {
      const arrow = icon('arrow-right');
      arrow.classList.add('automation-route-arrow');
      wrap.append(arrow);
    }
    const chip = element('span', resolved.missing ? 'automation-route-chip missing' : 'automation-route-chip');
    chip.append(
      element('span', 'automation-route-rank', String(index + 1)),
      document.createTextNode(resolved.name + ' (' + resolved.scheme + ')')
    );
    wrap.append(chip);
  });
  return wrap;
}

function renderParsedHtmlPreview(container, rawHtml, parsedHtml, parsing = false) {
  container.replaceChildren();
  const hasHtml = Boolean(rawHtml && rawHtml.trim());
  if (!hasHtml) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const parsed = parsedHtml ?? emptyParsedHtml();
  const summary = parsed.summary ?? {total: 0, visible: 0, hidden: 0, required: 0, roles: []};

  const top = element('div', 'automation-parsed-summary');
  const statusText = parsing
    ? 'Parsing registration HTML…'
    : summary.total
      ? `${summary.total} field${summary.total === 1 ? '' : 's'} identified · ${summary.visible} visible · ${summary.hidden} hidden · ${summary.required} required` +
        (parsed.formsCount ? ` · ${parsed.formsCount} form${parsed.formsCount === 1 ? '' : 's'}` : '')
      : 'No form fields (<input>, <select>, <textarea>, submit button) detected in the pasted HTML.';
  top.append(element('strong', '', statusText));

  const chips = element('div', 'automation-role-chips');
  for (const role of (summary.roles ?? [])) {
    chips.append(element('span', 'automation-role-pill role-' + role, AUTOMATION_ROLE_LABELS[role] ?? role));
  }
  for (const hint of (parsed.captchaHints ?? [])) {
    const badge = element('span', 'automation-role-pill role-captcha');
    badge.append(icon('alert-triangle'), document.createTextNode(' ' + hint));
    chips.append(badge);
  }
  if (chips.childElementCount) top.append(chips);
  container.append(top);

  if (!parsed.fields?.length) return;

  const tableWrap = element('div', 'automation-parsed-table-wrap');
  const table = element('table', 'automation-parsed-table');
  const thead = element('thead');
  const headRow = element('tr');
  for (const heading of ['#', 'Role', 'Label / Placeholder', 'Tag & Type', 'Selector', 'Req']) {
    headRow.append(element('th', '', heading));
  }
  thead.append(headRow);
  const tbody = element('tbody');
  for (const field of parsed.fields) {
    const tr = element('tr');
    tr.append(element('td', '', String(field.index + 1)));

    const roleTd = element('td');
    roleTd.append(element('span', 'automation-role-pill role-' + field.role, AUTOMATION_ROLE_LABELS[field.role] ?? field.role));
    tr.append(roleTd);

    const labelText = field.label || field.placeholder || field.name || field.id || '—';
    const labelTd = element('td', '', labelText);
    if (field.label && field.placeholder && field.placeholder !== field.label) {
      labelTd.append(element('span', 'meta', 'Placeholder: ' + field.placeholder));
    }
    tr.append(labelTd);

    const typeLabel = field.tag === 'select'
      ? `select (${field.optionCount} opt${field.optionCount === 1 ? '' : 's'})`
      : field.tag === 'input' ? `input[${field.type}]` : field.tag;
    tr.append(element('td', '', typeLabel));

    const selectorTd = element('td');
    selectorTd.append(element('code', '', field.selector));
    if (field.autocomplete) {
      selectorTd.append(element('span', 'meta', 'autocomplete=' + field.autocomplete));
    }
    tr.append(selectorTd);

    tr.append(element('td', '', field.required ? 'Yes' : '—'));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  tableWrap.append(table);
  container.append(tableWrap);
}

function scheduleHtmlParse(entry, previewContainer, immediate = false) {
  const key = entry.key;
  clearTimeout(automationParseTimers.get(key));
  const seq = (automationParseSeq.get(key) ?? 0) + 1;
  automationParseSeq.set(key, seq);

  if (!entry.rawHtml.trim()) {
    entry.parsedHtml = emptyParsedHtml();
    renderParsedHtmlPreview(previewContainer, '', entry.parsedHtml, false);
    return;
  }

  renderParsedHtmlPreview(previewContainer, entry.rawHtml, entry.parsedHtml, true);
  const runParse = async () => {
    try {
      const parsed = await api.automationParseHtml(entry.rawHtml);
      if (automationParseSeq.get(key) !== seq) return;
      entry.parsedHtml = parsed;
      renderParsedHtmlPreview(previewContainer, entry.rawHtml, parsed, false);
    } catch (error) {
      if (automationParseSeq.get(key) !== seq) return;
      notify(error.message, true);
    }
  };
  if (immediate) runParse();
  else automationParseTimers.set(key, setTimeout(runParse, 240));
}

function addAutomationDraft(source = null) {
  const draft = createAutomationDraft(source);
  automationDrafts.unshift(draft);
  renderAutomation(true);
  const card = document.querySelector(`[data-automation-key="${draft.key}"]`);
  if (card) {
    card.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    card.querySelector('[data-auto-field="primaryEmail"]')?.focus();
  }
}

function askRemoveAutomationConfig(config) {
  const dialog = $('remove-dialog');
  $('remove-title').textContent = 'Remove automation config?';
  dialog.querySelector('.btn-danger').textContent = 'Remove config';
  $('remove-message').textContent = 'Remove "' + deriveDisplayTitle(config) + '" from Automation?';
  dialog.returnValue = 'cancel';
  dialog.addEventListener('close', async () => {
    if (dialog.returnValue !== 'remove') return;
    try {
      await api.automationRemove(config.id);
      automationEdits.delete(config.id);
      notify('Automation config removed');
      await refresh();
      renderAutomation(true);
    } catch (error) {
      notify(error.message, true);
    }
  }, {once: true});
  dialog.showModal();
}

async function saveAutomationEntry(entry, errorNode) {
  if (automationSaving.has(entry.key)) return;
  automationSaving.add(entry.key);
  entry.error = '';
  if (errorNode) errorNode.hidden = true;
  renderAutomationSaveButtons(entry.key, true);
  try {
    const normalizedFallbacks = (entry.fallbackEmails ?? []).map(fb => ({
      id: fb.id,
      email: fb.email,
      username: fb.username,
      password: fb.password,
      hasPassword: Boolean(fb.hasPassword),
      clearPassword: Boolean(fb.clearPassword),
      routeMode: fb.routeMode || 'direct',
      connectionPriority: fb.routeMode === 'custom' ? (fb.connectionPriority ?? []) : []
    }));
    await api.automationSave({
      id: entry.id ?? undefined,
      name: entry.name,
      status: entry.status,
      primaryEmail: entry.primaryEmail,
      secondaryEmail: normalizedFallbacks[0]?.email ?? entry.secondaryEmail,
      username: entry.username,
      secondaryUsername: normalizedFallbacks[0]?.username ?? entry.secondaryUsername,
      password: entry.password,
      clearPassword: entry.clearPassword,
      secondaryPassword: normalizedFallbacks[0]?.password ?? entry.secondaryPassword,
      clearSecondaryPassword: normalizedFallbacks[0]?.clearPassword ?? entry.clearSecondaryPassword,
      swapSavedPasswords: Boolean(entry.swapSavedPasswords),
      fallbackEmails: normalizedFallbacks,
      targetUrl: entry.targetUrl,
      rawHtml: entry.rawHtml,
      dob: {
        day: entry.dob.day === '' ? null : entry.dob.day,
        month: entry.dob.month === '' ? null : entry.dob.month,
        year: entry.dob.year === '' ? null : entry.dob.year
      },
      location: entry.location,
      timezone: entry.timezone,
      customReport: entry.customReport,
      connectionPriority: entry.connectionPriority
    });
    if (entry.isDraft) {
      automationDrafts = automationDrafts.filter(item => item.key !== entry.key);
    } else {
      automationEdits.delete(entry.id);
    }
    notify('Automation config saved');
    await refresh();
    renderAutomation(true);
  } catch (error) {
    entry.error = error.message;
    if (errorNode) {
      errorNode.textContent = error.message;
      errorNode.hidden = false;
      errorNode.scrollIntoView({block: 'nearest'});
    } else {
      notify(error.message, true);
    }
  } finally {
    automationSaving.delete(entry.key);
    renderAutomationSaveButtons(entry.key, false);
  }
}

function renderAutomationSaveButtons(key, saving) {
  const card = document.querySelector(`[data-automation-key="${key}"]`);
  if (!card) return;
  for (const btn of card.querySelectorAll('[data-auto-save]')) {
    btn.disabled = saving;
  }
}

function buildPriorityEditor(entry, chainPreview, onDirty) {
  const box = element('div', 'automation-section-box');
  const head = element('div', 'automation-section-head');
  const title = element('h3');
  title.append(icon('route'), document.createTextNode('Connection priority order'));

  const actions = element('div', 'automation-priority-actions');
  const countBadge = element('span', 'automation-priority-count');
  const resetBtn = element('button', 'btn btn-sm');
  resetBtn.type = 'button';
  resetBtn.textContent = 'Default (Gateway → VPS → Direct)';
  const addBtn = element('button', 'btn btn-sm btn-outline-primary');
  addBtn.type = 'button';
  addBtn.append(icon('plus'), document.createTextNode('Add connection'));

  actions.append(countBadge, resetBtn, addBtn);
  head.append(title, actions);
  box.append(head);

  const previewHost = element('div');
  const listHost = element('div', 'automation-priority-list');
  const emptyNote = element('p', 'meta', 'No profiles selected. Add up to 5 profiles by name in fallback order.');
  box.append(previewHost, listHost, emptyNote);

  const refreshPriorityUI = () => {
    const profiles = workspace.profiles ?? [];
    const list = entry.connectionPriority;
    countBadge.textContent = `${list.length} / ${AUTOMATION_MAX_PRIORITY}`;
    const usedIds = new Set(list.map(item => item.profileId));
    const availableToAdd = profiles.filter(p => !usedIds.has(p.id));
    addBtn.disabled = list.length >= AUTOMATION_MAX_PRIORITY || !availableToAdd.length;
    resetBtn.disabled = !profiles.length;

    previewHost.replaceChildren(renderPriorityChain(list));
    if (chainPreview) chainPreview.replaceChildren(renderPriorityChain(list));
    emptyNote.hidden = Boolean(list.length);
    emptyNote.textContent = !profiles.length
      ? 'Create profiles in Profiles or Connections first so you can pick them here by name.'
      : 'No profiles selected. Click "Add connection" to choose up to 5 profiles by name.';

    const rows = list.map((item, idx) => {
      const row = element('div', 'automation-priority-row');
      row.append(element('span', 'automation-priority-badge', '#' + (idx + 1)));

      const select = element('select', 'form-select');
      select.setAttribute('aria-label', `Priority ${idx + 1} connection profile`);
      select.dataset.autoPriorityIndex = String(idx);

      const existsLive = profiles.some(p => p.id === item.profileId);
      if (!existsLive && item.profileId) {
        const missingOpt = element('option', '', (item.profileName || item.profileId) + ' (removed)');
        missingOpt.value = item.profileId;
        missingOpt.selected = true;
        select.append(missingOpt);
      }
      for (const profile of profiles) {
        const opt = element('option', '', `${profile.name} · ${profileSchemeLabel(profile)}`);
        opt.value = profile.id;
        opt.selected = profile.id === item.profileId;
        if (profile.id !== item.profileId && usedIds.has(profile.id)) {
          opt.disabled = true;
        }
        select.append(opt);
      }

      select.addEventListener('change', () => {
        const picked = profiles.find(p => p.id === select.value);
        list[idx] = {profileId: select.value, profileName: picked?.name ?? select.value};
        onDirty?.();
        refreshPriorityUI();
      });

      const btns = element('div', 'automation-priority-btns');
      btns.append(
        action('Move up', 'arrow-up', () => {
          if (idx === 0) return;
          [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
          onDirty?.();
          refreshPriorityUI();
        }, idx === 0),
        action('Move down', 'arrow-down', () => {
          if (idx === list.length - 1) return;
          [list[idx + 1], list[idx]] = [list[idx], list[idx + 1]];
          onDirty?.();
          refreshPriorityUI();
        }, idx === list.length - 1),
        action('Remove connection', 'x', () => {
          list.splice(idx, 1);
          onDirty?.();
          refreshPriorityUI();
        }, false)
      );

      row.append(select, btns);
      return row;
    });
    listHost.replaceChildren(...rows);
  };

  addBtn.addEventListener('click', () => {
    const profiles = workspace.profiles ?? [];
    const usedIds = new Set(entry.connectionPriority.map(item => item.profileId));
    const next = profiles.find(p => !usedIds.has(p.id));
    if (!next || entry.connectionPriority.length >= AUTOMATION_MAX_PRIORITY) return;
    entry.connectionPriority.push({profileId: next.id, profileName: next.name});
    onDirty?.();
    refreshPriorityUI();
  });

  resetBtn.addEventListener('click', () => {
    entry.connectionPriority = defaultAutomationPriority();
    onDirty?.();
    refreshPriorityUI();
  });

  refreshPriorityUI();
  return box;
}

function renderFallbackEmailsList(container, fallbackList, { showUsername = true, allowClearSavedPassword = true, emptyMessage = 'No fallback emails added. Click "+ Add email" to add Email #2, #3, #4, … with custom proxy routing.', onChange } = {}) {
  const rerender = () => {
    renderFallbackEmailsList(container, fallbackList, { showUsername, allowClearSavedPassword, emptyMessage, onChange });
  };

  if (!fallbackList.length) {
    container.replaceChildren(element('p', 'meta', emptyMessage));
    return;
  }

  const cards = fallbackList.map((fb, idx) => {
    const emailNum = idx + 2;
    const card = element('div', 'fallback-email-card');
    card.dataset.fallbackIndex = String(idx);

    const head = element('div', 'fallback-email-head');
    const title = element('div', 'fallback-email-title');
    title.append(
      element('span', 'fallback-email-badge', `#${emailNum}`),
      document.createTextNode(idx === 0 ? `Email #2 (Secondary)` : `Fallback Email #${emailNum}`)
    );

    const headBtns = element('div', 'automation-priority-btns');
    headBtns.append(
      action('Move up', 'arrow-up', () => {
        if (idx === 0) return;
        [fallbackList[idx - 1], fallbackList[idx]] = [fallbackList[idx], fallbackList[idx - 1]];
        onChange?.();
        rerender();
      }, idx === 0),
      action('Move down', 'arrow-down', () => {
        if (idx === fallbackList.length - 1) return;
        [fallbackList[idx + 1], fallbackList[idx]] = [fallbackList[idx], fallbackList[idx + 1]];
        onChange?.();
        rerender();
      }, idx === fallbackList.length - 1),
      action(`Remove Email #${emailNum}`, 'x', () => {
        fallbackList.splice(idx, 1);
        onChange?.();
        rerender();
      }, false)
    );
    head.append(title, headBtns);

    const grid = element('div', showUsername ? 'automation-grid-3' : 'automation-grid-2');

    const makeLabeled = (labelText, control, hint = '') => {
      const wrap = element('div', 'automation-field');
      const lbl = element('label', 'form-label', labelText);
      if (hint) lbl.append(element('small', '', hint));
      wrap.append(lbl, control);
      return wrap;
    };

    const emailInput = element('input', 'form-control');
    emailInput.type = 'email';
    emailInput.maxLength = 320;
    emailInput.autocomplete = 'off';
    emailInput.placeholder = idx === 0 ? 'fallback@example.com' : `fallback${emailNum}@example.com`;
    emailInput.value = fb.email ?? '';
    if (showUsername && idx === 0) emailInput.dataset.autoField = 'secondaryEmail';
    emailInput.addEventListener('input', () => {
      fb.email = emailInput.value;
      onChange?.();
    });
    grid.append(makeLabeled(`Email #${emailNum}`, emailInput, idx === 0 && showUsername ? 'Optional' : ''));

    if (showUsername) {
      const userInput = element('input', 'form-control');
      userInput.maxLength = 128;
      userInput.autocomplete = 'off';
      userInput.placeholder = idx === 0 ? 'Optional fallback username' : 'Blank = reuse secondary/primary';
      userInput.value = fb.username ?? '';
      if (idx === 0) userInput.dataset.autoField = 'secondaryUsername';
      userInput.addEventListener('input', () => {
        fb.username = userInput.value;
        onChange?.();
      });
      grid.append(makeLabeled('Username', userInput, 'Optional'));
    }

    const passWrap = element('div', 'automation-pass-wrap');
    const passInput = element('input', 'form-control');
    passInput.type = 'password';
    passInput.maxLength = 2048;
    passInput.autocomplete = 'new-password';
    passInput.placeholder = allowClearSavedPassword && fb.hasPassword
      ? 'Saved password (leave blank to keep)'
      : 'Optional password (blank = keep / primary)';
    passInput.value = fb.password ?? '';
    if (showUsername && idx === 0) passInput.dataset.autoField = 'secondaryPassword';
    passInput.addEventListener('input', () => {
      fb.password = passInput.value;
      onChange?.();
    });

    const passToggle = element('button', 'icon-button automation-pass-toggle');
    passToggle.type = 'button';
    passToggle.title = 'Show password';
    passToggle.setAttribute('aria-label', 'Show password');
    passToggle.append(icon('eye'));
    passToggle.addEventListener('click', () => {
      const reveal = passInput.type === 'password';
      passInput.type = reveal ? 'text' : 'password';
      passToggle.firstElementChild.className = reveal ? 'ti ti-eye-off' : 'ti ti-eye';
      passToggle.title = reveal ? 'Hide password' : 'Show password';
      passToggle.setAttribute('aria-label', passToggle.title);
    });
    passWrap.append(passInput, passToggle);

    const passField = makeLabeled('Password', passWrap, allowClearSavedPassword && fb.hasPassword ? 'Saved encrypted' : 'Optional');
    if (allowClearSavedPassword && fb.hasPassword) {
      const clearLbl = element('label', 'form-check');
      const clearBox = element('input', 'form-check-input');
      clearBox.type = 'checkbox';
      clearBox.checked = Boolean(fb.clearPassword);
      clearBox.addEventListener('change', () => {
        fb.clearPassword = clearBox.checked;
        onChange?.();
      });
      clearLbl.append(clearBox, element('span', 'form-check-label', 'Remove saved password'));
      passField.append(clearLbl);
    }
    grid.append(passField);

    // Per-email proxy routing selector
    const routeBox = element('div', 'fallback-email-route-box');
    const routeTop = element('div', 'fallback-email-route-top');
    const routeLabel = element('label', 'form-label');
    routeLabel.append(icon('route'), document.createTextNode(`Proxy routing for Email #${emailNum}`));

    const routeSelect = element('select', 'form-select');
    routeSelect.setAttribute('aria-label', `Proxy routing mode for Email #${emailNum}`);
    for (const [val, lbl] of FALLBACK_ROUTE_MODE_OPTIONS) {
      const opt = element('option', '', lbl);
      opt.value = val;
      if ((fb.routeMode || 'direct') === val) opt.selected = true;
      routeSelect.append(opt);
    }
    routeTop.append(routeLabel, routeSelect);
    routeBox.append(routeTop);

    const routeHint = element('small', 'meta');
    const customWrap = element('div', 'fallback-email-custom-routes');

    const renderCustomRoutes = () => {
      const mode = fb.routeMode || 'direct';
      if (mode === 'direct') {
        routeHint.textContent = 'Tries Direct connection only for this email.';
        routeHint.hidden = false;
        customWrap.hidden = true;
        customWrap.replaceChildren();
        return;
      }
      if (mode === 'all') {
        routeHint.textContent = 'Rotates through all proxy routes in the config priority order.';
        routeHint.hidden = false;
        customWrap.hidden = true;
        customWrap.replaceChildren();
        return;
      }

      routeHint.hidden = true;
      customWrap.hidden = false;
      const profiles = workspace.profiles ?? [];
      if (!Array.isArray(fb.connectionPriority)) fb.connectionPriority = [];
      const list = fb.connectionPriority;
      const usedIds = new Set(list.map(item => item.profileId));
      const availableToAdd = profiles.filter(p => !usedIds.has(p.id));

      const customHead = element('div', 'fallback-email-custom-head');
      const countPill = element('span', 'automation-priority-count', `${list.length} / ${AUTOMATION_MAX_PRIORITY} routes`);
      const customActions = element('div', 'automation-priority-actions');

      const fillAllBtn = element('button', 'btn btn-sm');
      fillAllBtn.type = 'button';
      fillAllBtn.textContent = 'Default all';
      fillAllBtn.disabled = !profiles.length;
      fillAllBtn.addEventListener('click', () => {
        fb.connectionPriority = defaultAutomationPriority();
        onChange?.();
        renderCustomRoutes();
      });

      const addProxyBtn = element('button', 'btn btn-sm btn-outline-primary');
      addProxyBtn.type = 'button';
      addProxyBtn.disabled = list.length >= AUTOMATION_MAX_PRIORITY || !availableToAdd.length;
      addProxyBtn.append(icon('plus'), document.createTextNode('Add proxy'));
      addProxyBtn.addEventListener('click', () => {
        const next = profiles.find(p => !usedIds.has(p.id));
        if (!next || list.length >= AUTOMATION_MAX_PRIORITY) return;
        list.push({ profileId: next.id, profileName: next.name });
        onChange?.();
        renderCustomRoutes();
      });

      customActions.append(fillAllBtn, addProxyBtn);
      customHead.append(countPill, customActions);

      const listHost = element('div', 'automation-priority-list');
      for (let rIdx = 0; rIdx < list.length; rIdx++) {
        const item = list[rIdx];
        const row = element('div', 'automation-priority-row');
        row.append(element('span', 'automation-priority-badge', '#' + (rIdx + 1)));

        const sel = element('select', 'form-select');
        sel.setAttribute('aria-label', `Email #${emailNum} proxy #${rIdx + 1}`);
        const existsLive = profiles.some(p => p.id === item.profileId);
        if (!existsLive && item.profileId) {
          const missOpt = element('option', '', (item.profileName || item.profileId) + ' (removed)');
          missOpt.value = item.profileId;
          missOpt.selected = true;
          sel.append(missOpt);
        }
        for (const profile of profiles) {
          const opt = element('option', '', `${profile.name} · ${profileSchemeLabel(profile)}`);
          opt.value = profile.id;
          opt.selected = profile.id === item.profileId;
          if (profile.id !== item.profileId && usedIds.has(profile.id)) opt.disabled = true;
          sel.append(opt);
        }
        sel.addEventListener('change', () => {
          const picked = profiles.find(p => p.id === sel.value);
          list[rIdx] = { profileId: sel.value, profileName: picked?.name ?? sel.value };
          onChange?.();
          renderCustomRoutes();
        });

        const rowBtns = element('div', 'automation-priority-btns');
        rowBtns.append(
          action('Move up', 'arrow-up', () => {
            if (rIdx === 0) return;
            [list[rIdx - 1], list[rIdx]] = [list[rIdx], list[rIdx - 1]];
            onChange?.();
            renderCustomRoutes();
          }, rIdx === 0),
          action('Move down', 'arrow-down', () => {
            if (rIdx === list.length - 1) return;
            [list[rIdx + 1], list[rIdx]] = [list[rIdx], list[rIdx + 1]];
            onChange?.();
            renderCustomRoutes();
          }, rIdx === list.length - 1),
          action('Remove route', 'x', () => {
            list.splice(rIdx, 1);
            onChange?.();
            renderCustomRoutes();
          }, false)
        );

        row.append(sel, rowBtns);
        listHost.append(row);
      }

      const children = [customHead];
      if (list.length) {
        children.push(renderPriorityChain(list), listHost);
      } else {
        children.push(element('p', 'meta', profiles.length
          ? 'Select at least 1 proxy or Direct profile for this email.'
          : 'Create profiles in Profiles or Connections first.'));
      }
      customWrap.replaceChildren(...children);
    };

    routeSelect.addEventListener('change', () => {
      fb.routeMode = routeSelect.value;
      if (fb.routeMode === 'custom' && (!Array.isArray(fb.connectionPriority) || !fb.connectionPriority.length)) {
        fb.connectionPriority = defaultCustomFallbackPriority();
      }
      onChange?.();
      renderCustomRoutes();
    });

    routeBox.append(routeHint, customWrap);
    renderCustomRoutes();

    card.append(head, grid, routeBox);
    return card;
  });

  container.replaceChildren(...cards);
}

function buildAvatarColumn(contentNode, sequenceNumber, isDraft = false) {
  const col = element('div', 'automation-avatar-col');
  const mark = element('span', 'avatar-mark');
  if (typeof contentNode === 'string') mark.textContent = contentNode;
  else mark.append(contentNode);
  const seq = element('span', 'automation-seq-id' + (isDraft ? ' is-draft' : ''), isDraft ? 'NEW' : String(sequenceNumber));
  seq.title = isDraft ? 'Unsaved draft' : 'Sequence #' + sequenceNumber;
  col.append(mark, seq);
  return col;
}

function buildStatusSelect(currentStatus, onChange, ariaLabel = 'Task status') {
  const select = element('select', 'automation-status-select');
  const normalized = AUTOMATION_STATUS_LABELS[currentStatus] ? currentStatus : 'not_started';
  select.dataset.status = normalized;
  select.setAttribute('aria-label', ariaLabel);
  for (const [value, label] of AUTOMATION_STATUS_OPTIONS) {
    const opt = element('option', '', label);
    opt.value = value;
    opt.selected = value === normalized;
    select.append(opt);
  }
  select.addEventListener('change', () => {
    select.dataset.status = select.value;
    onChange(select.value, select);
  });
  return select;
}

function buildExpandedAutomationCard(entry) {
  const activeTask = !entry.isDraft && workspace.camoufox?.status === 'running' && workspace.camoufox?.activeConfigId === entry.id;
  const card = element('article', 'automation-item is-expanded' + (entry.isDraft ? ' is-draft' : '') + (activeTask ? ' is-active-task' : ''));
  card.dataset.automationKey = entry.key;

  const head = element('div', 'automation-item-head');
  const summary = element('div', 'automation-item-summary');
  const avatarCol = buildAvatarColumn(
    entry.isDraft ? icon('robot') : Array.from(deriveDisplayTitle(entry)).slice(0, 2).join('').toUpperCase(),
    entry.sequenceNumber ?? '',
    entry.isDraft
  );
  const info = element('div', 'automation-item-info');
  const titleRow = element('div', 'automation-item-title-row');
  const titleEl = element('strong', '', deriveDisplayTitle(entry));
  const pill = element('span', 'automation-status-pill ' + (entry.isDraft ? 'draft' : entry.dirty ? 'dirty' : 'saved'),
    entry.isDraft ? 'Draft · unsaved' : entry.dirty ? 'Unsaved changes' : 'Editing');
  const statusSelect = buildStatusSelect(entry.status, nextStatus => {
    entry.status = nextStatus;
    markDirty();
  }, 'Config status');
  statusSelect.dataset.autoField = 'status';
  titleRow.append(titleEl, statusSelect, pill);
  const activeLoginSession = (workspace.loginSessions ?? []).find(s => s.configId === config.id) ?? null;
  if (activeLoginSession) {
    titleRow.append(element('span', 'automation-active-pill', `LOGIN OPEN · ${activeLoginSession.routeName || 'Camoucat'}`));
  }

  if (activeTask) {
    const prefix = workspace.camoufox?.paused ? 'PAUSED' : workspace.camoufox?.status === 'starting' ? 'STARTING' : 'RUNNING';
    const routeLabel = workspace.camoufox?.activeRouteName ? ' · ' + workspace.camoufox.activeRouteName : '';
    const credLabel = formatActiveCredentialLabel(workspace.camoufox?.activeCredentialMode);
    titleRow.append(element('span', 'automation-active-pill', prefix + routeLabel + credLabel));
  }
  const headChainHost = element('div');
  headChainHost.append(renderPriorityChain(entry.connectionPriority));
  info.append(titleRow, headChainHost);
  summary.append(avatarCol, info);

  const headActions = element('div', 'automation-item-actions');
  const headerSaveBtn = element('button', 'btn btn-sm btn-primary');
  headerSaveBtn.type = 'button';
  headerSaveBtn.dataset.autoSave = '1';
  headerSaveBtn.disabled = automationSaving.has(entry.key);
  headerSaveBtn.append(icon('check'), document.createTextNode('Save'));

  if (!entry.isDraft) {
    headActions.append(action('Collapse', 'chevron-up', () => {
      automationEdits.delete(entry.id);
      renderAutomation(true);
    }, false));
  }
  headActions.append(
    action(entry.isDraft ? 'Discard draft' : 'Remove config', 'trash', () => {
      if (entry.isDraft) {
        automationDrafts = automationDrafts.filter(item => item.key !== entry.key);
        renderAutomation(true);
      } else {
        askRemoveAutomationConfig(entry);
      }
    }, false),
    headerSaveBtn
  );
  head.append(summary, headActions);

  const form = element('form', 'automation-form');
  form.noValidate = true;

  const markDirty = () => {
    entry.dirty = true;
    titleEl.textContent = deriveDisplayTitle(entry);
    if (!entry.isDraft) {
      pill.className = 'automation-status-pill dirty';
      pill.textContent = 'Unsaved changes';
    }
  };

  const makeField = (labelText, control, optionalHint = '') => {
    const wrap = element('div', 'automation-field');
    const lbl = element('label', 'form-label');
    lbl.append(document.createTextNode(labelText));
    if (optionalHint) lbl.append(element('small', '', optionalHint));
    wrap.append(lbl, control);
    return wrap;
  };

  // Section 1: Credentials & Target URL
  const secIdentity = element('div', 'automation-section-box');
  const secIdHead = element('div', 'automation-section-head');
  const secIdTitle = element('h3');
  secIdTitle.append(icon('user'), document.createTextNode('Account & Target Registration'));

  const idActions = element('div', 'automation-priority-actions');
  const swapCredsBtn = element('button', 'btn btn-sm');
  swapCredsBtn.type = 'button';
  swapCredsBtn.title = 'Swap Primary and Secondary email, username, and password';
  swapCredsBtn.dataset.autoSwapCreds = '1';
  swapCredsBtn.append(icon('arrows-exchange'), document.createTextNode('Swap Primary ↔ Secondary'));
  swapCredsBtn.addEventListener('click', () => {
    if (!Array.isArray(entry.fallbackEmails)) entry.fallbackEmails = [];
    const firstFb = entry.fallbackEmails[0] ?? null;
    const secEmail = firstFb ? firstFb.email : entry.secondaryEmail;
    const secUser = firstFb ? firstFb.username : entry.secondaryUsername;
    const secPass = firstFb ? firstFb.password : entry.secondaryPassword;
    const secHasPass = firstFb ? firstFb.hasPassword : entry.hasSecondaryPassword;
    const secClearPass = firstFb ? firstFb.clearPassword : entry.clearSecondaryPassword;
    const hasAnySecondary = Boolean(
      (secEmail || '').trim() ||
      (secUser || '').trim() ||
      secPass ||
      secHasPass
    );
    if (!hasAnySecondary) {
      notify('No secondary credentials to swap.', true);
      return;
    }
    const nextFirstFb = firstFb ?? createEmptyFallbackEmail('direct');
    const prevPrimary = {
      email: entry.primaryEmail,
      username: entry.username,
      password: entry.password,
      hasPassword: entry.hasPassword,
      clearPassword: entry.clearPassword
    };
    entry.primaryEmail = secEmail || '';
    entry.username = secUser || '';
    entry.password = secPass || '';
    entry.hasPassword = Boolean(secHasPass);
    entry.clearPassword = Boolean(secClearPass);

    nextFirstFb.email = prevPrimary.email || '';
    nextFirstFb.username = prevPrimary.username || '';
    nextFirstFb.password = prevPrimary.password || '';
    nextFirstFb.hasPassword = Boolean(prevPrimary.hasPassword);
    nextFirstFb.clearPassword = Boolean(prevPrimary.clearPassword);
    if (!firstFb) entry.fallbackEmails.unshift(nextFirstFb);

    entry.secondaryEmail = nextFirstFb.email;
    entry.secondaryUsername = nextFirstFb.username;
    entry.secondaryPassword = nextFirstFb.password;
    entry.hasSecondaryPassword = nextFirstFb.hasPassword;
    entry.clearSecondaryPassword = nextFirstFb.clearPassword;
    entry.swapSavedPasswords = !entry.swapSavedPasswords;
    markDirty();
    renderAutomation(true);
    notify('Swapped Primary ↔ Secondary credentials (click Save to apply)');
  });
  idActions.append(swapCredsBtn);

  secIdHead.append(secIdTitle, idActions);
  secIdentity.append(secIdHead);

  const gridId = element('div', 'automation-grid-2');

  const nameInput = element('input', 'form-control');
  nameInput.maxLength = 100;
  nameInput.placeholder = 'Auto-generated from URL & username';
  nameInput.value = entry.name;
  nameInput.dataset.autoField = 'name';
  nameInput.addEventListener('input', () => { entry.name = nameInput.value; markDirty(); });

  const urlInput = element('input', 'form-control');
  urlInput.type = 'url';
  urlInput.maxLength = 2048;
  urlInput.placeholder = 'https://example.com/ or https://example.com/register';
  urlInput.value = entry.targetUrl;
  urlInput.dataset.autoField = 'targetUrl';
  urlInput.addEventListener('input', () => { entry.targetUrl = urlInput.value; markDirty(); });

  const primaryEmailInput = element('input', 'form-control');
  primaryEmailInput.type = 'email';
  primaryEmailInput.maxLength = 320;
  primaryEmailInput.placeholder = 'primary@example.com';
  primaryEmailInput.value = entry.primaryEmail;
  primaryEmailInput.dataset.autoField = 'primaryEmail';
  primaryEmailInput.addEventListener('input', () => { entry.primaryEmail = primaryEmailInput.value; markDirty(); });

  const usernameInput = element('input', 'form-control');
  usernameInput.maxLength = 128;
  usernameInput.autocomplete = 'off';
  usernameInput.placeholder = 'e.g. studio_north';
  usernameInput.value = entry.username;
  usernameInput.dataset.autoField = 'username';
  usernameInput.addEventListener('input', () => { entry.username = usernameInput.value; markDirty(); });

  const passWrap = element('div', 'automation-pass-wrap');
  const passInput = element('input', 'form-control');
  passInput.type = 'password';
  passInput.maxLength = 2048;
  passInput.autocomplete = 'new-password';
  passInput.placeholder = entry.hasPassword ? 'Saved password (leave blank to keep)' : 'Enter password';
  passInput.value = entry.password;
  passInput.dataset.autoField = 'password';
  passInput.addEventListener('input', () => { entry.password = passInput.value; markDirty(); });

  const passToggle = element('button', 'icon-button automation-pass-toggle');
  passToggle.type = 'button';
  passToggle.title = 'Show password';
  passToggle.setAttribute('aria-label', 'Show password');
  passToggle.append(icon('eye'));
  passToggle.addEventListener('click', () => {
    const reveal = passInput.type === 'password';
    passInput.type = reveal ? 'text' : 'password';
    passToggle.firstElementChild.className = reveal ? 'ti ti-eye-off' : 'ti ti-eye';
    passToggle.title = reveal ? 'Hide password' : 'Show password';
    passToggle.setAttribute('aria-label', passToggle.title);
  });
  passWrap.append(passInput, passToggle);

  const passFieldWrap = makeField('Password', passWrap, entry.hasPassword ? 'Saved encrypted' : '');
  if (entry.hasPassword) {
    const clearLbl = element('label', 'form-check');
    const clearBox = element('input', 'form-check-input');
    clearBox.type = 'checkbox';
    clearBox.checked = Boolean(entry.clearPassword);
    clearBox.addEventListener('change', () => { entry.clearPassword = clearBox.checked; markDirty(); });
    clearLbl.append(clearBox, element('span', 'form-check-label', 'Remove saved password'));
    passFieldWrap.append(clearLbl);
  }

  const customReportInput = element('input', 'form-control');
  customReportInput.maxLength = 1000;
  customReportInput.placeholder = 'Optional note / custom status (e.g. reCAPTCHA broken on proxy, retry later…)';
  customReportInput.value = entry.customReport ?? '';
  customReportInput.dataset.autoField = 'customReport';
  customReportInput.addEventListener('input', () => { entry.customReport = customReportInput.value; markDirty(); });

  gridId.append(
    makeField('Config name', nameInput, 'Optional'),
    makeField('Target website or registration URL', urlInput, 'Required'),
    makeField('Primary email', primaryEmailInput, 'Required'),
    makeField('Username', usernameInput, 'Required'),
    passFieldWrap
  );

  // Fallback emails (#2, #3, #4, ...) with per-email proxy routing
  if (!Array.isArray(entry.fallbackEmails)) entry.fallbackEmails = [];
  const fbSection = element('div', 'fallback-emails-section');
  const fbHead = element('div', 'automation-section-head');
  const fbTitle = element('h3');
  fbTitle.append(icon('mail-forward'), document.createTextNode('Fallback emails (Email #2, #3, …)'));
  const fbActions = element('div', 'automation-priority-actions');
  const fbCountBadge = element('span', 'automation-priority-count');
  const addFbBtn = element('button', 'btn btn-sm btn-outline-primary');
  addFbBtn.type = 'button';
  addFbBtn.append(icon('plus'), document.createTextNode('Add email'));
  fbActions.append(fbCountBadge, addFbBtn);
  fbHead.append(fbTitle, fbActions);

  const fbListHost = element('div', 'fallback-emails-list');
  const syncFallbackHeader = () => {
    fbCountBadge.textContent = `${entry.fallbackEmails.length} fallback${entry.fallbackEmails.length === 1 ? '' : 's'}`;
    addFbBtn.disabled = entry.fallbackEmails.length >= AUTOMATION_MAX_FALLBACK_EMAILS;
    entry.secondaryEmail = entry.fallbackEmails[0]?.email ?? '';
    entry.secondaryUsername = entry.fallbackEmails[0]?.username ?? '';
  };
  const refreshFallbackEditor = () => {
    syncFallbackHeader();
    renderFallbackEmailsList(fbListHost, entry.fallbackEmails, {
      showUsername: true,
      allowClearSavedPassword: true,
      onChange: () => {
        syncFallbackHeader();
        markDirty();
      }
    });
  };
  addFbBtn.addEventListener('click', () => {
    if (entry.fallbackEmails.length >= AUTOMATION_MAX_FALLBACK_EMAILS) return;
    entry.fallbackEmails.push(createEmptyFallbackEmail('direct'));
    markDirty();
    refreshFallbackEditor();
  });
  refreshFallbackEditor();
  fbSection.append(fbHead, fbListHost);

  const reportFieldWrap = makeField('Custom report / note', customReportInput, 'Optional');
  reportFieldWrap.style.marginTop = '10px';
  secIdentity.append(gridId, fbSection, reportFieldWrap);

  // Section 2: Date of birth & Location / Timezone
  const secBio = element('div', 'automation-section-box');
  const secBioHead = element('div', 'automation-section-head');
  const secBioTitle = element('h3');
  secBioTitle.append(icon('calendar'), document.createTextNode('Date of birth & Location / Timezone'));

  const bioActions = element('div', 'automation-priority-actions');
  const fillBioBtn = element('button', 'btn btn-sm');
  fillBioBtn.type = 'button';
  fillBioBtn.dataset.autoFillBioAi = '1';
  fillBioBtn.append(icon('sparkles'), document.createTextNode('Fill with AI'));
  bioActions.append(fillBioBtn);

  secBioHead.append(secBioTitle, bioActions);
  secBio.append(secBioHead);

  const gridBio = element('div', 'automation-grid-3');

  const dobRow = element('div', 'automation-dob-row');
  const dayInput = element('input', 'form-control');
  dayInput.type = 'number';
  dayInput.min = '1';
  dayInput.max = '31';
  dayInput.placeholder = 'DD';
  dayInput.setAttribute('aria-label', 'Birth day');
  dayInput.value = entry.dob.day ?? '';
  dayInput.dataset.autoField = 'dobDay';
  dayInput.addEventListener('input', () => { entry.dob.day = dayInput.value; markDirty(); });

  const monthSelect = element('select', 'form-select');
  monthSelect.setAttribute('aria-label', 'Birth month');
  monthSelect.dataset.autoField = 'dobMonth';
  const blankMonth = element('option', '', 'Month');
  blankMonth.value = '';
  monthSelect.append(blankMonth);
  for (const [num, label] of AUTOMATION_MONTHS) {
    const opt = element('option', '', label);
    opt.value = String(num);
    if (String(entry.dob.month) === String(num)) opt.selected = true;
    monthSelect.append(opt);
  }
  monthSelect.addEventListener('change', () => { entry.dob.month = monthSelect.value; markDirty(); });

  const yearInput = element('input', 'form-control');
  yearInput.type = 'number';
  yearInput.min = '1900';
  yearInput.max = String(new Date().getFullYear());
  yearInput.placeholder = 'YYYY';
  yearInput.setAttribute('aria-label', 'Birth year');
  yearInput.value = entry.dob.year ?? '';
  yearInput.dataset.autoField = 'dobYear';
  yearInput.addEventListener('input', () => { entry.dob.year = yearInput.value; markDirty(); });

  dobRow.append(dayInput, monthSelect, yearInput);

  const locationInput = element('input', 'form-control');
  locationInput.maxLength = 160;
  locationInput.placeholder = 'e.g. Bratislava, Slovakia';
  locationInput.value = entry.location;
  locationInput.dataset.autoField = 'location';
  locationInput.addEventListener('input', () => { entry.location = locationInput.value; markDirty(); });

  const tzInput = element('input', 'form-control');
  tzInput.maxLength = 80;
  tzInput.setAttribute('list', 'automation-timezones');
  tzInput.placeholder = 'e.g. Europe/Bratislava';
  tzInput.value = entry.timezone;
  tzInput.dataset.autoField = 'timezone';
  tzInput.addEventListener('input', () => { entry.timezone = tzInput.value; markDirty(); });

  fillBioBtn.addEventListener('click', async () => {
    fillBioBtn.disabled = true;
    fillBioBtn.replaceChildren(icon('sparkles'), document.createTextNode('Filling…'));
    try {
      const bio = await api.automationFillBioAi();
      entry.dob = {
        day: bio.dob?.day ?? '',
        month: bio.dob?.month ?? '',
        year: bio.dob?.year ?? ''
      };
      entry.location = bio.location ?? '';
      entry.timezone = bio.timezone ?? '';
      dayInput.value = String(entry.dob.day ?? '');
      monthSelect.value = String(entry.dob.month ?? '');
      yearInput.value = String(entry.dob.year ?? '');
      locationInput.value = entry.location;
      tzInput.value = entry.timezone;
      markDirty();
      notify(`Filled US bio: ${entry.location} (${entry.timezone})`);
    } catch (error) {
      notify(error.message, true);
    } finally {
      fillBioBtn.disabled = false;
      fillBioBtn.replaceChildren(icon('sparkles'), document.createTextNode('Fill with AI'));
    }
  });

  gridBio.append(
    makeField('Date of birth (Day / Month / Year)', dobRow),
    makeField('Location', locationInput),
    makeField('Timezone (IANA)', tzInput)
  );
  secBio.append(gridBio);

  // Section 3: Connection Priority Order
  const secPriority = buildPriorityEditor(entry, headChainHost, markDirty);

  // Section 4: Raw HTML Source & Live Parser
  const secHtml = element('div', 'automation-section-box');
  const secHtmlHead = element('div', 'automation-section-head');
  const secHtmlTitle = element('h3');
  secHtmlTitle.append(icon('code'), document.createTextNode('Registration page raw HTML source'));

  const htmlActions = element('div', 'automation-priority-actions');
  const fetchHtmlBtn = element('button', 'btn btn-sm');
  fetchHtmlBtn.type = 'button';
  fetchHtmlBtn.append(icon('world'), document.createTextNode('Fetch source'));
  const parseBtn = element('button', 'btn btn-sm');
  parseBtn.type = 'button';
  parseBtn.append(icon('sparkles'), document.createTextNode('Parse fields'));
  const clearHtmlBtn = element('button', 'btn btn-sm');
  clearHtmlBtn.type = 'button';
  clearHtmlBtn.textContent = 'Clear HTML';
  htmlActions.append(fetchHtmlBtn, parseBtn, clearHtmlBtn);
  secHtmlHead.append(secHtmlTitle, htmlActions);

  const htmlArea = element('textarea', 'form-control automation-html-input');
  htmlArea.rows = 6;
  htmlArea.spellcheck = false;
  htmlArea.placeholder = 'Paste raw HTML source of the registration page here… All inputs, selects, labels, selectors, and roles are parsed automatically.';
  htmlArea.value = entry.rawHtml;
  htmlArea.dataset.autoField = 'rawHtml';

  const parsedBox = element('div', 'automation-parsed-box');
  renderParsedHtmlPreview(parsedBox, entry.rawHtml, entry.parsedHtml, false);

  htmlArea.addEventListener('input', () => {
    entry.rawHtml = htmlArea.value;
    if (entry.rawHtml.trim()) entry.htmlFetchError = '';
    markDirty();
    scheduleHtmlParse(entry, parsedBox, false);
  });
  fetchHtmlBtn.addEventListener('click', async () => {
    const target = String(urlInput.value || entry.targetUrl || '').trim();
    if (!target) {
      notify('Enter a target URL first.', true);
      return;
    }
    fetchHtmlBtn.disabled = true;
    fetchHtmlBtn.replaceChildren(icon('world'), document.createTextNode('Fetching…'));
    try {
      const res = await api.automationFetchSource(target);
      if (res.ok) {
        htmlArea.value = res.rawHtml;
        entry.rawHtml = res.rawHtml;
        entry.htmlFetchError = '';
        markDirty();
        scheduleHtmlParse(entry, parsedBox, true);
        notify(`Loaded view-source (${Math.round(res.rawHtml.length / 1024)} KB)`);
      } else {
        entry.htmlFetchError = res.error || 'Nepodarilo sa načítať view-source.';
        notify(entry.htmlFetchError, true);
      }
    } catch (error) {
      notify(error.message, true);
    } finally {
      fetchHtmlBtn.disabled = false;
      fetchHtmlBtn.replaceChildren(icon('world'), document.createTextNode('Fetch source'));
    }
  });
  parseBtn.addEventListener('click', () => {
    entry.rawHtml = htmlArea.value;
    scheduleHtmlParse(entry, parsedBox, true);
  });
  clearHtmlBtn.addEventListener('click', () => {
    htmlArea.value = '';
    entry.rawHtml = '';
    entry.parsedHtml = emptyParsedHtml();
    markDirty();
    renderParsedHtmlPreview(parsedBox, '', entry.parsedHtml, false);
  });

  secHtml.append(secHtmlHead, htmlArea, parsedBox);

  // Footer
  const footer = element('div', 'automation-form-footer');
  const errorEl = element('p', 'form-error');
  errorEl.setAttribute('role', 'alert');
  errorEl.hidden = !entry.error;
  errorEl.textContent = entry.error || '';

  const footerActions = element('div', 'automation-form-footer-actions');
  const cancelBtn = element('button', 'btn');
  cancelBtn.type = 'button';
  cancelBtn.textContent = entry.isDraft ? 'Discard' : 'Cancel';
  cancelBtn.addEventListener('click', () => {
    if (entry.isDraft) {
      automationDrafts = automationDrafts.filter(item => item.key !== entry.key);
    } else {
      automationEdits.delete(entry.id);
    }
    renderAutomation(true);
  });

  const saveBtn = element('button', 'btn btn-primary');
  saveBtn.type = 'submit';
  saveBtn.dataset.autoSave = '1';
  saveBtn.disabled = automationSaving.has(entry.key);
  saveBtn.append(icon('check'), document.createTextNode('Save config'));

  footerActions.append(cancelBtn, saveBtn);
  footer.append(errorEl, footerActions);

  form.append(secIdentity, secBio, secPriority, secHtml, footer);
  form.addEventListener('submit', event => {
    event.preventDefault();
    saveAutomationEntry(entry, errorEl);
  });
  headerSaveBtn.addEventListener('click', () => saveAutomationEntry(entry, errorEl));

  card.append(head, form);
  return card;
}

function resolveRegisteredRouteForUI(config) {
  const lr = config?.lastResult;
  if (!lr || typeof lr !== 'object') return null;
  const profiles = workspace.profiles ?? [];
  const rawRoute = String(lr.route || '').trim();
  const match = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(rawRoute);
  const parsedName = (match ? match[1] : rawRoute).trim();
  const detailParts = match ? match[2].split('·').map(p => p.trim()).filter(Boolean) : [];
  const parsedScheme = (detailParts[0] || '').toLowerCase();

  const rawName = String(lr.routeName || parsedName || '').trim();
  const rawScheme = String(lr.routeScheme || (['direct', 'tor', 'socks5', 'http', 'https'].includes(parsedScheme) ? parsedScheme : (/\bdirect\b/i.test(rawRoute) ? 'direct' : ''))).trim().toLowerCase();
  const rawIp = String(lr.routeIp || detailParts[1] || '').trim();
  const rawProfileId = typeof lr.routeProfileId === 'string' ? lr.routeProfileId.trim() : '';
  if (!rawProfileId && !rawName && !rawScheme) return null;

  if (rawProfileId) {
    const byId = profiles.find(p => p.id === rawProfileId);
    if (byId) return { profileId: byId.id, name: byId.name, scheme: byId.scheme || rawScheme, ip: rawIp, rawRoute: rawRoute || byId.name };
  }
  if (rawName) {
    const low = rawName.toLowerCase();
    const byName = profiles.find(p => String(p.name || '').trim().toLowerCase() === low);
    if (byName) return { profileId: byName.id, name: byName.name, scheme: byName.scheme || rawScheme, ip: rawIp, rawRoute: rawRoute || byName.name };
  }
  if (rawScheme === 'direct' || /^direct$/i.test(rawName)) {
    const directP = profiles.find(p => p.scheme === 'direct');
    return { profileId: directP ? directP.id : '__direct__', name: directP ? directP.name : (rawName || 'Direct'), scheme: 'direct', ip: rawIp, rawRoute: rawRoute || 'Direct' };
  }
  if (rawName) {
    const low = rawName.toLowerCase();
    if (low.includes('gateway')) {
      const gw = profiles.find(p => p.scheme !== 'direct' && String(p.name || '').toLowerCase().includes('gateway'));
      if (gw) return { profileId: gw.id, name: gw.name, scheme: gw.scheme, ip: rawIp, rawRoute: rawRoute || gw.name };
    }
    if (low.includes('vps')) {
      const vps = profiles.find(p => p.scheme !== 'direct' && String(p.name || '').toLowerCase().includes('vps'));
      if (vps) return { profileId: vps.id, name: vps.name, scheme: vps.scheme, ip: rawIp, rawRoute: rawRoute || vps.name };
    }
  }
  return { profileId: rawProfileId || (rawScheme === 'direct' ? '__direct__' : ''), name: rawName || (rawScheme ? rawScheme.toUpperCase() : 'Direct'), scheme: rawScheme, ip: rawIp, rawRoute: rawRoute || rawName };
}

function buildCollapsedAutomationCard(config) {
  const activeTask = (workspace.camoufox?.status === 'running' || workspace.camoufox?.status === 'starting') && workspace.camoufox?.activeConfigId === config.id;
  const card = element('article', 'automation-item' + (activeTask ? ' is-active-task' : ''));
  card.dataset.automationKey = config.id;

  const head = element('div', 'automation-item-head');
  const summary = element('div', 'automation-item-summary');
  const avatarCol = buildAvatarColumn(
    Array.from(deriveDisplayTitle(config)).slice(0, 2).join('').toUpperCase(),
    config.sequenceNumber ?? 1,
    false
  );

  const info = element('div', 'automation-item-info');
  const titleRow = element('div', 'automation-item-title-row');
  titleRow.append(element('strong', '', deriveDisplayTitle(config)));

  const statusSelect = buildStatusSelect(config.status, async (nextStatus, selectEl) => {
    selectEl.disabled = true;
    try {
      await api.automationSetStatus(config.id, nextStatus);
      if (nextStatus === 'on_hold' && !config.customReport) {
        automationReportEdits.add(config.id);
      }
      await refresh();
      renderAutomation(true);
      if (nextStatus === 'on_hold' && !config.customReport) {
        const inputEl = document.querySelector(`[data-auto-report-input="${config.id}"]`);
        inputEl?.focus();
      }
    } catch (error) {
      selectEl.value = config.status ?? 'not_started';
      selectEl.dataset.status = selectEl.value;
      notify(error.message, true);
    } finally {
      selectEl.disabled = false;
    }
  }, `Status for config #${config.sequenceNumber ?? 1}`);
  statusSelect.dataset.autoStatusId = config.id;
  titleRow.append(statusSelect);

  const usedCredMode = ['waiting_for_verification', 'to_be_approved', 'finished'].includes(config.status)
    ? (config.lastResult?.credentialMode
      || (/secondary credentials/i.test(config.lastResult?.reason || '') ? 'secondary' : (config.lastResult ? 'primary' : '')))
    : '';

  if (usedCredMode) {
    const isFallback = usedCredMode !== 'primary';
    const fbIdx = usedCredMode === 'secondary'
      ? 0
      : (typeof usedCredMode === 'string' && usedCredMode.startsWith('fallback:')
          ? Number.parseInt(usedCredMode.slice('fallback:'.length), 10)
          : -1);
    const fbEntry = fbIdx >= 0 ? (config.fallbackEmails ?? [])[fbIdx] : null;
    const modeTitle = !isFallback ? 'Primary' : (fbIdx === 0 ? 'Secondary' : `Email #${fbIdx + 2}`);
    const usedEmail = config.lastResult?.registeredEmail
      || fbEntry?.email
      || (fbIdx === 0 ? config.secondaryEmail : '')
      || config.primaryEmail
      || '';
    const credPill = element('span', 'automation-cred-pill ' + (isFallback ? 'is-secondary' : 'is-primary'));
    credPill.title = `Registered with ${modeTitle} email: ${usedEmail}`;
    credPill.append(
      icon('mail'),
      document.createTextNode(usedEmail ? `${modeTitle} · ${usedEmail}` : `${modeTitle} email`)
    );
    titleRow.append(credPill);
  }

  const regRouteInfo = ['waiting_for_verification', 'to_be_approved', 'finished'].includes(config.status)
    ? resolveRegisteredRouteForUI(config)
    : null;
  if (regRouteInfo && regRouteInfo.name) {
    const routeClass = regRouteInfo.scheme === 'direct'
      ? 'is-direct'
      : regRouteInfo.scheme === 'tor'
        ? 'is-tor'
        : 'is-proxy';
    const routeIcon = regRouteInfo.scheme === 'direct' ? 'world' : regRouteInfo.scheme === 'tor' ? 'shield-lock' : 'server';
    const routePill = element('span', 'automation-route-used-pill ' + routeClass);
    routePill.title = `Registered via ${regRouteInfo.rawRoute || regRouteInfo.name}`;
    routePill.append(icon(routeIcon), document.createTextNode(regRouteInfo.name));
    titleRow.append(routePill);
  }

  const activeLoginSession = (workspace.loginSessions ?? []).find(s => s.configId === config.id) ?? null;
  if (activeLoginSession) {
    titleRow.append(element('span', 'automation-active-pill', `LOGIN OPEN · ${activeLoginSession.routeName || 'Camoucat'}`));
  }

  if (activeTask) {
    const prefix = workspace.camoufox?.paused ? 'PAUSED' : workspace.camoufox?.status === 'starting' ? 'STARTING' : 'RUNNING';
    const routeLabel = workspace.camoufox?.activeRouteName ? ' · ' + workspace.camoufox.activeRouteName : '';
    const credLabel = formatActiveCredentialLabel(workspace.camoufox?.activeCredentialMode);
    titleRow.append(element('span', 'automation-active-pill', prefix + routeLabel + credLabel));
  }

  const fieldCount = config.parsedHtml?.summary?.total ?? 0;
  if (fieldCount) {
    titleRow.append(element('span', 'automation-status-pill saved', `${fieldCount} HTML field${fieldCount === 1 ? '' : 's'}`));
  }
  const savedPasswordEntries = [];
  if (config.hasPassword) {
    savedPasswordEntries.push({ mode: 'primary', label: 'Primary', email: config.primaryEmail || 'Primary account' });
  }
  const fbListForCopy = Array.isArray(config.fallbackEmails) ? config.fallbackEmails : [];
  if (fbListForCopy.length > 0) {
    fbListForCopy.forEach((fb, idx) => {
      if (!fb?.hasPassword) return;
      savedPasswordEntries.push({
        mode: idx === 0 ? 'secondary' : `fallback:${idx}`,
        label: idx === 0 ? 'Secondary' : `Email #${idx + 2}`,
        email: fb.email || (idx === 0 ? 'Secondary account' : `Fallback Email #${idx + 2}`)
      });
    });
  } else if (config.hasSecondaryPassword) {
    savedPasswordEntries.push({ mode: 'secondary', label: 'Secondary', email: config.secondaryEmail || 'Secondary account' });
  }
  if (savedPasswordEntries.length > 0) {
    const hasMultiplePasswords = savedPasswordEntries.length > 1;
    const passWrap = element('span', 'automation-copy-pass-wrap');

    const formatCopyModeLabel = mode => {
      if (mode === 'secondary') return 'Secondary';
      if (typeof mode === 'string' && mode.startsWith('fallback:')) {
        const idx = Number.parseInt(mode.slice('fallback:'.length), 10);
        if (Number.isInteger(idx) && idx >= 0) return `Email #${idx + 2}`;
      }
      return 'Primary';
    };

    const doCopyPassword = async mode => {
      try {
        const res = await api.automationCopyPassword(config.id, mode);
        const modeLabel = formatCopyModeLabel(res?.mode);
        const suffix = res?.email ? ` (${res.email})` : '';
        notify(`Copied ${modeLabel} password${suffix}`);
      } catch (error) {
        notify(error.message, true);
      }
    };

    const closeAllPassMenus = () => {
      document.querySelectorAll('.automation-copy-pass-menu.is-open').forEach(m => m.classList.remove('is-open'));
    };

    let menuEl = null;
    if (hasMultiplePasswords) {
      menuEl = element('div', 'automation-copy-pass-menu');
      for (const optInfo of savedPasswordEntries) {
        const optBtn = element('button', 'automation-copy-pass-option');
        optBtn.type = 'button';
        optBtn.append(
          icon('copy'),
          element('span', 'automation-copy-pass-opt-title', `Copy ${optInfo.label}`),
          element('small', '', optInfo.email)
        );
        optBtn.addEventListener('click', event => {
          event.stopPropagation();
          menuEl.classList.remove('is-open');
          void doCopyPassword(optInfo.mode);
        });
        menuEl.append(optBtn);
      }
    }

    const copyBtn = element('button', 'automation-copy-pass-btn');
    copyBtn.type = 'button';
    if (usedCredMode) {
      const targetMode = usedCredMode;
      copyBtn.title = `Copy ${formatCopyModeLabel(targetMode)} password used for registration`;
      copyBtn.append(icon('copy'), document.createTextNode('Copy Password'));
      copyBtn.addEventListener('click', event => {
        event.stopPropagation();
        closeAllPassMenus();
        void doCopyPassword(targetMode);
      });
      passWrap.append(copyBtn);
      if (hasMultiplePasswords && menuEl) {
        const caretBtn = element('button', 'automation-copy-pass-caret');
        caretBtn.type = 'button';
        caretBtn.title = 'Choose which account password to copy';
        caretBtn.setAttribute('aria-label', 'Choose account password');
        caretBtn.append(icon('chevron-down'));
        caretBtn.addEventListener('click', event => {
          event.stopPropagation();
          const willOpen = !menuEl.classList.contains('is-open');
          closeAllPassMenus();
          if (willOpen) menuEl.classList.add('is-open');
        });
        passWrap.append(caretBtn, menuEl);
      }
    } else if (hasMultiplePasswords && menuEl) {
      copyBtn.title = 'Choose which account password to copy';
      copyBtn.append(icon('copy'), document.createTextNode('Copy Password'), icon('chevron-down'));
      copyBtn.addEventListener('click', event => {
        event.stopPropagation();
        const willOpen = !menuEl.classList.contains('is-open');
        closeAllPassMenus();
        if (willOpen) menuEl.classList.add('is-open');
      });
      passWrap.append(copyBtn, menuEl);
    } else {
      const single = savedPasswordEntries[0];
      copyBtn.title = `Copy ${single.label} password`;
      copyBtn.append(icon('copy'), document.createTextNode('Copy Password'));
      copyBtn.addEventListener('click', event => {
        event.stopPropagation();
        void doCopyPassword(single.mode);
      });
      passWrap.append(copyBtn);
    }

    titleRow.append(passWrap);
  }
  if (!config.customReport && !automationReportEdits.has(config.id)) {
    const addReportBtn = element('button', 'automation-report-trigger');
    addReportBtn.type = 'button';
    addReportBtn.title = 'Add custom report or note';
    addReportBtn.append(icon('plus'), document.createTextNode('Report'));
    addReportBtn.addEventListener('click', () => {
      automationReportEdits.add(config.id);
      renderAutomation(true);
      const inputEl = document.querySelector(`[data-auto-report-input="${config.id}"]`);
      inputEl?.focus();
    });
    titleRow.append(addReportBtn);
  }

  const meta = element('div', 'automation-summary-meta');
  const addMeta = (symbol, text) => {
    if (!text) return;
    const item = element('span');
    item.title = text;
    item.append(icon(symbol), document.createTextNode(text));
    meta.append(item);
  };
  addMeta('link', config.targetUrl);
  const fbEmailCount = Array.isArray(config.fallbackEmails)
    ? config.fallbackEmails.filter(fb => fb?.email).length
    : (config.secondaryEmail ? 1 : 0);
  addMeta('mail', fbEmailCount > 0 ? `${config.primaryEmail} (+${fbEmailCount} fallback${fbEmailCount === 1 ? '' : 's'})` : config.primaryEmail);
  addMeta('user', config.secondaryUsername ? `${config.username} (+1 fallback)` : config.username);
  addMeta('calendar', formatDobDisplay(config.dob));
  addMeta('world', [config.location, config.timezone].filter(Boolean).join(' · '));
  const regAtIso = config.registeredAt || (['waiting_for_verification', 'to_be_approved', 'finished'].includes(config.status) ? (config.lastResult?.at || config.updatedAt) : '');
  const regAtText = formatRegisteredAtDisplay(regAtIso, false);
  if (regAtText) {
    const regItem = element('span');
    regItem.title = `Registered: ${formatRegisteredAtDisplay(regAtIso, true)}`;
    regItem.append(icon('clock'), document.createTextNode(`Reg: ${regAtText}`));
    meta.append(regItem);
  }

  info.append(titleRow, meta, renderPriorityChain(config.connectionPriority));
  const isEditingReport = automationReportEdits.has(config.id);
  const hasCustomReport = Boolean(config.customReport);
  const hasAiResult = Boolean(config.lastResult?.reason);
  if (isEditingReport || hasCustomReport || hasAiResult) {
    const reportStack = element('div', 'automation-report-stack');

    if (isEditingReport) {
      const editorForm = element('form', 'automation-report-editor');
      const reportInput = element('input', 'form-control');
      reportInput.type = 'text';
      reportInput.maxLength = 1000;
      reportInput.placeholder = 'Write custom report / status note (e.g. reCAPTCHA issue, retry later)…';
      reportInput.value = config.customReport || '';
      reportInput.dataset.autoReportInput = config.id;

      const saveReportBtn = element('button', 'btn btn-sm btn-primary');
      saveReportBtn.type = 'submit';
      saveReportBtn.append(icon('check'), document.createTextNode('Save'));

      const cancelReportBtn = element('button', 'btn btn-sm');
      cancelReportBtn.type = 'button';
      cancelReportBtn.textContent = 'Cancel';
      cancelReportBtn.addEventListener('click', () => {
        automationReportEdits.delete(config.id);
        renderAutomation(true);
      });

      reportInput.addEventListener('keydown', ev => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          automationReportEdits.delete(config.id);
          renderAutomation(true);
        }
      });

      editorForm.addEventListener('submit', async ev => {
        ev.preventDefault();
        saveReportBtn.disabled = true;
        try {
          await api.automationSetReport(config.id, reportInput.value);
          automationReportEdits.delete(config.id);
          await refresh();
          renderAutomation(true);
        } catch (error) {
          notify(error.message, true);
        } finally {
          saveReportBtn.disabled = false;
        }
      });

      editorForm.append(reportInput, saveReportBtn, cancelReportBtn);
      reportStack.append(editorForm);
    } else if (hasCustomReport) {
      const customLine = element('div', 'automation-ai-result is-custom');
      const customText = element('span', 'automation-ai-result-text', config.customReport);
      const customActions = element('span', 'automation-ai-result-actions');

      const editReportBtn = element('button', 'automation-result-btn');
      editReportBtn.type = 'button';
      editReportBtn.title = 'Edit custom report';
      editReportBtn.setAttribute('aria-label', 'Edit custom report');
      editReportBtn.append(icon('pencil'));
      editReportBtn.addEventListener('click', () => {
        automationReportEdits.add(config.id);
        renderAutomation(true);
        const inputEl = document.querySelector(`[data-auto-report-input="${config.id}"]`);
        inputEl?.focus();
        inputEl?.select();
      });

      const clearCustomBtn = element('button', 'automation-result-btn');
      clearCustomBtn.type = 'button';
      clearCustomBtn.title = 'Delete custom report';
      clearCustomBtn.setAttribute('aria-label', 'Delete custom report');
      clearCustomBtn.append(icon('x'));
      clearCustomBtn.addEventListener('click', async () => {
        clearCustomBtn.disabled = true;
        try {
          await api.automationSetReport(config.id, '');
          await refresh();
          renderAutomation(true);
        } catch (error) {
          notify(error.message, true);
        } finally {
          clearCustomBtn.disabled = false;
        }
      });

      customActions.append(editReportBtn, clearCustomBtn);
      customLine.append(icon('pencil'), customText, customActions);
      reportStack.append(customLine);
    }

    if (hasAiResult) {
      const resLine = element('div', 'automation-ai-result');
      const resText = element('span', 'automation-ai-result-text', config.lastResult.reason);
      const resActions = element('span', 'automation-ai-result-actions');
      const clearResBtn = element('button', 'automation-result-btn');
      clearResBtn.type = 'button';
      clearResBtn.title = 'Delete report message';
      clearResBtn.setAttribute('aria-label', 'Delete report message');
      clearResBtn.append(icon('x'));
      clearResBtn.addEventListener('click', async () => {
        clearResBtn.disabled = true;
        try {
          await api.automationClearResult(config.id);
          await refresh();
          renderAutomation(true);
        } catch (error) {
          notify(error.message, true);
        } finally {
          clearResBtn.disabled = false;
        }
      });
      resActions.append(clearResBtn);
      resLine.append(icon('sparkles'), resText, resActions);
      reportStack.append(resLine);
    }

    info.append(reportStack);
  }
  summary.append(avatarCol, info);

  const actions = element('div', 'automation-item-actions');
  const startManualBtn = element('button', 'btn btn-sm btn-primary');
  startManualBtn.type = 'button';
  startManualBtn.append(icon('player-play'), document.createTextNode('Open'));
  startManualBtn.addEventListener('click', () => openManualLaunchDialog(config, 'open'));

  const loginBtn = element('button', 'btn btn-sm' + (activeLoginSession ? ' btn-outline-primary' : ''));
  loginBtn.type = 'button';
  if (activeLoginSession) {
    loginBtn.title = 'Refill email & password on the currently open Camoucat login page and submit';
    loginBtn.append(icon('sparkles'), document.createTextNode('Refill Login'));
    loginBtn.addEventListener('click', async () => {
      loginBtn.disabled = true;
      try {
        await api.automationLoginRefill({ configId: config.id, autoSubmit: true });
      } catch (error) {
        notify(error.message, true);
      } finally {
        loginBtn.disabled = false;
      }
    });
  } else {
    loginBtn.title = 'Auto-login with Camoucat using registered email, password, and server';
    loginBtn.append(icon('login'), document.createTextNode('Login'));
    loginBtn.addEventListener('click', () => openManualLaunchDialog(config, 'login'));
  }

  const editBtn = element('button', 'btn btn-sm');
  editBtn.type = 'button';
  editBtn.append(icon('pencil'), document.createTextNode('Edit'));
  editBtn.addEventListener('click', () => {
    automationEdits.set(config.id, cloneSavedForEdit(config));
    renderAutomation(true);
  });

  actions.append(
    startManualBtn,
    loginBtn,
    editBtn,
    action('Duplicate config', 'copy', () => addAutomationDraft(config), false),
    action('Remove config', 'trash', () => askRemoveAutomationConfig(config), false)
  );

  head.append(summary, actions);
  card.append(head);
  return card;
}

function renderCamoufoxControls() {
  const cf = workspace.camoufox ?? {status: 'idle', message: '', version: '', activeConfigId: null, activeSequenceNumber: null};
  const busy = cf.status === 'installing' || cf.status === 'starting';
  const running = cf.status === 'running';
  const activeTask = running && Boolean(cf.activeConfigId);
  const startBtn = $('automation-start');
  startBtn.disabled = busy || activeTask;
  startBtn.classList.toggle('is-running', activeTask);
  const label = cf.status === 'installing'
    ? 'Downloading…'
    : cf.status === 'starting'
      ? 'Starting…'
      : activeTask
        ? `Running #${cf.activeSequenceNumber ?? ''}`
        : 'START';
  startBtn.replaceChildren(icon(activeTask ? 'check' : 'player-play'), document.createTextNode(label));

  const banner = $('automation-camoufox-banner');
  const showBanner = view === 'automation' && Boolean(cf.message);
  banner.hidden = !showBanner;
  banner.classList.toggle('failed', cf.status === 'error');
  banner.classList.toggle('paused', Boolean(cf.paused));
  $('automation-camoufox-message').textContent = cf.message || '';

  const pauseBtn = $('automation-camoufox-pause');
  pauseBtn.hidden = !activeTask;
  const resumeMode = Boolean(cf.paused || cf.needsAttention);
  pauseBtn.classList.toggle('btn-primary', resumeMode);
  pauseBtn.replaceChildren(
    icon(resumeMode ? 'player-play' : 'player-pause'),
    document.createTextNode(resumeMode ? ' Continue' : ' Pause')
  );
  pauseBtn.title = cf.paused
    ? 'Resume automation from where it was paused'
    : cf.needsAttention
      ? 'Continue registration after manual fix'
      : 'Pause automation immediately without closing the browser';

  $('automation-camoufox-fill').hidden = !activeTask;
  $('automation-camoufox-submit').hidden = !activeTask;
  $('automation-camoufox-eval').hidden = !activeTask;
  $('automation-camoufox-stop').hidden = !(running || busy);

  const loginSessions = workspace.loginSessions ?? [];
  const activeLogin = loginSessions.length ? loginSessions[loginSessions.length - 1] : null;
  const loginBanner = $('automation-login-banner');
  const showLoginBanner = view === 'automation' && Boolean(activeLogin);
  loginBanner.hidden = !showLoginBanner;
  if (activeLogin) {
    loginBanner.dataset.configId = activeLogin.configId;
    loginBanner.classList.toggle('failed', activeLogin.status === 'error' || activeLogin.status === 'blocked');
    loginBanner.classList.toggle('paused', activeLogin.status === 'not_found' || activeLogin.status === 'paused_captcha' || activeLogin.status === 'filled_only');
    $('automation-login-message').textContent = activeLogin.message || `${activeLogin.siteName} (${activeLogin.routeName}) — Camoucat login open`;
  }
}

const AUTOMATION_COUNTER_STATUSES = [
  ['finished', 'Finished'],
  ['waiting_for_verification', 'Waiting for verification'],
  ['to_be_approved', 'To be approved'],
  ['on_hold', 'On hold'],
  ['rejected_account', 'Rejected account'],
  ['blocked', 'Blocked']
];
let automationStatusFilter = 'all';

function setAutomationStatusFilter(nextStatus) {
  automationStatusFilter = nextStatus || 'all';
  const select = $('automation-status-filter');
  if (select && select.value !== automationStatusFilter) {
    select.value = automationStatusFilter;
  }
  renderAutomation(true);
}

function renderAutomationStatusCounter(saved) {
  const host = $('automation-status-counter');
  const counts = Object.create(null);
  for (const cfg of saved) {
    const st = cfg.status || 'not_started';
    counts[st] = (counts[st] ?? 0) + 1;
  }

  if (host) {
    const group = element('span', 'automation-counter-group');
    AUTOMATION_COUNTER_STATUSES.forEach(([key, label], idx) => {
      if (idx > 0) group.append(element('span', 'automation-counter-sep', '/'));
      const count = counts[key] ?? 0;
      const active = automationStatusFilter === key;
      const num = element('button', 'automation-counter-num' + (active ? ' is-active' : ''), String(count));
      num.type = 'button';
      num.dataset.status = key;
      num.setAttribute('aria-pressed', String(active));
      num.title = active ? `${label}: ${count} (click to show all)` : `Filter by ${label} (${count})`;
      num.addEventListener('click', () => {
        setAutomationStatusFilter(automationStatusFilter === key ? 'all' : key);
      });
      group.append(num);
    });

    const notStartedCount = counts.not_started ?? 0;
    const nsActive = automationStatusFilter === 'not_started';
    const ns = element('button', 'automation-counter-ns' + (nsActive ? ' is-active' : ''));
    ns.type = 'button';
    ns.setAttribute('aria-pressed', String(nsActive));
    ns.title = nsActive ? `Not Started: ${notStartedCount} (click to show all)` : `Filter by Not Started (${notStartedCount})`;
    ns.append(document.createTextNode('Not Started: '), element('strong', '', String(notStartedCount)));
    ns.addEventListener('click', () => {
      setAutomationStatusFilter(automationStatusFilter === 'not_started' ? 'all' : 'not_started');
    });

    host.replaceChildren(group, element('span', 'automation-counter-divider'), ns);
  }

  const filterSelect = $('automation-status-filter');
  if (filterSelect) {
    const opts = [];
    const allOpt = element('option', '', `All statuses (${saved.length})`);
    allOpt.value = 'all';
    opts.push(allOpt);
    for (const [val, label] of AUTOMATION_STATUS_OPTIONS) {
      const opt = element('option', '', `${label} (${counts[val] ?? 0})`);
      opt.value = val;
      opts.push(opt);
    }
    filterSelect.replaceChildren(...opts);
    filterSelect.value = automationStatusFilter;
    filterSelect.classList.toggle('is-filtered', automationStatusFilter !== 'all');
  }
}

function renderAutomation(force = false) {
  const saved = workspace.automationConfigs ?? [];
  const parsedCount = saved.filter(c => (c.parsedHtml?.summary?.total ?? 0) > 0).length;
  const routesCount = saved.reduce((sum, c) => sum + (c.connectionPriority?.length ?? 0), 0);

  $('count-auto-configs').textContent = String(saved.length);
  $('count-auto-parsed').textContent = String(parsedCount);
  $('count-auto-routes').textContent = String(routesCount);
  renderAutomationStatusCounter(saved);
  renderCamoufoxControls();

  const draftPill = $('automation-draft-count');
  draftPill.hidden = !automationDrafts.length;
  draftPill.textContent = automationDrafts.length === 1 ? '1 unsaved draft' : `${automationDrafts.length} unsaved drafts`;

  const listNode = $('automation-list');
  // Avoid destroying DOM inputs when a background workspace refresh fires while user is typing
  if (!force && document.activeElement && listNode.contains(document.activeElement)) {
    return;
  }

  const query = $('automation-search').value.trim().toLowerCase();
  const matchesQuery = item => {
    const itemStatus = item.status || 'not_started';
    if (automationStatusFilter !== 'all' && itemStatus !== automationStatusFilter) return false;
    if (!query) return true;
    const priorityNames = (item.connectionPriority ?? []).map(p => resolvePriorityEntry(p).name).join(' ');
    const seqText = item.sequenceNumber ? `#${item.sequenceNumber} ${item.sequenceNumber}` : '';
    const statusLabel = AUTOMATION_STATUS_LABELS[item.status] ?? '';
    const fallbackText = (item.fallbackEmails ?? []).map(fb => [fb.email, fb.username].filter(Boolean).join(' ')).join(' ');
    const regAtText = formatRegisteredAtDisplay(item.registeredAt || item.lastResult?.at || '', false);
    return [item.name, item.primaryEmail, item.secondaryEmail, fallbackText, item.username, item.targetUrl, item.location, item.timezone, item.customReport, item.lastResult?.reason, item.lastResult?.route, item.lastResult?.routeName, regAtText, priorityNames, seqText, statusLabel]
      .some(value => value?.toLowerCase().includes(query));
  };

  const nodes = [];
  for (const draft of automationDrafts) {
    if (matchesQuery(draft)) nodes.push(buildExpandedAutomationCard(draft));
  }
  for (const config of saved) {
    const editingCopy = automationEdits.get(config.id);
    if (editingCopy) {
      editingCopy.sequenceNumber = config.sequenceNumber;
      if (matchesQuery(editingCopy)) nodes.push(buildExpandedAutomationCard(editingCopy));
    } else if (matchesQuery(config)) {
      nodes.push(buildCollapsedAutomationCard(config));
    }
  }

  listNode.replaceChildren(...nodes);
  const totalItems = automationDrafts.length + saved.length;
  $('automation-empty').hidden = Boolean(nodes.length);
  $('automation-empty-add').hidden = Boolean(totalItems);
  const activeFilterLabel = automationStatusFilter !== 'all' ? (AUTOMATION_STATUS_LABELS[automationStatusFilter] ?? automationStatusFilter) : '';
  $('automation-empty-title').textContent = totalItems ? 'No matching configs' : 'Create your first automation config';
  $('automation-empty-description').textContent = totalItems
    ? (activeFilterLabel
        ? `No configs with status ${activeFilterLabel}${query ? ` matching "${$('automation-search').value.trim()}"` : ''}. Choose "All statuses" to show everything.`
        : 'Try a different search term.')
    : 'Add registration credentials, paste target page HTML to parse all fields, and set connection priority.';
}

for (const id of ['add-automation-config', 'automation-toolbar-add', 'automation-empty-add']) {
  $(id).addEventListener('click', () => addAutomationDraft());
}

// --- Manual Browser Launch & Camoucat Auto-Login Popup (per automation config card) ---
let manualLaunchConfig = null;
let manualLaunchMode = 'open';

function deriveBaseOriginUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    return `${u.origin}/`;
  } catch {
    return String(rawUrl || '').trim();
  }
}

function getRegisteredCredMode(config) {
  return config?.lastResult?.credentialMode
    || (/secondary credentials/i.test(config?.lastResult?.reason || '') ? 'secondary' : (config?.lastResult ? 'primary' : ''));
}

function updateManualLaunchUI() {
  const isLogin = manualLaunchMode === 'login';
  $('manual-launch-mode-open').classList.toggle('is-active', !isLogin);
  $('manual-launch-mode-login').classList.toggle('is-active', isLogin);

  const browserSel = $('manual-launch-browser');
  for (const opt of browserSel.options) {
    if (opt.value === 'camoucat') {
      opt.textContent = isLogin
        ? 'Camoucat / Camoufox (Auto Login — required)'
        : 'Camoucat / Camoufox (Manual · no automation)';
      opt.disabled = false;
    } else {
      opt.disabled = isLogin;
    }
  }
  if (isLogin) {
    browserSel.value = 'camoucat';
  }
  browserSel.disabled = isLogin;

  $('manual-launch-account-wrap').hidden = !isLogin;
  const titleName = manualLaunchConfig ? deriveDisplayTitle(manualLaunchConfig) : 'site';
  $('manual-launch-title').textContent = isLogin ? `Login to ${titleName}` : `Open ${titleName}`;

  const note = $('manual-launch-note');
  if (isLogin) {
    note.textContent = 'Opens Camoucat on the exact registered server, finds the Login form, fills the registered email & password, and signs in automatically (browser stays open).';
  } else {
    const browser = browserSel.value;
    if (browser === 'tor') {
      note.textContent = 'Opens the base website in Tor Browser routed through Tor (uses selected Tor profile exit region if applicable). Zero automation.';
    } else if (browser === 'camoucat') {
      note.textContent = 'Opens only the base website in a clean Camoucat / Camoufox window with your chosen proxy/Direct connection and zero automation.';
    } else {
      note.textContent = 'Opens only the base website in an isolated manual browser profile using your chosen proxy/Direct connection and zero automation.';
    }
  }

  const submitBtn = $('manual-launch-submit');
  submitBtn.replaceChildren(
    icon(isLogin ? 'login' : 'player-play'),
    document.createTextNode(isLogin ? ' Login with Camoucat' : ' Open browser')
  );
}

function openManualLaunchDialog(config, initialMode = 'open') {
  manualLaunchConfig = config;
  manualLaunchMode = initialMode === 'login' ? 'login' : 'open';
  const baseUrl = deriveBaseOriginUrl(config.targetUrl);
  $('manual-launch-url').textContent = baseUrl;
  $('manual-launch-error').hidden = true;

  const browserSel = $('manual-launch-browser');
  browserSel.value = 'camoucat';

  const profileSel = $('manual-launch-profile');
  const profiles = workspace.profiles ?? [];
  const regRoute = resolveRegisteredRouteForUI(config);
  const regProfileId = regRoute?.profileId || '';

  const opts = [];
  const schemeTag = p => p.scheme === 'direct' ? 'Direct' : p.scheme === 'tor' ? 'Tor' : String(p.scheme || '').toUpperCase();
  for (const p of profiles) {
    const opt = document.createElement('option');
    opt.value = p.id;
    const star = regProfileId && p.id === regProfileId ? ' ★ Registered server' : '';
    opt.textContent = `${p.name} (${schemeTag(p)})${star}`;
    opts.push(opt);
  }
  const hasDirect = profiles.some(p => p.scheme === 'direct');
  if (!hasDirect) {
    const directOpt = document.createElement('option');
    directOpt.value = '__direct__';
    directOpt.textContent = regProfileId === '__direct__' ? 'Direct (no proxy) ★ Registered server' : 'Direct (no proxy)';
    opts.push(directOpt);
  }
  profileSel.replaceChildren(...opts);

  const routeHint = $('manual-launch-route-hint');
  if (regRoute?.name) {
    routeHint.textContent = `Registered via ${regRoute.name}`;
  } else {
    routeHint.textContent = '';
  }

  // Prefer exact registered server first, then config #1 connection priority
  const firstPriorityId = config.connectionPriority?.[0]?.profileId;
  if (regProfileId && opts.some(o => o.value === regProfileId)) {
    profileSel.value = regProfileId;
  } else if (firstPriorityId && profiles.some(p => p.id === firstPriorityId)) {
    profileSel.value = firstPriorityId;
  } else if (opts.length) {
    profileSel.value = opts[0].value;
  }

  // Populate Login account selector (defaulting to the exact registered email/account)
  const accountSel = $('manual-launch-account');
  const usedCredMode = getRegisteredCredMode(config);
  const accountOpts = [];
  const primaryOpt = document.createElement('option');
  primaryOpt.value = 'primary';
  primaryOpt.textContent = `Primary · ${config.primaryEmail || config.username}${usedCredMode === 'primary' ? ' ★ Registered' : ''}${config.hasPassword ? '' : ' (no password)'}`;
  accountOpts.push(primaryOpt);

  const fbList = Array.isArray(config.fallbackEmails) ? config.fallbackEmails : [];
  if (fbList.length > 0) {
    fbList.forEach((fb, idx) => {
      if (!fb?.email && !fb?.username && !fb?.hasPassword) return;
      const modeVal = idx === 0 ? 'secondary' : `fallback:${idx}`;
      const label = idx === 0 ? 'Secondary' : `Email #${idx + 2}`;
      const opt = document.createElement('option');
      opt.value = modeVal;
      opt.textContent = `${label} · ${fb.email || fb.username}${usedCredMode === modeVal ? ' ★ Registered' : ''}${fb.hasPassword || config.hasPassword ? '' : ' (no password)'}`;
      accountOpts.push(opt);
    });
  } else if (config.secondaryEmail || config.secondaryUsername || config.hasSecondaryPassword) {
    const secOpt = document.createElement('option');
    secOpt.value = 'secondary';
    secOpt.textContent = `Secondary · ${config.secondaryEmail || config.secondaryUsername}${usedCredMode === 'secondary' ? ' ★ Registered' : ''}`;
    accountOpts.push(secOpt);
  }
  accountSel.replaceChildren(...accountOpts);
  if (usedCredMode && accountOpts.some(o => o.value === usedCredMode)) {
    accountSel.value = usedCredMode;
  } else {
    accountSel.value = 'primary';
  }

  updateManualLaunchUI();
  $('manual-launch-dialog').showModal();
}

$('manual-launch-mode-open').addEventListener('click', () => {
  manualLaunchMode = 'open';
  $('manual-launch-error').hidden = true;
  updateManualLaunchUI();
});
$('manual-launch-mode-login').addEventListener('click', () => {
  manualLaunchMode = 'login';
  $('manual-launch-error').hidden = true;
  updateManualLaunchUI();
});
$('manual-launch-browser').addEventListener('change', updateManualLaunchUI);
for (const id of ['manual-launch-dismiss', 'manual-launch-cancel']) {
  $(id).addEventListener('click', () => $('manual-launch-dialog').close());
}
$('manual-launch-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!manualLaunchConfig) return;
  const submitBtn = $('manual-launch-submit');
  const errEl = $('manual-launch-error');
  const isLogin = manualLaunchMode === 'login';
  submitBtn.disabled = true;
  submitBtn.replaceChildren(
    icon(isLogin ? 'login' : 'player-play'),
    document.createTextNode(isLogin ? ' Launching login…' : ' Opening…')
  );
  errEl.hidden = true;
  try {
    if (isLogin) {
      const res = await api.automationLogin({
        configId: manualLaunchConfig.id,
        profileId: $('manual-launch-profile').value,
        credentialMode: $('manual-launch-account').value || 'auto'
      });
      $('manual-launch-dialog').close();
      notify(`Camoucat login started via ${res.routeName} (${res.credentialLabel}: ${res.email})`);
    } else {
      const res = await api.automationOpenManual({
        configId: manualLaunchConfig.id,
        browser: $('manual-launch-browser').value,
        profileId: $('manual-launch-profile').value
      });
      $('manual-launch-dialog').close();
      notify(`Opened ${res.baseUrl} in ${res.browser} via ${res.routeName}`);
    }
  } catch (error) {
    errEl.textContent = error.message;
    errEl.hidden = false;
  } finally {
    submitBtn.disabled = false;
    updateManualLaunchUI();
  }
});
api.onAutomationLoginStatus?.(payload => {
  if (!payload?.message) return;
  if (payload.phase === 'done') {
    notify(payload.message, !payload.ok);
  }
});
$('automation-login-refill').addEventListener('click', async () => {
  const btn = $('automation-login-refill');
  const configId = $('automation-login-banner').dataset.configId || '';
  btn.disabled = true;
  try {
    await api.automationLoginRefill({ configId, autoSubmit: true });
  } catch (error) {
    notify(error.message, true);
  } finally {
    btn.disabled = false;
  }
});
$('automation-login-fill-only').addEventListener('click', async () => {
  const btn = $('automation-login-fill-only');
  const configId = $('automation-login-banner').dataset.configId || '';
  btn.disabled = true;
  try {
    await api.automationLoginRefill({ configId, autoSubmit: false });
  } catch (error) {
    notify(error.message, true);
  } finally {
    btn.disabled = false;
  }
});
$('automation-login-close').addEventListener('click', async () => {
  const btn = $('automation-login-close');
  const configId = $('automation-login-banner').dataset.configId || '';
  btn.disabled = true;
  try {
    await api.automationLoginClose({ configId });
  } catch (error) {
    notify(error.message, true);
  } finally {
    btn.disabled = false;
  }
});

// --- Bulk Account Import Dialog ---
let accountImportTimer = null;
let accountImportPreviewId = 0;

function renderAccountImportRows(rows, isReport = false) {
  const tbody = $('account-import-rows');
  const frag = document.createDocumentFragment();
  for (const row of rows) {
    const tr = document.createElement('tr');
    const secText = row.secondaryEmail || row.secondaryUsername
      ? [row.secondaryEmail, row.secondaryUsername].filter(Boolean).join(' · ')
      : '—';
    const cells = [
      String(row.lineNumber ?? ''),
      row.name ? `${row.name} (${row.targetUrl || '—'})` : (row.targetUrl || '—'),
      row.primaryEmail || '—',
      row.username || '—',
      isReport && row.location ? `${row.location} (${row.timezone})` : secText
    ];
    for (const val of cells) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.append(td);
    }
    const statusTd = document.createElement('td');
    if (isReport) {
      if (!row.imported) {
        statusTd.className = row.skipped ? 'meta' : 'text-danger';
        statusTd.textContent = row.error || 'Preskočené';
      } else if (row.sourceOk) {
        statusTd.className = 'text-success';
        statusTd.textContent = `OK (${Math.round((row.htmlBytes || 0) / 1024)} KB · ${row.parsedFields ?? 0} fields)`;
      } else {
        statusTd.className = 'text-danger';
        statusTd.textContent = row.error || 'Nepodarilo sa načítať view-source';
      }
    } else {
      statusTd.className = row.valid ? 'text-success' : 'text-danger';
      statusTd.textContent = row.valid ? 'Ready' : (row.error || 'Invalid');
    }
    tr.append(statusTd);
    frag.append(tr);
  }
  tbody.replaceChildren(frag);
  $('account-import-preview').hidden = !rows.length;
}

async function refreshAccountImportPreview() {
  const token = ++accountImportPreviewId;
  const text = $('account-import-text').value;
  $('account-import-error').hidden = true;
  if (!text.trim()) {
    $('account-import-rows').replaceChildren();
    $('account-import-preview').hidden = true;
    $('account-import-status').textContent = 'Paste accounts to preview them.';
    $('account-import-save').disabled = true;
    return;
  }
  try {
    const preview = await api.automationPreviewImport(text);
    if (token !== accountImportPreviewId) return;
    renderAccountImportRows(preview.entries ?? [], false);
    const { total, valid, invalid } = preview.summary ?? { total: 0, valid: 0, invalid: 0 };
    $('account-import-status').textContent = valid
      ? `Ready to import ${valid} account${valid === 1 ? '' : 's'}${invalid ? ` (${invalid} invalid skipped)` : ''}.`
      : `No valid accounts found (${total} line${total === 1 ? '' : 's'} checked).`;
    $('account-import-save').disabled = valid === 0;
  } catch (error) {
    if (token !== accountImportPreviewId) return;
    $('account-import-error').textContent = error.message;
    $('account-import-error').hidden = false;
    $('account-import-save').disabled = true;
  }
}

function openAccountImportDialog() {
  $('account-import-form').reset();
  $('account-import-duplicates').checked = true;
  $('account-import-rows').replaceChildren();
  $('account-import-preview').hidden = true;
  $('account-import-error').hidden = true;
  $('account-import-status').textContent = 'Paste accounts to preview them.';
  $('account-import-save').disabled = true;
  $('account-import-save').replaceChildren(icon('plus'), document.createTextNode(' Import accounts'));
  $('account-import').showModal();
  $('account-import-text').focus();
}

$('automation-toolbar-import').addEventListener('click', () => openAccountImportDialog());
for (const id of ['account-import-dismiss', 'account-import-cancel']) {
  $(id).addEventListener('click', () => $('account-import').close());
}
$('account-import-text').addEventListener('input', () => {
  clearTimeout(accountImportTimer);
  accountImportTimer = setTimeout(() => { void refreshAccountImportPreview(); }, 120);
});
$('account-import-form').addEventListener('submit', async event => {
  event.preventDefault();
  const saveBtn = $('account-import-save');
  if (saveBtn.disabled) return;
  const text = $('account-import-text').value;
  const skipDuplicates = $('account-import-duplicates').checked;
  saveBtn.disabled = true;
  saveBtn.replaceChildren(icon('sparkles'), document.createTextNode(' Importing…'));
  $('account-import-error').hidden = true;
  $('account-import-status').textContent = 'Importing accounts and assigning US bios…';
  try {
    const report = await api.automationImportAccounts({ text, fetchSource: false, skipDuplicates });
    await refresh();
    renderAutomation(true);
    const parts = [`Imported ${report.importedCount} account${report.importedCount === 1 ? '' : 's'}`];
    if (report.skippedDuplicates) parts.push(`${report.skippedDuplicates} duplicate${report.skippedDuplicates === 1 ? '' : 's'} skipped`);
    if (report.invalidCount) parts.push(`${report.invalidCount} invalid skipped`);
    const summaryText = parts.join(' · ');
    $('account-import').close();
    notify(summaryText);
  } catch (error) {
    $('account-import-error').textContent = error.message;
    $('account-import-error').hidden = false;
    notify(error.message, true);
  } finally {
    saveBtn.disabled = false;
    saveBtn.replaceChildren(icon('plus'), document.createTextNode(' Import accounts'));
  }
});

// --- Bulk Replace Emails Dialog ---
let replaceEmailsStatuses = new Set(['not_started']);
let replaceEmailsFallbacks = [];

function getMatchedConfigsForReplace() {
  const saved = workspace.automationConfigs ?? [];
  return saved.filter(c => replaceEmailsStatuses.has(c.status || 'not_started'));
}

function updateReplaceEmailsUI() {
  const saved = workspace.automationConfigs ?? [];
  const countsByStatus = Object.create(null);
  for (const [key] of AUTOMATION_STATUS_OPTIONS) countsByStatus[key] = 0;
  for (const cfg of saved) {
    const st = cfg.status || 'not_started';
    countsByStatus[st] = (countsByStatus[st] ?? 0) + 1;
  }

  const statusHost = $('replace-emails-statuses');
  const chips = AUTOMATION_STATUS_OPTIONS.map(([val, lbl]) => {
    const checked = replaceEmailsStatuses.has(val);
    const chip = element('label', 'replace-status-chip' + (checked ? ' is-checked' : ''));
    chip.dataset.status = val;
    const box = element('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.addEventListener('change', () => {
      if (box.checked) replaceEmailsStatuses.add(val);
      else replaceEmailsStatuses.delete(val);
      updateReplaceEmailsUI();
    });
    chip.append(box, document.createTextNode(lbl), element('span', 'replace-status-count', String(countsByStatus[val] ?? 0)));
    return chip;
  });
  statusHost.replaceChildren(...chips);

  const matched = getMatchedConfigsForReplace();
  const selectedLabels = AUTOMATION_STATUS_OPTIONS
    .filter(([val]) => replaceEmailsStatuses.has(val))
    .map(([, lbl]) => lbl);
  $('replace-emails-match-summary').textContent = !selectedLabels.length
    ? 'Select at least one status above.'
    : matched.length
      ? `Will update ${matched.length} of ${saved.length} config${saved.length === 1 ? '' : 's'} (${selectedLabels.join(', ')}).`
      : `0 configs match the selected status${selectedLabels.length === 1 ? '' : 'es'} (${selectedLabels.join(', ')}).`;

  const primaryEnabled = $('replace-emails-primary-enabled').checked;
  $('replace-emails-primary-fields').hidden = !primaryEnabled;
  const fallbacksEnabled = $('replace-emails-fallbacks-enabled').checked;
  $('replace-emails-fallback-wrap').hidden = !fallbacksEnabled;
  $('replace-emails-add-fallback').disabled = !fallbacksEnabled || replaceEmailsFallbacks.length >= AUTOMATION_MAX_FALLBACK_EMAILS;

  const hasAnyFilledFallback = replaceEmailsFallbacks.some(fb => Boolean((fb.email || '').trim()));
  $('replace-emails-clear-wrap').hidden = !fallbacksEnabled || hasAnyFilledFallback;
  if (hasAnyFilledFallback) $('replace-emails-clear-fallbacks').checked = false;

  const hasPrimaryInput = primaryEnabled && Boolean(
    $('replace-emails-primary-email').value.trim() || $('replace-emails-primary-password').value
  );
  const hasFallbackInput = fallbacksEnabled && (hasAnyFilledFallback || $('replace-emails-clear-fallbacks').checked);
  const canSubmit = matched.length > 0 && (hasPrimaryInput || hasFallbackInput);

  const saveBtn = $('replace-emails-save');
  saveBtn.disabled = !canSubmit;
  saveBtn.replaceChildren(
    icon('check'),
    document.createTextNode(matched.length ? ` Replace emails (${matched.length})` : ' Replace emails')
  );
}

function renderReplaceEmailsFallbacks() {
  renderFallbackEmailsList($('replace-emails-fallback-list'), replaceEmailsFallbacks, {
    showUsername: false,
    allowClearSavedPassword: false,
    emptyMessage: 'No fallback emails configured. Click "+ Add email" to add Email #2, #3, #4, …',
    onChange: () => updateReplaceEmailsUI()
  });
  updateReplaceEmailsUI();
}

function openReplaceEmailsDialog() {
  $('replace-emails-form').reset();
  replaceEmailsStatuses = new Set(['not_started']);
  replaceEmailsFallbacks = [createEmptyFallbackEmail('direct')];
  $('replace-emails-primary-enabled').checked = true;
  $('replace-emails-fallbacks-enabled').checked = true;
  $('replace-emails-clear-fallbacks').checked = false;
  $('replace-emails-primary-password').type = 'password';
  $('replace-emails-primary-pass-toggle').firstElementChild.className = 'ti ti-eye';
  $('replace-emails-error').hidden = true;
  renderReplaceEmailsFallbacks();
  $('replace-emails-dialog').showModal();
  $('replace-emails-primary-email').focus();
}

$('automation-toolbar-replace-emails').addEventListener('click', () => openReplaceEmailsDialog());
for (const id of ['replace-emails-dismiss', 'replace-emails-cancel']) {
  $(id).addEventListener('click', () => $('replace-emails-dialog').close());
}
$('replace-emails-only-not-started').addEventListener('click', () => {
  replaceEmailsStatuses = new Set(['not_started']);
  updateReplaceEmailsUI();
});
$('replace-emails-select-all').addEventListener('click', () => {
  replaceEmailsStatuses = new Set(AUTOMATION_STATUS_OPTIONS.map(([val]) => val));
  updateReplaceEmailsUI();
});
$('replace-emails-select-none').addEventListener('click', () => {
  replaceEmailsStatuses = new Set();
  updateReplaceEmailsUI();
});
$('replace-emails-primary-enabled').addEventListener('change', () => updateReplaceEmailsUI());
$('replace-emails-fallbacks-enabled').addEventListener('change', () => updateReplaceEmailsUI());
$('replace-emails-clear-fallbacks').addEventListener('change', () => updateReplaceEmailsUI());
$('replace-emails-primary-email').addEventListener('input', () => updateReplaceEmailsUI());
$('replace-emails-primary-password').addEventListener('input', () => updateReplaceEmailsUI());
$('replace-emails-primary-pass-toggle').addEventListener('click', () => {
  const input = $('replace-emails-primary-password');
  const btn = $('replace-emails-primary-pass-toggle');
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  btn.firstElementChild.className = reveal ? 'ti ti-eye-off' : 'ti ti-eye';
  btn.title = reveal ? 'Hide password' : 'Show password';
  btn.setAttribute('aria-label', btn.title);
});
$('replace-emails-add-fallback').addEventListener('click', () => {
  if (replaceEmailsFallbacks.length >= AUTOMATION_MAX_FALLBACK_EMAILS) return;
  replaceEmailsFallbacks.push(createEmptyFallbackEmail('direct'));
  renderReplaceEmailsFallbacks();
});
$('replace-emails-form').addEventListener('submit', async event => {
  event.preventDefault();
  const saveBtn = $('replace-emails-save');
  if (saveBtn.disabled) return;
  const errEl = $('replace-emails-error');
  errEl.hidden = true;
  saveBtn.disabled = true;
  saveBtn.replaceChildren(icon('sparkles'), document.createTextNode(' Replacing…'));
  try {
    const report = await api.automationReplaceEmails({
      statuses: [...replaceEmailsStatuses],
      replacePrimary: $('replace-emails-primary-enabled').checked,
      primaryEmail: $('replace-emails-primary-email').value,
      primaryPassword: $('replace-emails-primary-password').value,
      replaceFallbacks: $('replace-emails-fallbacks-enabled').checked,
      clearFallbacks: $('replace-emails-clear-fallbacks').checked,
      fallbackEmails: replaceEmailsFallbacks.map(fb => ({
        email: fb.email,
        password: fb.password,
        routeMode: fb.routeMode || 'direct',
        connectionPriority: fb.routeMode === 'custom' ? (fb.connectionPriority ?? []) : []
      }))
    });
    // Drop open edit clones for updated configs so reloaded emails display immediately
    for (const cfg of workspace.automationConfigs ?? []) {
      if (replaceEmailsStatuses.has(cfg.status || 'not_started')) {
        automationEdits.delete(cfg.id);
      }
    }
    await refresh();
    renderAutomation(true);
    $('replace-emails-dialog').close();
    notify(`Replaced emails on ${report.updatedCount} config${report.updatedCount === 1 ? '' : 's'}`);
  } catch (error) {
    errEl.textContent = error.message;
    errEl.hidden = false;
    notify(error.message, true);
  } finally {
    updateReplaceEmailsUI();
  }
});
$('automation-status-filter').addEventListener('change', () => {
  setAutomationStatusFilter($('automation-status-filter').value);
});
$('automation-search').addEventListener('input', () => renderAutomation(true));
$('automation-start').addEventListener('click', async () => {
  const startBtn = $('automation-start');
  if (startBtn.disabled) return;
  startBtn.disabled = true;
  try {
    const state = await api.automationStartCamoufox();
    workspace.camoufox = state;
    renderAutomation(true);
    notify(state.alreadyRunning ? 'Camoufox is already running this task' : `Camoufox opened #${state.activeSequenceNumber ?? 1}`);
  } catch (error) {
    notify(error.message, true);
    await refresh();
  }
});
$('automation-camoufox-pause').addEventListener('click', async () => {
  const pauseBtn = $('automation-camoufox-pause');
  const shouldResume = Boolean(workspace.camoufox?.paused || workspace.camoufox?.needsAttention);
  pauseBtn.disabled = true;
  try {
    workspace.camoufox = shouldResume ? await api.automationResume() : await api.automationPause();
    renderAutomation(true);
  } catch (error) {
    notify(error.message, true);
  } finally {
    pauseBtn.disabled = false;
  }
});
$('automation-camoufox-fill').addEventListener('click', async () => {
  const fillBtn = $('automation-camoufox-fill');
  fillBtn.disabled = true;
  try {
    workspace.camoufox = await api.automationFillNow();
    renderAutomation(true);
  } catch (error) {
    notify(error.message, true);
  } finally {
    fillBtn.disabled = false;
  }
});
$('automation-camoufox-submit').addEventListener('click', async () => {
  const btn = $('automation-camoufox-submit');
  btn.disabled = true;
  try {
    workspace.camoufox = await api.automationCheckSubmit();
    renderAutomation(true);
  } catch (error) {
    notify(error.message, true);
  } finally {
    btn.disabled = false;
  }
});
$('automation-camoufox-eval').addEventListener('click', async () => {
  const btn = $('automation-camoufox-eval');
  btn.disabled = true;
  try {
    workspace.camoufox = await api.automationEvaluatePage();
    renderAutomation(true);
  } catch (error) {
    notify(error.message, true);
  } finally {
    btn.disabled = false;
  }
});
$('automation-camoufox-stop').addEventListener('click', async () => {
  const stopBtn = $('automation-camoufox-stop');
  stopBtn.disabled = true;
  try {
    workspace.camoufox = await api.automationStopCamoufox();
    renderAutomation(true);
    notify('Camoufox stopped');
  } catch (error) {
    notify(error.message, true);
  } finally {
    stopBtn.disabled = false;
  }
});

function renderSettings(force = false) {
  const ai = workspace.aiSettings ?? {enabled: true, provider: 'builtin', model: 'gemini-2.5-flash', hasApiKey: false};
  const backupSummary = $('settings-backup-summary');
  if (backupSummary) {
    const pCount = (workspace.profiles ?? []).length;
    const cCount = (workspace.automationConfigs ?? []).length;
    backupSummary.textContent = `${pCount} profile${pCount === 1 ? '' : 's'} · ${cCount} config${cCount === 1 ? '' : 's'}`;
  }
  const badge = $('settings-gemini-badge');
  const activeGemini = ai.provider === 'gemini' && ai.hasApiKey && ai.enabled !== false;
  badge.className = 'automation-status-pill ' + (activeGemini ? 'saved' : 'draft');
  badge.textContent = activeGemini
    ? `Gemini active · ${ai.model || 'gemini-2.5-flash'}`
    : ai.hasApiKey
      ? 'Saved · disabled'
      : 'API key not set (using built-in fallback)';

  const form = $('settings-ai-form');
  if (!force && document.activeElement && form.contains(document.activeElement)) return;

  $('settings-ai-enabled').checked = ai.enabled !== false;
  $('settings-gemini-model').value = ai.provider === 'gemini' && ai.model ? ai.model : 'gemini-2.5-flash';
  const keyInput = $('settings-gemini-key');
  keyInput.type = 'password';
  keyInput.value = '';
  keyInput.placeholder = ai.hasApiKey ? 'Saved Gemini API key (leave blank to keep)' : 'Enter Gemini API key (AIza…)';
  $('settings-gemini-toggle').firstElementChild.className = 'ti ti-eye';
  $('settings-gemini-clear').checked = false;
  $('settings-gemini-clear-wrap').hidden = !ai.hasApiKey;
}

function readSettingsAiForm() {
  const clearApiKey = $('settings-gemini-clear').checked;
  const typedKey = $('settings-gemini-key').value.trim();
  const hasKey = Boolean(typedKey) || (Boolean(workspace.aiSettings?.hasApiKey) && !clearApiKey);
  return {
    enabled: $('settings-ai-enabled').checked,
    provider: hasKey ? 'gemini' : 'builtin',
    model: $('settings-gemini-model').value.trim() || 'gemini-2.5-flash',
    apiKey: typedKey,
    clearApiKey
  };
}

$('settings-gemini-toggle').addEventListener('click', () => {
  const input = $('settings-gemini-key');
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  $('settings-gemini-toggle').firstElementChild.className = reveal ? 'ti ti-eye-off' : 'ti ti-eye';
  $('settings-gemini-toggle').title = reveal ? 'Hide API key' : 'Show API key';
  $('settings-gemini-toggle').setAttribute('aria-label', $('settings-gemini-toggle').title);
});

$('settings-ai-test').addEventListener('click', async () => {
  const btn = $('settings-ai-test');
  const feedback = $('settings-ai-feedback');
  btn.disabled = true;
  feedback.hidden = true;
  try {
    const payload = {
      ...readSettingsAiForm(),
      provider: 'gemini',
      useOverrides: true
    };
    const res = await api.settingsAiTest(payload);
    feedback.className = 'ssh-config-feedback ok';
    feedback.textContent = `Gemini connected (${res.model}) in ${res.duration} ms · Sample: ${JSON.stringify(res.sample)}`;
    feedback.hidden = false;
  } catch (error) {
    feedback.className = 'ssh-config-feedback err';
    feedback.textContent = error.message;
    feedback.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$('settings-ai-form').addEventListener('submit', async event => {
  event.preventDefault();
  const btn = $('settings-ai-save');
  const feedback = $('settings-ai-feedback');
  btn.disabled = true;
  feedback.hidden = true;
  try {
    workspace.aiSettings = await api.settingsAiSave(readSettingsAiForm());
    renderSettings(true);
    feedback.className = 'ssh-config-feedback ok';
    feedback.textContent = workspace.aiSettings.hasApiKey
      ? `Gemini settings saved (${workspace.aiSettings.model}).`
      : 'Settings saved (built-in fallback active until a Gemini API key is entered).';
    feedback.hidden = false;
    notify('Settings saved');
  } catch (error) {
    feedback.className = 'ssh-config-feedback err';
    feedback.textContent = error.message;
    feedback.hidden = false;
  } finally {
    btn.disabled = false;
  }
});

$('settings-backup-pass-toggle').addEventListener('click', () => {
  const input = $('settings-backup-passphrase');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  $('settings-backup-pass-toggle').replaceChildren(icon(show ? 'eye-off' : 'eye'));
  $('settings-backup-pass-toggle').title = show ? 'Hide passphrase' : 'Show passphrase';
});

function updateBackupScopeLabels() {
  const scope = $('settings-backup-scope')?.value || 'configs';
  const configsOnly = scope === 'configs';
  $('settings-backup-import')?.replaceChildren(icon('upload'), document.createTextNode(configsOnly ? ' Import configs' : ' Import workspace'));
  $('settings-backup-export')?.replaceChildren(icon('download'), document.createTextNode(configsOnly ? ' Export configs' : ' Export workspace'));
}
$('settings-backup-scope').addEventListener('change', updateBackupScopeLabels);
updateBackupScopeLabels();

$('settings-backup-export').addEventListener('click', async () => {
  const btn = $('settings-backup-export');
  const feedback = $('settings-backup-feedback');
  btn.disabled = true;
  feedback.hidden = true;
  try {
    const passphrase = $('settings-backup-passphrase').value;
    const scope = $('settings-backup-scope').value;
    const res = await api.workspaceExportBackup({ passphrase, scope });
    if (res?.canceled) return;
    const c = res.counts ?? {};
    const encLabel = res.encrypted ? 'encrypted (AES-256-GCM)' : 'portable JSON';
    const msg = res.scope === 'configs'
      ? `Exported ${c.automationConfigs ?? 0} automation configs only (${encLabel}) → ${res.filePath}`
      : `Exported ${c.profiles ?? 0} profiles, ${c.automationConfigs ?? 0} automation configs, ${c.sshConfigs ?? 0} SSH configs & ${c.sshPresets ?? 0} presets (${encLabel}) → ${res.filePath}`;
    feedback.className = 'ssh-config-feedback ok';
    feedback.textContent = msg;
    feedback.hidden = false;
    notify(res.scope === 'configs' ? 'Automation configs exported' : 'Workspace backup exported');
  } catch (error) {
    feedback.className = 'ssh-config-feedback err';
    feedback.textContent = error.message;
    feedback.hidden = false;
    notify(error.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('settings-backup-import').addEventListener('click', async () => {
  const btn = $('settings-backup-import');
  const feedback = $('settings-backup-feedback');
  btn.disabled = true;
  feedback.hidden = true;
  try {
    const passphrase = $('settings-backup-passphrase').value;
    const mode = $('settings-backup-mode').value;
    const scope = $('settings-backup-scope').value;
    const res = await api.workspaceImportBackup({ passphrase, mode, scope });
    if (res?.canceled) return;
    automationDrafts = [];
    automationEdits.clear();
    await refresh();
    renderSettings(true);
    const msg = res.scope === 'configs'
      ? `Imported (${res.mode}) ${res.automationConfigs ?? 0} automation configs only (local profiles kept untouched).`
      : `Imported (${res.mode}) ${res.profiles ?? 0} profiles, ${res.automationConfigs ?? 0} automation configs, ${res.sshConfigs ?? 0} SSH configs & ${res.sshPresets ?? 0} presets${res.aiRestored ? ' + AI settings' : ''}.`;
    feedback.className = 'ssh-config-feedback ok';
    feedback.textContent = msg;
    feedback.hidden = false;
    notify(res.scope === 'configs' ? 'Automation configs imported (profiles kept)' : 'Workspace backup imported');
  } catch (error) {
    feedback.className = 'ssh-config-feedback err';
    feedback.textContent = error.message;
    feedback.hidden = false;
    notify(error.message, true);
  } finally {
    btn.disabled = false;
  }
});

document.addEventListener('click', () => {
  document.querySelectorAll('.automation-copy-pass-menu.is-open').forEach(m => m.classList.remove('is-open'));
});

refresh();
