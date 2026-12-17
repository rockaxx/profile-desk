const $ = id => document.getElementById(id);
const api = window.desk;
let workspace = {chrome: false, profiles: []};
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
  const setup = $('tor-setup');
  setup.hidden = !workspace.torSetup || workspace.tor;
  setup.textContent = workspace.torSetup?.message ?? '';
  setup.classList.toggle('failed', !workspace.torSetup?.running);
  const list = connections ? profiles.filter(profile => profile.scheme !== 'direct') : profiles;
  const query = $('search').value.trim().toLowerCase();
  const shown = list.filter(profile => [profile.name, profile.notes, profile.host, profile.scheme, profile.result?.ip].some(value => value?.toLowerCase().includes(query)));

  const setupMessages = Object.values(workspace.browserSetup ?? {}).filter(Boolean);
  $('browser-setup').hidden = !setupMessages.length;
  $('browser-setup').textContent = setupMessages.join(' · ');
  const detected = regularBrowsers.filter(key => workspace[key]).map(key => browserNames[key]);
  $('chrome-state').classList.toggle('missing', !detected.length);
  $('chrome-label').textContent = detected.length ? detected.join(' & ') + ' detected' : 'Open to install a browser';
  $('count-profiles').textContent = profiles.length;
  $('count-running').textContent = profiles.filter(profile => profile.running).length;
  $('count-proxies').textContent = proxied.length;
  $('crumb-view').textContent = connections ? 'Connections' : 'Profiles';
  $('heading').textContent = connections ? 'Connections' : 'Browser profiles';
  $('description').textContent = connections ? 'Check routing and exit IP for proxy and Tor profiles.' : 'Manage browser profiles and Tor connections.';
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
    for (const item of document.querySelectorAll('[data-view]')) {
      item.classList.toggle('selected', item === button);
      if (item === button) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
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

refresh();
