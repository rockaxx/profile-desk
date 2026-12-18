const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  MAX_PRIORITY_CONNECTIONS,
  AUTOMATION_STATUSES,
  loadUsPersonas,
  pickRandomUsPersona,
  extractBaseOriginUrl,
  parseBulkAccountsText,
  parseRegistrationHtml,
  defaultConnectionPriority,
  validateAutomationConfig,
  findNextRunnableConfig,
  AutomationStore
} = require('../src/automation.cjs');
const { CamoufoxManager, buildCamoufoxProxy, prepareMacCamoucat, resolveConfigRoute } = require('../src/camoufox.cjs');

const fakeCrypto = {
  encrypt: async text => Buffer.from('enc:' + text, 'utf8'),
  decrypt: async buf => {
    const str = buf.toString('utf8');
    if (!str.startsWith('enc:')) throw Error('Corrupt ciphertext');
    return str.slice(4);
  }
};

test('parseRegistrationHtml extracts form inputs, selects, labels, selectors, semantic roles, and captcha hints', () => {
  const html = `
    <!doctype html>
    <html>
      <head>
        <style>.x { content: "<input name='fake_style'>"; }</style>
        <script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>
        <script>const fake = '<input name="fake_script">';</script>
      </head>
      <body>
        <!-- <input name="fake_comment"> -->
        <form action="/signup" method="post">
          <input type="hidden" name="_csrf_token" value="abc123">
          <label for="reg-email">Email Address</label>
          <input id="reg-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required>
          <label>Username <input name="user_name" type="text" required></label>
          <input id="pw" name="password" type="password" autocomplete="new-password" required>
          <input id="pw2" name="confirm_password" type="password" placeholder="Repeat password" required>
          <label>Birth month
            <select name="bday_m">
              <option value="">Month</option>
              <option value="1">January</option>
              <option value="2">February</option>
              <option value="3">March</option>
              <option value="4">April</option>
              <option value="5">May</option>
              <option value="6">June</option>
              <option value="7">July</option>
              <option value="8">August</option>
              <option value="9">September</option>
              <option value="10">October</option>
              <option value="11">November</option>
              <option value="12">December</option>
            </select>
          </label>
          <select name="bday_d" autocomplete="bday-day">
            <option value="1">1</option>
            <option value="15">15</option>
          </select>
          <input name="birth_year" type="number" autocomplete="bday-year">
          <select name="country" autocomplete="country">
            <option value="SK">Slovakia</option>
            <option value="US">United States</option>
          </select>
          <label><input type="checkbox" name="accept_terms" required> I agree to Terms of Service</label>
          <div class="cf-turnstile"></div>
          <button type="submit">Create Account</button>
        </form>
      </body>
    </html>
  `;

  const parsed = parseRegistrationHtml(html);
  assert.equal(parsed.formsCount, 1);
  assert.deepEqual(parsed.captchaHints, ['Cloudflare Turnstile']);

  // Should ignore fake inputs in style, script, and comment
  assert.equal(parsed.fields.some(f => f.name.startsWith('fake_')), false);

  const byRole = new Map(parsed.fields.map(f => [f.role, f]));
  assert.equal(byRole.get('csrf_token')?.name, '_csrf_token');
  assert.equal(byRole.get('email')?.selector, '#reg-email');
  assert.equal(byRole.get('email')?.label, 'Email Address');
  assert.equal(byRole.get('email')?.required, true);
  assert.equal(byRole.get('username')?.label, 'Username');
  assert.equal(byRole.get('password')?.selector, '#pw');
  assert.equal(byRole.get('confirm_password')?.selector, '#pw2');
  assert.equal(byRole.get('dob_month')?.label, 'Birth month');
  assert.equal(byRole.get('dob_month')?.optionCount, 13);
  assert.equal(byRole.get('dob_day')?.name, 'bday_d');
  assert.equal(byRole.get('dob_year')?.name, 'birth_year');
  assert.equal(byRole.get('location')?.name, 'country');
  assert.equal(byRole.get('tos_consent')?.type, 'checkbox');
  assert.equal(byRole.get('submit')?.label, 'Create Account');
  assert.equal(parsed.summary.total, 11);
  assert.equal(parsed.summary.hidden, 1);
  assert.equal(parsed.summary.visible, 10);
});

test('parseRegistrationHtml avoids misclassifying birthday privacy selects and email-preference checkboxes', () => {
  const html = `
    <form action="register.php?do=addmember" method="post">
      <label for="showbirthday">Privacy:</label>
      <select name="showbirthday" id="showbirthday">
        <option value="2">Display Age and Full Date of Birth</option>
        <option value="0">Hide Age and Date of Birth</option>
      </select>
      <label><input type="checkbox" name="options[showemail]" id="cb_showemail" value="1"> Receive Email from Other Members</label>
      <input type="text" name="passwordconfirm" id="passwordconfirm" placeholder="Confirm password">
    </form>
  `;
  const parsed = parseRegistrationHtml(html);
  const byName = new Map(parsed.fields.map(f => [f.name, f]));
  assert.notEqual(byName.get('showbirthday')?.role, 'dob_full');
  assert.equal(byName.get('options[showemail]')?.role, 'marketing_consent');
  assert.equal(byName.get('passwordconfirm')?.role, 'confirm_password');
});

test('defaultConnectionPriority picks Gateway -> VPS -> Direct by profile name and scheme', () => {
  const profiles = [
    { id: 'p1', name: 'Pay Gorn', scheme: 'direct' },
    { id: 'p2', name: 'Kratos', scheme: 'socks5' },
    { id: 'p3', name: 'Toronto', scheme: 'tor' },
    { id: 'p4', name: 'Gateway Proxy', scheme: 'socks5' },
    { id: 'p5', name: 'VPS Proxy', scheme: 'socks5' }
  ];
  const order = defaultConnectionPriority(profiles);
  assert.deepEqual(order, [
    { profileId: 'p4', profileName: 'Gateway Proxy' },
    { profileId: 'p5', profileName: 'VPS Proxy' },
    { profileId: 'p1', profileName: 'Pay Gorn' }
  ]);
});

test('validateAutomationConfig enforces valid email, URL, DOB, timezone, and max 5 unique connection priorities', () => {
  const profiles = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, name: 'Profile ' + i, scheme: 'socks5' }));
  const base = {
    primaryEmail: 'main@example.com',
    secondaryEmail: 'backup@example.com',
    username: 'alex_user',
    password: 'SecretPassword123!',
    targetUrl: 'https://service.example/register',
    rawHtml: '<form><input type="email" name="email"></form>',
    dob: { day: 29, month: 2, year: 2000 },
    location: 'Bratislava, Slovakia',
    timezone: 'Europe/Bratislava',
    connectionPriority: profiles.slice(0, MAX_PRIORITY_CONNECTIONS).map(p => ({ profileId: p.id, profileName: p.name }))
  };

  const valid = validateAutomationConfig(base, profiles);
  assert.equal(valid.connectionPriority.length, 5);
  assert.equal(valid.name, 'service.example · alex_user');
  assert.equal(valid.parsedHtml.summary.total, 1);

  assert.throws(() => validateAutomationConfig({
    ...base,
    connectionPriority: profiles.map(p => ({ profileId: p.id, profileName: p.name }))
  }, profiles), /up to 5/);

  assert.throws(() => validateAutomationConfig({
    ...base,
    connectionPriority: [{ profileId: 'p0' }, { profileId: 'p0' }]
  }, profiles), /only once/);

  assert.throws(() => validateAutomationConfig({
    ...base,
    dob: { day: 30, month: 2, year: 2000 }
  }, profiles), /valid calendar date/);

  assert.throws(() => validateAutomationConfig({
    ...base,
    dob: { day: 15, month: null, year: 2000 }
  }, profiles), /day, month and year/);

  assert.throws(() => validateAutomationConfig({
    ...base,
    timezone: 'Mars/Olympus_Mons'
  }, profiles), /IANA time zone/);

  assert.throws(() => validateAutomationConfig({
    ...base,
    targetUrl: 'ftp://example.com/register'
  }, profiles), /HTTP or HTTPS/);

  assert.throws(() => validateAutomationConfig({
    ...base,
    secondaryEmail: 'not-an-email'
  }, profiles), /secondary fallback email/);
});

test('AutomationStore persists many configs, encrypts passwords, preserves secrets on edit, and supports removal', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-auto-'));
  try {
    const store = new AutomationStore(dir, fakeCrypto);
    const profiles = [
      { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5' },
      { id: 'vps', name: 'VPS Proxy', scheme: 'socks5' },
      { id: 'dir', name: 'Pay Gorn', scheme: 'direct' }
    ];

    const [first, second] = await Promise.all([
      store.save({
        name: 'Site A',
        primaryEmail: 'a1@example.com',
        secondaryEmail: 'a2@example.com',
        username: 'alpha',
        password: 'pw-alpha',
        targetUrl: 'https://a.example/signup',
        rawHtml: '<form><input name="email" type="email"><input name="password" type="password"></form>',
        dob: { day: 12, month: 5, year: 1995 },
        location: 'Bratislava',
        timezone: 'Europe/Bratislava',
        connectionPriority: [{ profileId: 'gw' }, { profileId: 'vps' }, { profileId: 'dir' }]
      }, profiles),
      store.save({
        name: 'Site B',
        primaryEmail: 'b1@example.com',
        username: 'beta',
        password: 'pw-beta',
        targetUrl: 'https://b.example/join',
        connectionPriority: [{ profileId: 'vps' }]
      }, profiles)
    ]);

    assert.equal(first.hasPassword, true);
    assert.equal('password' in first, false);
    assert.equal('secret' in first, false);
    assert.deepEqual(first.connectionPriority, [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' },
      { profileId: 'dir', profileName: 'Pay Gorn' }
    ]);

    // Check raw disk file does not contain plaintext passwords
    const diskText = await fs.readFile(path.join(dir, 'automation-configs.json'), 'utf8');
    assert.equal(diskText.includes('pw-alpha'), false);
    assert.equal(diskText.includes('pw-beta'), false);

    // Full decrypted read via get()
    const fullFirst = await store.get(first.id);
    assert.equal(fullFirst.password, 'pw-alpha');

    // Updating without re-entering password keeps encrypted secret
    const updated = await store.save({
      id: first.id,
      name: 'Site A Updated',
      primaryEmail: 'a1@example.com',
      secondaryEmail: 'a2@example.com',
      username: 'alpha',
      password: '',
      targetUrl: 'https://a.example/signup',
      rawHtml: first.rawHtml,
      dob: { day: 12, month: 5, year: 1995 },
      location: 'Prague',
      timezone: 'Europe/Prague',
      connectionPriority: [{ profileId: 'dir' }, { profileId: 'gw' }]
    }, profiles);
    assert.equal(updated.hasPassword, true);
    assert.equal((await store.get(first.id)).password, 'pw-alpha');

    // Clearing password removes secret
    const cleared = await store.save({
      id: first.id,
      name: 'Site A Updated',
      primaryEmail: 'a1@example.com',
      username: 'alpha',
      clearPassword: true,
      targetUrl: 'https://a.example/signup'
    }, profiles);
    assert.equal(cleared.hasPassword, false);
    assert.equal((await store.get(first.id)).password, '');

    // Remove second config
    await store.remove(second.id);
    const list = await store.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, first.id);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('AutomationStore assigns sequential IDs, renumbers instantly on delete, and updates all 4 statuses', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-seq-'));
  try {
    const store = new AutomationStore(dir, fakeCrypto);
    const c1 = await store.save({
      name: 'RC One',
      primaryEmail: 'one@example.com',
      username: 'user1',
      targetUrl: 'https://one.example/register'
    });
    const c2 = await store.save({
      name: 'RC Two',
      primaryEmail: 'two@example.com',
      username: 'user2',
      targetUrl: 'https://two.example/register'
    });
    const c3 = await store.save({
      name: 'RC Three',
      primaryEmail: 'three@example.com',
      username: 'user3',
      targetUrl: 'https://three.example/register'
    });

    assert.equal(c1.sequenceNumber, 1);
    assert.equal(c2.sequenceNumber, 2);
    assert.equal(c3.sequenceNumber, 3);
    assert.equal(c1.status, 'not_started');

    // Delete #2 -> #3 instantly becomes #2
    await store.remove(c2.id);
    const afterDelete = await store.list();
    assert.deepEqual(
      afterDelete.map(c => ({ id: c.id, seq: c.sequenceNumber })),
      [{ id: c1.id, seq: 1 }, { id: c3.id, seq: 2 }]
    );

    // Cycle through all 4 valid statuses
    for (const status of AUTOMATION_STATUSES) {
      const updated = await store.setStatus(c1.id, status);
      assert.equal(updated.status, status);
    }
    await assert.rejects(() => store.setStatus(c1.id, 'invalid_status'), /valid config status/);

    // findNextRunnableConfig skips finished/waiting/blocked and picks lowest NOT STARTED
    await store.setStatus(c1.id, 'blocked', { status: 'blocked', reason: 'Spam filter blocked IP' });
    const listWithResult = await store.list();
    assert.equal(listWithResult[0].lastResult?.reason, 'Spam filter blocked IP');
    const next = findNextRunnableConfig(listWithResult);
    assert.equal(next?.id, c3.id);
    assert.equal(next?.sequenceNumber, 2);

    // Secondary username & encrypted secondary password persist cleanly
    const withSecondary = await store.save({
      id: c3.id,
      name: 'RC Three',
      primaryEmail: 'three@example.com',
      secondaryEmail: 'three-backup@example.com',
      username: 'user3',
      secondaryUsername: 'user3_alt',
      secondaryPassword: 'AltSecretPassword!9',
      targetUrl: 'https://three.example/register'
    });
    assert.equal(withSecondary.secondaryUsername, 'user3_alt');
    assert.equal(withSecondary.hasSecondaryPassword, true);
    assert.equal('secondaryPassword' in withSecondary, false);
    const disk = await fs.readFile(path.join(dir, 'automation-configs.json'), 'utf8');
    assert.equal(disk.includes('AltSecretPassword!9'), false);
    const decrypted = await store.get(c3.id);
    assert.equal(decrypted.secondaryPassword, 'AltSecretPassword!9');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('resolveConfigRoute picks #1 Gateway Proxy first and falls back to #2 VPS Proxy then #3 Direct', async () => {
  const profiles = {
    gw: { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21232, username: 'u1', password: 'p1' },
    vps: { id: 'vps', name: 'VPS Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21231, username: 'u2', password: 'p2' },
    dir: { id: 'dir', name: 'Pay Gorn', scheme: 'direct' }
  };
  const cfg = {
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' },
      { profileId: 'dir', profileName: 'Pay Gorn' }
    ]
  };

  // Case 1: #1 Gateway Proxy online -> selects Gateway Proxy SOCKS5 with credentials
  const r1 = await resolveConfigRoute(cfg, {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async () => ({ ip: '198.51.100.10' })
  });
  assert.equal(r1.name, 'Gateway Proxy');
  assert.equal(r1.scheme, 'socks5');
  assert.equal(r1.ip, '198.51.100.10');
  assert.deepEqual(r1.proxy, { server: 'socks5://192.255.160.240:21232', username: 'u1', password: 'p1' });

  // Case 2: #1 Gateway Proxy fails -> automatically falls back to #2 VPS Proxy
  const r2 = await resolveConfigRoute(cfg, {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async url => {
      if (url.endsWith(':21232')) throw Error('Connection timed out');
      return { ip: '198.51.100.20' };
    }
  });
  assert.equal(r2.name, 'VPS Proxy');
  assert.deepEqual(r2.proxy, { server: 'socks5://192.255.160.240:21231', username: 'u2', password: 'p2' });

  // Case 3: #1 and #2 fail -> falls back to #3 Pay Gorn (Direct)
  const r3 = await resolveConfigRoute(cfg, {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async () => { throw Error('Proxy unreachable'); }
  });
  assert.equal(r3.name, 'Pay Gorn');
  assert.equal(r3.scheme, 'direct');
  assert.equal(r3.proxy, undefined);

  // Case 4: Proxy-only priority list fails completely -> throws without leaking direct
  await assert.rejects(() => resolveConfigRoute({
    connectionPriority: [{ profileId: 'gw', profileName: 'Gateway Proxy' }]
  }, {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async () => { throw Error('Proxy unreachable'); }
  }), /All configured connection routes failed/);

  // IPv6 host formatting
  assert.deepEqual(buildCamoufoxProxy({ scheme: 'socks5', host: '2001:db8::1', port: 1080 }), {
    server: 'socks5://[2001:db8::1]:1080'
  });
});

test('CamoufoxManager launches a separate Camoufox instance per config with its own proxy settings and advances one by one', async () => {
  const launches = [];
  const visited = [];
  const closedInstances = [];

  const routesByConfig = {
    c1: { profileId: 'gw', name: 'Gateway Proxy', scheme: 'socks5', ip: '198.51.100.1', proxy: { server: 'socks5://192.255.160.240:21232', username: 'u1', password: 'p1' } },
    c2: { profileId: 'vps', name: 'VPS Proxy', scheme: 'socks5', ip: '198.51.100.2', proxy: { server: 'socks5://192.255.160.240:21231', username: 'u2', password: 'p2' } },
    c3: { profileId: 'dir', name: 'Pay Gorn', scheme: 'direct', ip: '', proxy: undefined }
  };

  let instanceSeq = 0;
  const manager = new CamoufoxManager({
    resolveRoute: async config => routesByConfig[config.id],
    loadModule: async () => ({
      installedVerStr: () => '135.0-beta.24',
      Camoufox: async opts => {
        const idx = ++instanceSeq;
        launches.push({ idx, opts });
        let connected = true;
        return {
          isConnected: () => connected,
          once: () => {},
          newPage: async () => ({
            isClosed: () => false,
            once: () => {},
            goto: async url => { visited.push({ idx, url }); }
          }),
          contexts: () => [{ pages: () => [{}] }],
          close: async () => {
            connected = false;
            closedInstances.push(idx);
          }
        };
      }
    })
  });

  const configs = [
    { id: 'c1', sequenceNumber: 1, name: 'Task 1', status: 'not_started', timezone: 'America/New_York', targetUrl: 'https://one.example/signup' },
    { id: 'c2', sequenceNumber: 2, name: 'Task 2', status: 'not_started', timezone: 'Europe/Bratislava', targetUrl: 'https://two.example/signup' },
    { id: 'c3', sequenceNumber: 3, name: 'Task 3', status: 'not_started', timezone: '', targetUrl: 'https://three.example/signup' }
  ];

  await assert.rejects(() => manager.start(null), /No config with NOT STARTED/);

  // Start launches instance #1 with Gateway Proxy SOCKS5 + timezone and opens ONLY #1 URL
  const s1 = await manager.start(findNextRunnableConfig(configs));
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].opts.proxy, routesByConfig.c1.proxy);
  assert.deepEqual(launches[0].opts.config, { timezone: 'America/New_York' });
  assert.equal(s1.activeConfigId, 'c1');
  assert.equal(s1.activeRouteName, 'Gateway Proxy');
  assert.deepEqual(visited, [{ idx: 1, url: 'https://one.example/signup' }]);

  // While #1 is still NOT STARTED, syncSequence does NOT launch a new browser or open #2
  await manager.syncSequence(configs);
  assert.equal(launches.length, 1);
  assert.equal(closedInstances.length, 0);

  // Mark #1 FINISHED -> closes instance #1 and launches a brand-new instance #2 with VPS Proxy
  configs[0].status = 'finished';
  const s2 = await manager.syncSequence(configs);
  assert.deepEqual(closedInstances, [1]);
  assert.equal(launches.length, 2);
  assert.deepEqual(launches[1].opts.proxy, routesByConfig.c2.proxy);
  assert.deepEqual(launches[1].opts.config, { timezone: 'Europe/Bratislava' });
  assert.equal(s2.activeConfigId, 'c2');
  assert.equal(s2.activeRouteName, 'VPS Proxy');
  assert.deepEqual(visited[1], { idx: 2, url: 'https://two.example/signup' });

  // Mark #2 WAITING FOR VERIFICATION -> closes instance #2 and launches instance #3 Direct (no proxy)
  configs[1].status = 'waiting_for_verification';
  const s3 = await manager.syncSequence(configs);
  assert.deepEqual(closedInstances, [1, 2]);
  assert.equal(launches.length, 3);
  assert.equal(launches[2].opts.proxy, undefined);
  assert.equal(s3.activeConfigId, 'c3');
  assert.equal(s3.activeRouteName, 'Pay Gorn');
  assert.deepEqual(visited[2], { idx: 3, url: 'https://three.example/signup' });

  // Mark #3 BLOCKED -> closes instance #3 and finishes sequence cleanly
  configs[2].status = 'blocked';
  const sDone = await manager.syncSequence(configs);
  assert.deepEqual(closedInstances, [1, 2, 3]);
  assert.equal(sDone.activeConfigId, null);
  assert.equal(sDone.status, 'idle');
  assert.equal(manager.isRunning(), false);
});

test('resolveConfigRoute supports startIndex offset and directOnly secondary fallback mode', async () => {
  const profiles = {
    gw: { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21232, username: 'u1', password: 'p1' },
    vps: { id: 'vps', name: 'VPS Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21231, username: 'u2', password: 'p2' },
    dir: { id: 'dir', name: 'Pay Gorn', scheme: 'direct' }
  };
  const cfg = {
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' },
      { profileId: 'dir', profileName: 'Pay Gorn' }
    ]
  };
  const deps = {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async () => ({ ip: '198.51.100.20' })
  };

  // startIndex=1 skips #1 Gateway and resolves #2 VPS Proxy with priorityIndex=1
  const rVps = await resolveConfigRoute(cfg, deps, null, { startIndex: 1 });
  assert.equal(rVps.name, 'VPS Proxy');
  assert.equal(rVps.priorityIndex, 1);

  // startIndex=2 resolves #3 Pay Gorn (Direct) with priorityIndex=2
  const rDir = await resolveConfigRoute(cfg, deps, null, { startIndex: 2 });
  assert.equal(rDir.name, 'Pay Gorn');
  assert.equal(rDir.scheme, 'direct');
  assert.equal(rDir.proxy, undefined);
  assert.equal(rDir.priorityIndex, 2);

  // directOnly=true resolves the Direct profile from priority without touching proxies
  let proxyOpened = false;
  const rDirectOnly = await resolveConfigRoute(cfg, {
    ...deps,
    openProxy: async () => { proxyOpened = true; throw Error('should not open proxy'); }
  }, null, { directOnly: true });
  assert.equal(proxyOpened, false);
  assert.equal(rDirectOnly.name, 'Pay Gorn');
  assert.equal(rDirectOnly.scheme, 'direct');
  assert.equal(rDirectOnly.proxy, undefined);

  // directOnly=true on a proxy-only config still resolves plain Direct
  const rPlainDirect = await resolveConfigRoute({
    connectionPriority: [{ profileId: 'gw', profileName: 'Gateway Proxy' }]
  }, {
    ...deps,
    openProxy: async () => { proxyOpened = true; throw Error('should not open proxy'); }
  }, null, { directOnly: true });
  assert.equal(proxyOpened, false);
  assert.equal(rPlainDirect.name, 'Direct');
  assert.equal(rPlainDirect.scheme, 'direct');
  assert.equal(rPlainDirect.proxy, undefined);
});

test('us-personas.json has 100 valid US personas with age 30..59 and matching US IANA timezones', () => {
  const { US_IANA_TIMEZONES } = require('../src/ai-filler.cjs');
  const personas = loadUsPersonas();
  assert.equal(personas.length, 100);
  const now = new Date(Date.UTC(2026, 11, 17));
  for (const p of personas) {
    assert.ok(typeof p.location === 'string' && p.location.includes(','), `Invalid US location: ${p.location}`);
    assert.ok(US_IANA_TIMEZONES.includes(p.timezone), `Non-US timezone: ${p.timezone}`);
    let age = now.getFullYear() - p.dob.year;
    if ((now.getMonth() + 1) < p.dob.month || ((now.getMonth() + 1) === p.dob.month && now.getDate() < p.dob.day)) age--;
    assert.ok(age >= 30 && age < 60, `Age out of 30..59 range (${age}) for ${p.location}`);
  }
  const picked = pickRandomUsPersona(now);
  assert.ok(US_IANA_TIMEZONES.includes(picked.timezone));
});

test('parseBulkAccountsText and AutomationStore.importBulk parse pasted table, assign US personas, fetch view-source, and report source failures', async () => {
  const sample = [
    '| 44 | Linus Tech Tips Forum | `linustechtips.com` | 403:HTTP 403 |\troronoa512@proton.me:y4Bsnjda152#-\tusername: saitama500\tanarchymaster@proton.me:Avalanche151515.#-\tsecusername: saitama800',
    '| 63 | GolfWRX | `forums.golfwrx.com` | 200:Domain mismatch: golfwrx.com != forums.golfwrx.com, 200:Domain mismatch: www.youtube.com != forums.golfwrx.com |\troronoa512@proton.me:y4Bsnjda152#-\tusername: saitama513\tanarchymaster@proton.me:Avalanche151515.#-\tsecusername: saitama813',
    '| 47 | Overclock.net | `overclock.net` | 202:HTTP 202 |\troronoa512@proton.me:y4Bsnjda152#-\tusername: saitama503\tanarchymaster@proton.me:Avalanche151515.#-\tsecusername: saitama803'
  ].join('\n');

  const parsed = parseBulkAccountsText(sample);
  assert.equal(parsed.summary.total, 3);
  assert.equal(parsed.summary.valid, 3);
  assert.equal(parsed.entries[0].name, 'Linus Tech Tips Forum');
  assert.equal(parsed.entries[0].targetUrl, 'https://linustechtips.com/');
  assert.equal(parsed.entries[0].primaryEmail, 'roronoa512@proton.me');
  assert.equal(parsed.entries[0].password, 'y4Bsnjda152#-');
  assert.equal(parsed.entries[0].username, 'saitama500');
  assert.equal(parsed.entries[0].secondaryEmail, 'anarchymaster@proton.me');
  assert.equal(parsed.entries[0].secondaryPassword, 'Avalanche151515.#-');
  assert.equal(parsed.entries[0].secondaryUsername, 'saitama800');
  // Row 63 MUST pick `forums.golfwrx.com`, NOT youtube.com from notes!
  assert.equal(parsed.entries[1].name, 'GolfWRX');
  assert.equal(parsed.entries[1].targetUrl, 'https://forums.golfwrx.com/');
  assert.equal(parsed.entries[1].username, 'saitama513');
  assert.equal(parsed.entries[1].secondaryUsername, 'saitama813');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-bulk-'));
  try {
    const store = new AutomationStore(dir, fakeCrypto);
    const profiles = [
      { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5' },
      { id: 'vps', name: 'VPS Proxy', scheme: 'socks5' },
      { id: 'dir', name: 'Pay Gorn', scheme: 'direct' }
    ];

    const mockFetch = async url => {
      if (url.includes('forums.golfwrx.com')) {
        return {
          ok: true,
          status: 200,
          url,
          text: async () => '<!doctype html><html><body><form action="/register"><input type="email" name="email"><input type="text" name="username"><input type="password" name="password"><button type="submit">Register</button></form></body></html>'
        };
      }
      if (url.includes('overclock.net')) {
        return { ok: true, status: 202, url, text: async () => '<html><body>challenge</body></html>' };
      }
      return { ok: false, status: 403, url, text: async () => 'Forbidden' };
    };

    const report = await store.importBulk(sample, profiles, {
      skipDuplicates: true,
      fetchSource: true,
      fetchFn: mockFetch
    });

    assert.equal(report.importedCount, 3);
    assert.equal(report.sourceOkCount, 1);
    assert.equal(report.sourceFailedCount, 2);

    const saved = await store.list();
    assert.equal(saved.length, 3);

    // #1 Linus Tech Tips -> HTTP 403 error recorded, US persona + default priority assigned, passwords encrypted
    assert.match(saved[0].htmlFetchError, /Nepodarilo sa načítať view-source.*403/);
    assert.equal(saved[0].rawHtml, '');
    assert.equal(saved[0].connectionPriority.length, 3);
    assert.ok(saved[0].location.includes(','));
    assert.ok(saved[0].timezone.startsWith('America/') || saved[0].timezone.startsWith('Pacific/'));
    const full0 = await store.get(saved[0].id);
    assert.equal(full0.password, 'y4Bsnjda152#-');
    assert.equal(full0.secondaryPassword, 'Avalanche151515.#-');

    // #2 GolfWRX -> full HTML saved and parsed cleanly, no error
    assert.equal(saved[1].htmlFetchError, '');
    assert.ok(saved[1].rawHtml.includes('<form action="/register">'));
    assert.equal(saved[1].parsedHtml.summary.total, 4);

    // #3 Overclock.net -> HTTP 202 anti-bot reported clearly as error
    assert.match(saved[2].htmlFetchError, /Nepodarilo sa načítať view-source.*202/);

    // Re-importing same text with skipDuplicates=true skips all 3 without calling fetch
    let fetchCalled = false;
    const dupReport = await store.importBulk(sample, profiles, {
      skipDuplicates: true,
      fetchFn: async () => { fetchCalled = true; throw Error('should not fetch by default'); }
    });
    assert.equal(fetchCalled, false);
    assert.equal(dupReport.importedCount, 0);
    assert.equal(dupReport.skippedDuplicates, 3);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('parseBulkAccountsText and AutomationStore.importBulk support tab-separated direct URL rows', async () => {
  const sample = [
    'https://canadianrodder.com/forum/index.php?register/\tanarchymaster@proton.me:Avalanche151515.#-\tusername: saitama540\troronoa512@proton.me:y4Bsnjda152#-\tsecusername: saitama840',
    'https://hardwarecanucks.com/forum/register/\tanarchymaster@proton.me:Avalanche151515.#-\tusername: saitama541\troronoa512@proton.me:y4Bsnjda152#-\tsecusername: saitama841',
    'Custom Forum\thttps://example.org/signup?ref=1\tuser@example.com:Pass|With|Pipes1!\tusername: alice1\tbackup@example.com:SecPass2#\tsec_username: alice2'
  ].join('\n');

  const parsed = parseBulkAccountsText(sample);
  assert.equal(parsed.summary.total, 3);
  assert.equal(parsed.summary.valid, 3);
  assert.equal(parsed.summary.invalid, 0);

  assert.equal(parsed.entries[0].name, 'canadianrodder.com');
  assert.equal(parsed.entries[0].targetUrl, 'https://canadianrodder.com/forum/index.php?register/');
  assert.equal(parsed.entries[0].primaryEmail, 'anarchymaster@proton.me');
  assert.equal(parsed.entries[0].password, 'Avalanche151515.#-');
  assert.equal(parsed.entries[0].username, 'saitama540');
  assert.equal(parsed.entries[0].secondaryEmail, 'roronoa512@proton.me');
  assert.equal(parsed.entries[0].secondaryPassword, 'y4Bsnjda152#-');
  assert.equal(parsed.entries[0].secondaryUsername, 'saitama840');

  assert.equal(parsed.entries[1].name, 'hardwarecanucks.com');
  assert.equal(parsed.entries[1].targetUrl, 'https://hardwarecanucks.com/forum/register/');
  assert.equal(parsed.entries[1].username, 'saitama541');
  assert.equal(parsed.entries[1].secondaryUsername, 'saitama841');

  assert.equal(parsed.entries[2].name, 'Custom Forum');
  assert.equal(parsed.entries[2].targetUrl, 'https://example.org/signup?ref=1');
  assert.equal(parsed.entries[2].password, 'Pass|With|Pipes1!');
  assert.equal(parsed.entries[2].secondaryUsername, 'alice2');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-tsv-'));
  try {
    const store = new AutomationStore(dir, fakeCrypto);
    const report = await store.importBulk(sample, [], { skipDuplicates: true, fetchSource: false });
    assert.equal(report.importedCount, 3);
    const saved = await store.list();
    assert.equal(saved.length, 3);
    assert.equal(saved[0].targetUrl, 'https://canadianrodder.com/forum/index.php?register/');
    assert.equal(saved[0].primaryEmail, 'anarchymaster@proton.me');
    assert.equal(saved[0].secondaryEmail, 'roronoa512@proton.me');
    assert.equal(saved[0].username, 'saitama540');
    assert.equal(saved[0].secondaryUsername, 'saitama840');
    const full0 = await store.get(saved[0].id);
    assert.equal(full0.password, 'Avalanche151515.#-');
    assert.equal(full0.secondaryPassword, 'y4Bsnjda152#-');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('extractBaseOriginUrl strips register/login subpaths down to base website origin', () => {
  assert.equal(extractBaseOriginUrl('https://forums.macrumors.com/login/register'), 'https://forums.macrumors.com/');
  assert.equal(extractBaseOriginUrl('https://www.woodworkforums.com/register.php?do=addmember'), 'https://www.woodworkforums.com/');
  assert.equal(extractBaseOriginUrl('https://tweakers.net/my.tnet/register/'), 'https://tweakers.net/');
  assert.equal(extractBaseOriginUrl('http://forum.example:8080/signup/step1?x=1#top'), 'http://forum.example:8080/');
  assert.throws(() => extractBaseOriginUrl('not-a-url'), /HTTP or HTTPS/);
});

test('prepareMacCamoucat installs, strips quarantine, and ad-hoc signs unsigned Camoucat.app bundles on macOS', async () => {
  // No-op on Windows
  const winRes = await prepareMacCamoucat({}, { platform: 'win32' });
  assert.equal(winRes.prepared, false);

  // On macOS: uses real camoucat exports (CamoucatFetcher + listInstalled + INSTALL_DIR),
  // strips quarantine, verifies signature, and ad-hoc signs unsigned Camoucat.app
  let fetched = false;
  let installedNow = false;
  const commands = [];
  class FakeFetcher {
    async init() { return this; }
    async install() {
      fetched = true;
      installedNow = true;
    }
  }
  const fakeMod = {
    installedVerStr: () => (installedNow ? '150.0.2-beta.25' : ''),
    CamoucatFetcher: FakeFetcher,
    listInstalled: () => (installedNow
      ? [{ path: '/Users/alex/Library/Caches/camoucat/browsers/official/150.0.2-beta.25', isActive: true }]
      : []),
    INSTALL_DIR: '/Users/alex/Library/Caches/camoucat'
  };
  const macRes = await prepareMacCamoucat(fakeMod, {
    platform: 'darwin',
    readdir: async (dir) => {
      if (dir.endsWith('150.0.2-beta.25')) return ['Camoucat.app', 'version.json'];
      return [];
    },
    run: async (bin, args) => {
      commands.push({ bin, args });
      if (bin === '/usr/bin/codesign' && args[0] === '--verify') {
        throw Error('code object is not signed at all');
      }
      return { stdout: '', stderr: '' };
    }
  });

  assert.equal(fetched, true);
  assert.equal(macRes.prepared, true);
  assert.equal(macRes.signedBundles.length, 1);
  assert.ok(macRes.signedBundles[0].endsWith('Camoucat.app'));
  assert.ok(commands.some(c => c.bin === '/usr/bin/xattr' && c.args.includes('com.apple.quarantine')));
  assert.ok(commands.some(c => c.bin === '/usr/bin/codesign' && c.args.includes('--sign')));
});

test('AutomationStore supports manual on_hold status, customReport, and clearing AI lastResult', async () => {
  const { OUTCOME_STATUSES } = require('../src/ai-filler.cjs');
  assert.equal(OUTCOME_STATUSES.includes('on_hold'), false, 'AI must never set on_hold');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pd-auto-onhold-'));
  try {
    const store = new AutomationStore(dir, fakeCrypto);
    const saved = await store.save({
      name: 'GolfWRX',
      primaryEmail: 'user@example.com',
      username: 'saitama513',
      targetUrl: 'https://forums.golfwrx.com/'
    });

    // AI sets to_be_approved + lastResult
    const afterAi = await store.setStatus(saved.id, 'to_be_approved', {
      reason: 'The page states that the registration must be approved by an administrator.'
    });
    assert.equal(afterAi.status, 'to_be_approved');
    assert.match(afterAi.lastResult.reason, /approved by an administrator/);

    // User manually sets ON HOLD + writes a custom report
    const held = await store.setStatus(saved.id, 'on_hold');
    assert.equal(held.status, 'on_hold');
    assert.equal(findNextRunnableConfig([held]), null, 'on_hold configs must be skipped by automation');

    // User manually sets REJECTED ACCOUNT (manual-only red status, skipped by automation)
    const rejected = await store.setStatus(saved.id, 'rejected_account');
    assert.equal(rejected.status, 'rejected_account');
    assert.equal(findNextRunnableConfig([rejected]), null, 'rejected_account configs must be skipped by automation');
    assert.equal(require('../src/ai-filler.cjs').OUTCOME_STATUSES.includes('rejected_account'), false);

    const withNote = await store.setCustomReport(saved.id, 'reCAPTCHA loops on VPS proxy — retry manually on residential IP');
    assert.equal(withNote.customReport, 'reCAPTCHA loops on VPS proxy — retry manually on residential IP');

    // User clicks X to delete the AI lastResult message
    const clearedAi = await store.clearLastResult(saved.id);
    assert.equal(clearedAi.lastResult, null);
    assert.equal(clearedAi.customReport, 'reCAPTCHA loops on VPS proxy — retry manually on residential IP');

    // User clicks X to delete the custom report
    const clearedCustom = await store.setCustomReport(saved.id, '');
    assert.equal(clearedCustom.customReport, '');

    // Swap Primary <-> Secondary credentials including encrypted passwords!
    await store.save({
      id: saved.id,
      name: 'SwapTest',
      primaryEmail: 'primary@proton.me',
      secondaryEmail: 'secondary@proton.me',
      username: 'user_one',
      secondaryUsername: 'user_two',
      password: 'PrimaryPassword123!',
      secondaryPassword: 'SecondaryPassword456!',
      targetUrl: 'https://example.com/'
    });
    const beforeSwap = await store.get(saved.id);
    assert.equal(beforeSwap.password, 'PrimaryPassword123!');
    assert.equal(beforeSwap.secondaryPassword, 'SecondaryPassword456!');

    await store.save({
      id: saved.id,
      name: 'SwapTest',
      primaryEmail: 'secondary@proton.me',
      secondaryEmail: 'primary@proton.me',
      username: 'user_two',
      secondaryUsername: 'user_one',
      password: '',
      secondaryPassword: '',
      swapSavedPasswords: true,
      targetUrl: 'https://example.com/'
    });
    const afterSwap = await store.get(saved.id);
    assert.equal(afterSwap.primaryEmail, 'secondary@proton.me');
    assert.equal(afterSwap.secondaryEmail, 'primary@proton.me');
    assert.equal(afterSwap.username, 'user_two');
    assert.equal(afterSwap.secondaryUsername, 'user_one');
    assert.equal(afterSwap.password, 'SecondaryPassword456!');
    assert.equal(afterSwap.secondaryPassword, 'PrimaryPassword123!');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('camoucat package loads cleanly and exports Camoufox launcher and macOS installer helpers', async () => {
  const mod = await import('camoucat');
  assert.equal(typeof mod.Camoufox, 'function');
  assert.equal(typeof mod.Camoucat, 'function');
  assert.equal(typeof mod.CamoucatFetcher, 'function');
  assert.equal(typeof mod.listInstalled, 'function');
  assert.equal(typeof mod.installedVerStr, 'function');
  assert.equal(typeof mod.INSTALL_DIR, 'string');
});

test('AutomationStore persists unlimited fallback emails with encrypted passwords and per-email proxy routing, and bulkReplaceEmails targets only selected statuses', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-fallbacks-'));
  try {
    const store = new AutomationStore(dir, fakeCrypto);
    const profiles = [
      { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5' },
      { id: 'vps', name: 'VPS Proxy', scheme: 'socks5' },
      { id: 'dir', name: 'Direct Route', scheme: 'direct' }
    ];

    // 1. Save config with 4 fallback emails (#2..#5) using direct, all, and custom proxy orders
    const saved1 = await store.save({
      name: 'Forum One',
      status: 'not_started',
      primaryEmail: 'primary1@example.com',
      username: 'user_one',
      password: 'PrimaryPass1!',
      targetUrl: 'https://forum1.example/register',
      connectionPriority: [
        { profileId: 'gw', profileName: 'Gateway Proxy' },
        { profileId: 'vps', profileName: 'VPS Proxy' },
        { profileId: 'dir', profileName: 'Direct Route' }
      ],
      fallbackEmails: [
        { email: 'mail2@example.com', username: 'user_one_alt', password: 'Pass2!', routeMode: 'direct' },
        { email: 'mail3@example.com', password: 'Pass3!', routeMode: 'all' },
        {
          email: 'mail4@example.com',
          password: 'Pass4!',
          routeMode: 'custom',
          connectionPriority: [
            { profileId: 'vps', profileName: 'VPS Proxy' },
            { profileId: 'gw', profileName: 'Gateway Proxy' },
            { profileId: 'dir', profileName: 'Direct Route' }
          ]
        },
        {
          email: 'mail5@example.com',
          password: 'Pass5!',
          routeMode: 'custom',
          connectionPriority: [{ profileId: 'dir', profileName: 'Direct Route' }]
        }
      ]
    }, profiles);

    assert.equal(saved1.fallbackEmails.length, 4);
    assert.equal(saved1.secondaryEmail, 'mail2@example.com');
    assert.equal(saved1.secondaryUsername, 'user_one_alt');
    assert.equal(saved1.hasSecondaryPassword, true);
    assert.equal('password' in saved1.fallbackEmails[0], false);
    assert.equal(saved1.fallbackEmails[2].routeMode, 'custom');
    assert.deepEqual(saved1.fallbackEmails[2].connectionPriority.map(p => p.profileId), ['vps', 'gw', 'dir']);

    const full1 = await store.get(saved1.id);
    assert.equal(full1.fallbackEmails[0].password, 'Pass2!');
    assert.equal(full1.fallbackEmails[1].password, 'Pass3!');
    assert.equal(full1.fallbackEmails[2].password, 'Pass4!');
    assert.equal(full1.fallbackEmails[3].password, 'Pass5!');

    // Reject custom mode with 0 routes
    await assert.rejects(() => store.save({
      name: 'Invalid Custom',
      primaryEmail: 'a@example.com',
      username: 'u1',
      targetUrl: 'https://bad.example/register',
      fallbackEmails: [{ email: 'b@example.com', routeMode: 'custom', connectionPriority: [] }]
    }, profiles), /at least 1 connection route/i);

    // 2. Add additional configs with different statuses (not_started, finished, blocked)
    const saved2 = await store.save({
      name: 'Forum Two',
      status: 'not_started',
      primaryEmail: 'old2@example.com',
      secondaryEmail: 'oldsec2@example.com',
      username: 'saitama540',
      secondaryUsername: 'saitama840',
      password: 'OldPass2!',
      secondaryPassword: 'OldSecPass2!',
      targetUrl: 'https://forum2.example/register'
    }, profiles);
    const savedFin = await store.save({
      name: 'Forum Finished',
      status: 'finished',
      primaryEmail: 'keep-fin@example.com',
      secondaryEmail: 'keep-fin-sec@example.com',
      username: 'fin_user',
      password: 'FinPass!',
      targetUrl: 'https://fin.example/register'
    }, profiles);
    const savedBlocked = await store.save({
      name: 'Forum Blocked',
      status: 'blocked',
      primaryEmail: 'keep-blk@example.com',
      username: 'blk_user',
      password: 'BlkPass!',
      targetUrl: 'https://blk.example/register'
    }, profiles);

    // 3. Bulk replace ONLY for NOT STARTED configs (with 3 fallback emails & custom routes)
    const rep = await store.bulkReplaceEmails({
      statuses: ['not_started'],
      replacePrimary: true,
      primaryEmail: 'new-primary@proton.me',
      primaryPassword: 'NewPrimaryPass!99',
      replaceFallbacks: true,
      fallbackEmails: [
        { email: 'new-sec@proton.me', password: 'NewSecPass!2', routeMode: 'direct' },
        { email: 'new-third@proton.me', password: 'NewThirdPass!3', routeMode: 'all' },
        {
          email: 'new-fourth@proton.me',
          password: 'NewFourthPass!4',
          routeMode: 'custom',
          connectionPriority: [
            { profileId: 'vps', profileName: 'VPS Proxy' },
            { profileId: 'gw', profileName: 'Gateway Proxy' }
          ]
        }
      ]
    }, profiles);

    assert.equal(rep.updatedCount, 2);
    assert.equal(rep.totalConfigs, 4);

    // NOT STARTED configs updated, AND per-config secondaryUsername preserved!
    const after2 = await store.get(saved2.id);
    assert.equal(after2.primaryEmail, 'new-primary@proton.me');
    assert.equal(after2.password, 'NewPrimaryPass!99');
    assert.equal(after2.username, 'saitama540');
    assert.equal(after2.secondaryUsername, 'saitama840');
    assert.equal(after2.fallbackEmails.length, 3);
    assert.equal(after2.fallbackEmails[0].email, 'new-sec@proton.me');
    assert.equal(after2.fallbackEmails[0].username, 'saitama840');
    assert.equal(after2.fallbackEmails[0].password, 'NewSecPass!2');
    assert.equal(after2.fallbackEmails[0].routeMode, 'direct');
    assert.equal(after2.fallbackEmails[1].email, 'new-third@proton.me');
    assert.equal(after2.fallbackEmails[1].routeMode, 'all');
    assert.equal(after2.fallbackEmails[2].email, 'new-fourth@proton.me');
    assert.equal(after2.fallbackEmails[2].routeMode, 'custom');
    assert.deepEqual(after2.fallbackEmails[2].connectionPriority.map(p => p.profileId), ['vps', 'gw']);

    // FINISHED and BLOCKED configs completely untouched!
    const afterFin = await store.get(savedFin.id);
    assert.equal(afterFin.primaryEmail, 'keep-fin@example.com');
    assert.equal(afterFin.secondaryEmail, 'keep-fin-sec@example.com');
    assert.equal(afterFin.password, 'FinPass!');

    const afterBlk = await store.get(savedBlocked.id);
    assert.equal(afterBlk.primaryEmail, 'keep-blk@example.com');
    assert.equal(afterBlk.password, 'BlkPass!');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('CamoufoxManager rotates across multiple fallback emails (#2, #3, #4) respecting each email routeMode and custom proxy order', async () => {
  const { buildFieldFillPlan } = require('../src/ai-filler.cjs');

  const profilesById = {
    gw: { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5', host: '10.0.0.1', port: 1080 },
    vps: { id: 'vps', name: 'VPS Proxy', scheme: 'socks5', host: '10.0.0.2', port: 2080 },
    dir: { id: 'dir', name: 'Direct Route', scheme: 'direct' }
  };

  const config = {
    id: 'multi-1',
    sequenceNumber: 1,
    name: 'Multi Email Forum',
    status: 'not_started',
    primaryEmail: 'mail1@proton.me',
    username: 'user1',
    secondaryUsername: 'user1_alt',
    password: 'Pass1!',
    targetUrl: 'https://multi.example/register',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' },
      { profileId: 'dir', profileName: 'Direct Route' }
    ],
    fallbackEmails: [
      { id: 'f2', email: 'mail2@proton.me', password: 'Pass2!', hasPassword: true, routeMode: 'direct', connectionPriority: [] },
      { id: 'f3', email: 'mail3@proton.me', password: 'Pass3!', hasPassword: true, routeMode: 'all', connectionPriority: [] },
      {
        id: 'f4',
        email: 'mail4@proton.me',
        username: 'user4_special',
        password: 'Pass4!',
        hasPassword: true,
        routeMode: 'custom',
        connectionPriority: [
          { profileId: 'vps', profileName: 'VPS Proxy' },
          { profileId: 'gw', profileName: 'Gateway Proxy' },
          { profileId: 'dir', profileName: 'Direct Route' }
        ]
      }
    ]
  };

  // Verify buildFieldFillPlan picks the right email/username/password for Email #3 (fallback:1) and Email #4 (fallback:2)
  const fields = [
    { key: 'e', tag: 'input', type: 'email', name: 'email' },
    { key: 'u', tag: 'input', type: 'text', name: 'username' },
    { key: 'p', tag: 'input', type: 'password', name: 'password' }
  ];
  const plan3 = await buildFieldFillPlan(fields, config, null, { credentialMode: 'fallback:1' });
  const map3 = new Map(plan3.plan.map(item => [item.key, item.value]));
  assert.equal(map3.get('e'), 'mail3@proton.me');
  assert.equal(map3.get('u'), 'user1_alt');
  assert.equal(map3.get('p'), 'Pass3!');

  const plan4 = await buildFieldFillPlan(fields, config, null, { credentialMode: 'fallback:2' });
  const map4 = new Map(plan4.plan.map(item => [item.key, item.value]));
  assert.equal(map4.get('e'), 'mail4@proton.me');
  assert.equal(map4.get('u'), 'user4_special');
  assert.equal(map4.get('p'), 'Pass4!');

  // Now trace full CamoufoxManager rotation:
  // Email #1 (primary): gw -> vps -> dir (all blocked)
  // Email #2 (secondary, direct): dir (blocked)
  // Email #3 (fallback:1, all): gw -> vps -> dir (all blocked)
  // Email #4 (fallback:2, custom [vps, gw, dir]): vps (blocked) -> gw (SUCCEEDS!)
  const attempts = [];
  const outcomes = [];
  const manager = new CamoufoxManager({
    loadModule: async () => ({
      installedVerStr: () => '1.0',
      Camoufox: async opts => {
        attempts.push({ proxy: opts.proxy?.server ?? 'direct', credentialMode: null });
        return {
          isConnected: () => true,
          once: () => {},
          close: async () => {},
          newPage: async () => ({
            once: () => {},
            on: () => {},
            goto: async () => {},
            url: () => config.targetUrl
          })
        };
      }
    }),
    resolveRoute: (cfg, onProgress, opts) => resolveConfigRoute(cfg, {
      getProfile: async id => profilesById[id],
      openProxy: async p => ({ url: `http://127.0.0.1:${p.port}`, close: async () => {} }),
      checkIp: async () => ({ ip: '1.2.3.4' }),
      startTor: async () => { throw Error('unexpected'); }
    }, onProgress, opts),
    fillPage: async (_page, _cfg, opts) => {
      attempts[attempts.length - 1].credentialMode = opts.credentialMode;
      return { filledCount: 3, configCount: 3, aiCount: 0 };
    },
    submitAndClassify: async () => {
      // Succeed on attempt #9 (Email #4 on Gateway Proxy!)
      if (attempts.length === 9) {
        return {
          clicked: true,
          outcome: { status: 'finished', reason: 'Welcome!' }
        };
      }
      return {
        clicked: true,
        outcome: { status: 'blocked', reason: 'Spam filter blocked.' }
      };
    },
    onOutcome: async (id, status, result) => {
      outcomes.push({ id, status, result });
    }
  });

  await manager.start(config);
  assert.deepEqual(attempts, [
    { proxy: 'socks5://10.0.0.1:1080', credentialMode: 'primary' },
    { proxy: 'socks5://10.0.0.2:2080', credentialMode: 'primary' },
    { proxy: 'direct', credentialMode: 'primary' },
    { proxy: 'direct', credentialMode: 'secondary' },
    { proxy: 'socks5://10.0.0.1:1080', credentialMode: 'fallback:1' },
    { proxy: 'socks5://10.0.0.2:2080', credentialMode: 'fallback:1' },
    { proxy: 'direct', credentialMode: 'fallback:1' },
    { proxy: 'socks5://10.0.0.2:2080', credentialMode: 'fallback:2' },
    { proxy: 'socks5://10.0.0.1:1080', credentialMode: 'fallback:2' }
  ]);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].status, 'finished');
  assert.equal(outcomes[0].result.credentialMode, 'fallback:2');
});
