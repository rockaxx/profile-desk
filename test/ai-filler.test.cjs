const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  AiSettingsStore,
  US_IANA_TIMEZONES,
  buildFieldFillPlan,
  testAiConnection,
  generateUsBioWithAi,
  autofillPage,
  findUnfilledFormFields,
  classifyRegistrationResponse,
  classifyResponseHeuristic
} = require('../src/ai-filler.cjs');

const fakeCrypto = {
  encrypt: async text => Buffer.from('enc:' + text, 'utf8'),
  decrypt: async buf => {
    const str = buf.toString('utf8');
    if (!str.startsWith('enc:')) throw Error('Corrupt ciphertext');
    return str.slice(4);
  }
};

test('AiSettingsStore defaults to built-in local AI, encrypts API keys, preserves and clears keys', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-ai-'));
  try {
    const store = new AiSettingsStore(dir, fakeCrypto);
    const initial = await store.getPublic();
    assert.equal(initial.provider, 'builtin');
    assert.equal(initial.enabled, true);
    assert.equal(initial.hasApiKey, false);

    const saved = await store.save({
      enabled: true,
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1/',
      model: 'gpt-4o-mini',
      apiKey: 'sk-secret-key-123'
    });
    assert.equal(saved.provider, 'openai');
    assert.equal(saved.baseUrl, 'https://api.openai.com/v1');
    assert.equal(saved.hasApiKey, true);
    assert.equal('apiKey' in saved, false);

    const disk = await fs.readFile(path.join(dir, 'automation-ai.json'), 'utf8');
    assert.equal(disk.includes('sk-secret-key-123'), false);

    const runtime = await store.getRuntime();
    assert.equal(runtime.apiKey, 'sk-secret-key-123');

    // Update model without re-entering API key preserves key
    await store.save({ enabled: true, provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' });
    assert.equal((await store.getRuntime()).apiKey, 'sk-secret-key-123');

    // Clear API key
    const cleared = await store.save({ enabled: true, provider: 'ollama', clearApiKey: true });
    assert.equal(cleared.hasApiKey, false);
    assert.equal((await store.getRuntime()).apiKey, '');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('buildFieldFillPlan fills known fields from config, invents coherent NYC ZIP/City/Address via built-in AI, and skips captcha', async () => {
  const config = {
    primaryEmail: 'alex@example.com',
    username: 'alex_nyc',
    password: 'MySuperSecretPassword!99',
    targetUrl: 'https://rcuniverse.com/register',
    dob: { day: 14, month: 6, year: 1996 },
    location: 'NYC',
    timezone: 'America/New_York'
  };

  const liveFields = [
    { key: 'f1', tag: 'input', type: 'email', name: 'email', label: 'Email', required: true },
    { key: 'f2', tag: 'input', type: 'text', name: 'username', label: 'Username', required: true },
    { key: 'f3', tag: 'input', type: 'password', name: 'password', label: 'Password', required: true },
    { key: 'f4', tag: 'input', type: 'password', name: 'confirm_password', label: 'Confirm Password', required: true },
    { key: 'f5', tag: 'select', type: 'select', name: 'bday_month', label: 'Birth month', options: [{ value: '', label: 'Month' }, { value: '6', label: 'June' }] },
    { key: 'f6', tag: 'input', type: 'text', name: 'zip_code', label: 'ZIP Code', required: true },
    { key: 'f7', tag: 'input', type: 'text', name: 'city', label: 'City', required: true },
    { key: 'f8', tag: 'input', type: 'text', name: 'street_address', label: 'Street Address', required: false },
    { key: 'f9', tag: 'select', type: 'select', name: 'country', label: 'Country', options: [{ value: '', label: 'Select' }, { value: 'US', label: 'United States' }, { value: 'SK', label: 'Slovakia' }] },
    { key: 'f10', tag: 'input', type: 'text', name: 'captcha_code', label: 'Enter Captcha', required: true },
    { key: 'f11', tag: 'input', type: 'checkbox', name: 'agree_terms', label: 'I agree to Terms of Service', required: true },
    { key: 'f12', tag: 'input', type: 'checkbox', name: 'newsletter', label: 'Subscribe to marketing newsletter', required: false }
  ];

  const { plan } = await buildFieldFillPlan(liveFields, config, { enabled: true, provider: 'builtin' });
  const byKey = new Map(plan.map(p => [p.key, p]));

  assert.equal(byKey.get('f1')?.value, 'alex@example.com');
  assert.equal(byKey.get('f1')?.source, 'config');
  assert.equal(byKey.get('f2')?.value, 'alex_nyc');
  assert.equal(byKey.get('f3')?.value, 'MySuperSecretPassword!99');
  assert.equal(byKey.get('f4')?.value, 'MySuperSecretPassword!99');
  assert.equal(byKey.get('f5')?.value, '6');

  // Extra fields filled coherently for NYC by built-in AI
  assert.equal(byKey.get('f6')?.value, '10001');
  assert.equal(byKey.get('f6')?.source, 'ai-local');
  assert.equal(byKey.get('f7')?.value, 'New York');
  assert.ok(byKey.get('f8')?.value.length > 5);
  assert.equal(byKey.get('f9')?.value, 'US');
  assert.equal(byKey.get('f11')?.value, true);

  // Captcha and marketing consent must NOT be touched
  assert.equal(byKey.has('f10'), false);
  assert.equal(byKey.has('f12'), false);
});

test('buildFieldFillPlan calls external OpenAI/Ollama LLM without leaking passwords and falls back cleanly on error', async () => {
  const config = {
    primaryEmail: 'user@example.com',
    username: 'bratislava_dev',
    password: 'NEVER_SEND_THIS_PASSWORD',
    location: 'Bratislava, Slovakia',
    timezone: 'Europe/Bratislava'
  };
  const liveFields = [
    { key: 'f1', tag: 'input', type: 'password', name: 'password', label: 'Password', required: true },
    { key: 'f2', tag: 'input', type: 'text', name: 'city', label: 'City', required: true },
    { key: 'f3', tag: 'input', type: 'text', name: 'postal_code', label: 'ZIP / Postal Code', required: true }
  ];

  let capturedBody = '';
  const mockFetch = async (_url, init) => {
    capturedBody = init.body;
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ fields: { f2: 'Bratislava', f3: '811 06' } }) } }]
      })
    };
  };

  const res = await buildFieldFillPlan(
    liveFields,
    config,
    { enabled: true, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: '' },
    { fetchFn: mockFetch }
  );

  // Password must NEVER appear in LLM prompt!
  assert.equal(capturedBody.includes('NEVER_SEND_THIS_PASSWORD'), false);
  const byKey = new Map(res.plan.map(p => [p.key, p]));
  assert.equal(byKey.get('f1')?.value, 'NEVER_SEND_THIS_PASSWORD');
  assert.equal(byKey.get('f2')?.value, 'Bratislava');
  assert.equal(byKey.get('f2')?.source, 'ai-llm');
  assert.equal(byKey.get('f3')?.value, '811 06');
  assert.equal(res.aiWarning, '');

  // If external LLM fails, falls back gracefully to built-in local generator
  const fallbackRes = await buildFieldFillPlan(
    liveFields,
    config,
    { enabled: true, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: '' },
    { fetchFn: async () => { throw Error('Connection refused'); } }
  );
  const fbMap = new Map(fallbackRes.plan.map(p => [p.key, p]));
  assert.equal(fbMap.get('f2')?.value, 'Bratislava');
  assert.equal(fbMap.get('f3')?.value, '811 01');
  assert.match(fallbackRes.aiWarning, /fallback to built-in/);
});

test('autofillPage fills live page controls and testAiConnection validates built-in provider', async () => {
  const filled = [];
  const mockPage = {
    waitForTimeout: async () => {},
    evaluate: async () => [
      { key: 'f1', tag: 'input', type: 'email', name: 'email', id: 'email', label: 'Email', placeholder: '', autocomplete: 'email', required: true, maxLength: 0, options: [] },
      { key: 'f2', tag: 'input', type: 'text', name: 'zip', id: 'zip', label: 'ZIP Code', placeholder: '', autocomplete: '', required: true, maxLength: 0, options: [] },
      { key: 'f3', tag: 'select', type: 'select', name: 'country', id: 'country', label: 'Country', placeholder: '', autocomplete: 'country', required: true, maxLength: 0, options: [{ value: 'US', label: 'United States', disabled: false }] },
      { key: 'f4', tag: 'input', type: 'checkbox', name: 'tos', id: 'tos', label: 'I accept the Terms', placeholder: '', autocomplete: '', required: true, maxLength: 0, options: [] }
    ],
    locator: sel => ({
      fill: async val => filled.push({ sel, action: 'fill', val }),
      selectOption: async val => filled.push({ sel, action: 'select', val }),
      check: async () => filled.push({ sel, action: 'check', val: true })
    })
  };

  const summary = await autofillPage(
    mockPage,
    { primaryEmail: 'a@b.com', username: 'u', location: 'NYC', timezone: 'America/New_York' },
    { enabled: true, provider: 'builtin' }
  );

  assert.equal(summary.filledCount, 4);
  assert.equal(summary.configCount, 2);
  assert.equal(summary.aiCount, 2);
  assert.deepEqual(filled, [
    { sel: '[data-pd-fill-key="f1"]', action: 'fill', val: 'a@b.com' },
    { sel: '[data-pd-fill-key="f4"]', action: 'check', val: true },
    { sel: '[data-pd-fill-key="f2"]', action: 'fill', val: '10001' },
    { sel: '[data-pd-fill-key="f3"]', action: 'select', val: 'US' }
  ]);

  const testResult = await testAiConnection({ provider: 'builtin', model: 'local-smart-v1' });
  assert.equal(testResult.ok, true);
});

test('built-in AI automatically invents valid values for unknown required inputs, radios, selects, and respects constraints', async () => {
  const config = {
    primaryEmail: 'pilot@example.com',
    username: 'sky_pilot',
    password: 'StrongPassword!1',
    targetUrl: 'https://www.rcuniverse.com/forum/register.php',
    dob: { day: 10, month: 4, year: 1995 },
    location: 'NYC',
    timezone: 'America/New_York'
  };

  const liveFields = [
    { key: 'u1', tag: 'input', type: 'text', name: 'custom_mystery_field', label: 'Favorite Wing Span *', required: true, minLength: 14, maxLength: 50 },
    { key: 'u2', tag: 'input', type: 'number', name: 'experience_years', label: 'Years Experience', required: true, min: '3', max: '10' },
    { key: 'u3', tag: 'select', type: 'select', name: 'club_tier', label: 'Club Tier', required: true, options: [{ value: '', label: 'Select...' }, { value: 'standard', label: 'Standard' }] },
    { key: 'u4', tag: 'input', type: 'radio', name: 'contact_pref', label: 'Email', required: true },
    { key: 'u5', tag: 'input', type: 'radio', name: 'contact_pref', label: 'SMS', required: true },
    { key: 'u6', tag: 'input', type: 'url', name: 'homepage', label: 'Website *', required: true },
    { key: 'u7', tag: 'input', type: 'text', name: 'userfield_interests', label: 'Your Hobbies / Interests', required: false },
    { key: 'u8', tag: 'input', type: 'text', name: 'how_found', label: 'How did you hear about us?', required: false },
    { key: 'u9', tag: 'input', type: 'text', name: 'optional_mystery', label: 'Optional Note', required: false },
    { key: 'u10', tag: 'input', type: 'text', name: 'anti_spam_code', label: 'Human Verification Code *', required: true }
  ];

  const { plan } = await buildFieldFillPlan(liveFields, config, { enabled: true, provider: 'builtin' });
  const byKey = new Map(plan.map(p => [p.key, p]));

  // Unknown required text field -> automatically invented respecting minLength & maxLength
  assert.ok(byKey.get('u1')?.value.length >= 14 && byKey.get('u1')?.value.length <= 50);
  // Required number respects [min=3, max=10]
  assert.equal(Number(byKey.get('u2')?.value) >= 3 && Number(byKey.get('u2')?.value) <= 10, true);
  // Required unknown select picks first real option
  assert.equal(byKey.get('u3')?.value, 'standard');
  // Required radio group selects one option only (u4, not u5)
  assert.equal(byKey.get('u4')?.value, true);
  assert.equal(byKey.has('u5'), false);
  // Required URL gets valid URL
  assert.match(byKey.get('u6')?.value, /^https:\/\//);
  // Generic interests & referral source filled cleanly without hardcoded site topics
  assert.ok(byKey.get('u7')?.value && byKey.get('u7').value.length > 0);
  assert.equal(byKey.get('u8')?.value, 'Google search');
  // Non-required optional empty field is ALSO filled automatically!
  assert.ok(byKey.get('u9')?.value && byKey.get('u9').value.length > 0);
  // Anti-spam / human verification captcha strictly skipped
  assert.equal(byKey.has('u10'), false);
});

test('Woodwork Forums style vBulletin form fills User Name, passwords, emails, Location, DOB, GMT Timezone, and skips Random Question', async () => {
  const config = {
    primaryEmail: 'ngajduk902@gmail.com',
    username: 'luilopez5959',
    password: 'WoodworkPass!123',
    targetUrl: 'https://www.woodworkforums.com/register.php',
    dob: { day: 15, month: 10, year: 1989 },
    location: 'King Country',
    timezone: 'America/Los_Angeles'
  };

  const liveFields = [
    { key: 'w1', tag: 'input', type: 'text', name: 'reg_user', label: 'User Name:', required: true },
    { key: 'w2', tag: 'input', type: 'password', name: 'password', label: 'Password:', required: true },
    { key: 'w3', tag: 'input', type: 'password', name: 'passwordconfirm', label: 'Confirm Password:', required: true },
    { key: 'w4', tag: 'input', type: 'text', name: 'email', label: 'Email Address:', required: true },
    { key: 'w5', tag: 'input', type: 'text', name: 'emailconfirm', label: 'Confirm Email Address:', required: true },
    { key: 'w6', tag: 'input', type: 'text', name: 'humanverify[input]', label: 'Random Question: Please spell the last word in reverse.. renrutdoow', required: true },
    { key: 'w7', tag: 'input', type: 'text', name: 'userfield[field2]', label: 'Location:', required: true },
    { key: 'w8', tag: 'select', type: 'select', name: 'month', label: 'Month', options: [{ value: '', label: '' }, { value: '10', label: 'October' }] },
    { key: 'w9', tag: 'select', type: 'select', name: 'day', label: 'Day', options: [{ value: '', label: '' }, { value: '15', label: '15' }] },
    { key: 'w10', tag: 'input', type: 'text', name: 'year', label: 'Year', required: true },
    { key: 'w11', tag: 'select', type: 'select', name: 'timezoneoffset', label: 'Time Zone:', options: [
      { value: '10', label: '(GMT +10:00) Eastern Australia, Guam, Yakutsk' },
      { value: '-8', label: '(GMT -8:00) Pacific Time (US & Canada)' },
      { value: '-5', label: '(GMT -5:00) Eastern Time (US & Canada)' }
    ] }
  ];

  const { plan } = await buildFieldFillPlan(liveFields, config, { enabled: true, provider: 'builtin' });
  const byKey = new Map(plan.map(p => [p.key, p]));

  assert.equal(byKey.get('w1')?.value, 'luilopez5959');
  assert.equal(byKey.get('w2')?.value, 'WoodworkPass!123');
  assert.equal(byKey.get('w3')?.value, 'WoodworkPass!123');
  assert.equal(byKey.get('w4')?.value, 'ngajduk902@gmail.com');
  assert.equal(byKey.get('w5')?.value, 'ngajduk902@gmail.com');
  assert.equal(byKey.has('w6'), false); // Random Question anti-bot MUST be skipped
  assert.equal(byKey.get('w7')?.value, 'King Country');
  assert.equal(byKey.get('w8')?.value, '10');
  assert.equal(byKey.get('w9')?.value, '15');
  assert.equal(byKey.get('w10')?.value, '1989');
  assert.equal(byKey.get('w11')?.value, '-8'); // Matches (GMT -8:00) Pacific Time for America/Los_Angeles
});

test('CamoufoxManager auto-fills when page navigates from Step 1 (0 fields) to Step 2 registration form', async () => {
  const { CamoufoxManager } = require('../src/camoufox.cjs');
  let loadListener;
  let step = 1;
  let fillCalls = 0;

  const manager = new CamoufoxManager({
    resolveRoute: async () => ({ profileId: 'gw', name: 'Gateway Proxy', scheme: 'socks5', ip: '157.254.233.167', proxy: { server: 'socks5://1.2.3.4:1080' } }),
    fillPage: async () => {
      fillCalls++;
      if (step === 1) return { filledCount: 0, configCount: 0, aiCount: 0 };
      return { filledCount: 9, configCount: 8, aiCount: 1 };
    },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        newPage: async () => ({
          isClosed: () => false,
          once: () => {},
          on: (event, fn) => { if (event === 'load') loadListener = fn; },
          goto: async () => {}
        }),
        contexts: () => [{ pages: () => [{}] }],
        close: async () => {}
      })
    })
  });

  const s1 = await manager.start({
    id: 'cfg-2', sequenceNumber: 2, name: 'woodwork', status: 'not_started', targetUrl: 'https://www.woodworkforums.com/register.php'
  });
  assert.equal(fillCalls, 1);
  assert.match(s1.message, /Waiting for registration form/);

  // Simulate user passing Step 1 -> Step 2 loads
  step = 2;
  loadListener();
  await new Promise(resolve => setTimeout(resolve, 30));

  assert.equal(fillCalls, 2);
  assert.match(manager.getState().message, /Filled 9 fields \(8 config \+ 1 AI\)/);

  // Manual fillNow also triggers autofill
  await manager.fillNow();
  assert.equal(fillCalls, 3);
  await manager.stop();
});

test('contextual AI reads descriptions, Required sections (without HTML5 required), and site topic to fill extra forum fields logically', async () => {
  const config = {
    primaryEmail: 'maker@example.com',
    username: 'wood_maker',
    password: 'SecretPassword!1',
    targetUrl: 'https://www.woodworkforums.com/register.php',
    dob: { day: 15, month: 10, year: 1989 },
    location: 'King Country',
    timezone: 'America/Los_Angeles'
  };

  // Notice required: false on all fields — just like classic vBulletin!
  const liveFields = [
    { key: 'a1', tag: 'input', type: 'text', name: 'userfield[field2]', label: '', description: 'Where you live', inRequiredSection: true, inRegistrationForm: true, required: false },
    { key: 'a2', tag: 'input', type: 'text', name: 'userfield[field5]', label: 'Woodworking Experience', description: 'Tell us your skill level', inRequiredSection: true, inRegistrationForm: true, required: false },
    { key: 'a3', tag: 'textarea', type: 'textarea', name: 'userfield[field6]', label: 'Why are you joining?', description: '', inRequiredSection: false, inRegistrationForm: true, required: false },
    { key: 'a4', tag: 'input', type: 'text', name: 'userfield[field7]', label: 'How many years have you been building?', description: '', inRequiredSection: false, inRegistrationForm: true, required: false },
    { key: 'a5', tag: 'input', type: 'text', name: 'userfield[field8]', label: 'Workshop Size', description: '', inRequiredSection: false, inRegistrationForm: true, required: false },
    { key: 'a6', tag: 'input', type: 'text', name: 'userfield[field9]', label: 'Favorite Tools', description: '', inRequiredSection: false, inRegistrationForm: true, required: false },
    { key: 'a7', tag: 'select', type: 'select', name: 'userfield[field10]', label: 'Member Category', inRequiredSection: true, inRegistrationForm: true, hasEmptySelection: true, required: false, options: [{ value: '', label: 'Select...' }, { value: 'hobby', label: 'Hobbyist' }] },
    { key: 'a8', tag: 'input', type: 'text', name: 'humanverify[input]', label: 'Random Question', description: 'Please spell the last word in reverse.. renrutdoow', inRequiredSection: true, inRegistrationForm: true, required: false }
  ];

  const { plan } = await buildFieldFillPlan(liveFields, config, { enabled: true, provider: 'builtin' }, { pageTitle: 'Register at Woodwork Forums' });
  const byKey = new Map(plan.map(p => [p.key, p]));

  assert.equal(byKey.get('a1')?.value, 'King Country');
  assert.ok(byKey.get('a2')?.value && byKey.get('a2').value.length > 5);
  assert.ok(byKey.get('a3')?.value && byKey.get('a3').value.length > 5);
  assert.equal(byKey.get('a4')?.value, '3');
  assert.equal(byKey.get('a5')?.value, 'Medium');
  assert.ok(byKey.get('a6')?.value && byKey.get('a6').value.length > 5);
  assert.equal(byKey.get('a7')?.value, 'hobby');
  assert.equal(byKey.has('a8'), false); // Anti-bot Random Question skipped
});

test('Gemini API provider fills unknown extra form fields using Gemini JSON output while keeping passwords and anti-bot fields excluded', async () => {
  const config = {
    primaryEmail: 'user@example.com',
    username: 'maker_99',
    password: 'TOP_SECRET_PASSWORD_123',
    targetUrl: 'https://forum.example.com/register',
    location: 'King Country',
    timezone: 'America/Los_Angeles'
  };
  const liveFields = [
    { key: 'g1', tag: 'input', type: 'password', name: 'password', label: 'Password', required: true },
    { key: 'g2', tag: 'input', type: 'text', name: 'zip', label: 'ZIP Code', description: '5 digit postal code', required: false },
    { key: 'g3', tag: 'input', type: 'text', name: 'workshop', label: 'Primary Craft', description: 'What do you build?', required: false },
    { key: 'g4', tag: 'input', type: 'text', name: 'humanverify[input]', label: 'Random Question', description: 'Please spell the next word > krowdoow < in reverse.', required: true }
  ];

  let requestedUrl = '';
  let requestedBody = '';
  const mockFetch = async (url, init) => {
    requestedUrl = url;
    requestedBody = init.body;
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{ text: JSON.stringify({ fields: { g2: '98101', g3: 'Custom oak bookshelves and small cabinets' } }) }]
          }
        }]
      })
    };
  };

  const res = await buildFieldFillPlan(
    liveFields,
    config,
    { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'AIzaTestKey' },
    { fetchFn: mockFetch, pageTitle: 'Register at Forum' }
  );

  assert.match(requestedUrl, /models\/gemini-2\.5-flash:generateContent\?key=AIzaTestKey/);
  assert.equal(requestedBody.includes('TOP_SECRET_PASSWORD_123'), false);
  assert.equal(requestedBody.includes('krowdoow'), false);
  assert.equal(res.aiProviderUsed, 'gemini:gemini-2.5-flash');

  const byKey = new Map(res.plan.map(p => [p.key, p]));
  assert.equal(byKey.get('g1')?.value, 'TOP_SECRET_PASSWORD_123');
  assert.equal(byKey.get('g2')?.value, '98101');
  assert.equal(byKey.get('g2')?.source, 'ai-llm');
  assert.equal(byKey.get('g3')?.value, 'Custom oak bookshelves and small cabinets');
  assert.equal(byKey.has('g4'), false);
});

test('classifyRegistrationResponse classifies redirect/popup/page outcomes via Gemini API and heuristic fallback', async () => {
  // 1. Gemini classifies email verification response
  const mockGemini = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{ text: JSON.stringify({ status: 'waiting_for_verification', reason: 'Confirmation email sent to inbox.' }) }]
        }
      }]
    })
  });
  const r1 = await classifyRegistrationResponse(
    {
      initialUrl: 'https://forum.example/register.php',
      url: 'https://forum.example/register.php?do=addmember',
      redirected: true,
      title: 'Thank you for registering',
      dialogs: [],
      notices: ['Please check your email to activate your account.'],
      bodyText: 'Thank you for registering! Please check your email for an activation link.'
    },
    { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'AIzaKey' },
    { fetchFn: mockGemini }
  );
  assert.equal(r1.status, 'waiting_for_verification');
  assert.equal(r1.reason, 'Confirmation email sent to inbox.');
  assert.equal(r1.source, 'gemini:gemini-2.5-flash');

  // 2. Heuristic fallback classifies blocked, to_be_approved, waiting_for_verification, finished, and needs_attention
  assert.equal(classifyResponseHeuristic({ bodyText: 'Your registration was rejected by StopForumSpam.' }).status, 'blocked');
  assert.equal(classifyResponseHeuristic({ bodyText: 'Thank you for registering! Your account is awaiting moderation approval.' }).status, 'to_be_approved');
  assert.equal(classifyResponseHeuristic({ bodyText: 'Your account is being reviewed by moderators or administrators.' }).status, 'to_be_approved');
  assert.equal(classifyResponseHeuristic({ bodyText: 'Please check your email for a confirmation link to activate your account.' }).status, 'waiting_for_verification');
  assert.equal(classifyResponseHeuristic({ bodyText: 'Welcome! You are now logged in and registration is complete.' }).status, 'finished');
  assert.equal(classifyResponseHeuristic({ bodyText: 'That username is already taken. Please enter another.' }).status, 'needs_attention');
});

test('CamoufoxManager auto-submits when no CAPTCHA gate exists and pauses/classifies after manual submit when CAPTCHA is present', async () => {
  const { CamoufoxManager } = require('../src/camoufox.cjs');
  const outcomes = [];

  // Case A: No CAPTCHA -> auto-submit & classify immediately
  const m1 = new CamoufoxManager({
    resolveRoute: async () => ({ profileId: 'gw', name: 'Gateway Proxy', scheme: 'socks5', ip: '1.2.3.4', proxy: { server: 'socks5://1.2.3.4:1080' } }),
    fillPage: async () => ({ filledCount: 6, configCount: 5, aiCount: 1 }),
    submitAndClassify: async () => ({
      clicked: true,
      outcome: { status: 'waiting_for_verification', reason: 'Activation link emailed.', source: 'gemini:gemini-2.5-flash' }
    }),
    onOutcome: async (id, status, result) => { outcomes.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        newPage: async () => ({ isClosed: () => false, once: () => {}, on: () => {}, goto: async () => {}, url: () => 'https://a.example/register' }),
        contexts: () => [{ pages: () => [{}] }],
        close: async () => {}
      })
    })
  });
  await m1.start({ id: 'cfg-a', sequenceNumber: 1, name: 'Site A', status: 'not_started', targetUrl: 'https://a.example/register' });
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].status, 'waiting_for_verification');
  await m1.stop();

  // Case B: CAPTCHA detected -> pauses without submitting, then classifies after user submits (page 'load')
  let loadCb;
  const m2 = new CamoufoxManager({
    resolveRoute: async () => ({ profileId: 'gw', name: 'Gateway Proxy', scheme: 'socks5', ip: '1.2.3.4', proxy: { server: 'socks5://1.2.3.4:1080' } }),
    fillPage: async () => ({ filledCount: 5, configCount: 5, aiCount: 0 }),
    submitAndClassify: async () => ({ pausedForAntiBot: true, reason: 'Human verification field requires manual input' }),
    classifyPage: async () => ({ status: 'finished', reason: 'Account created and logged in.', source: 'gemini:gemini-2.5-flash' }),
    onOutcome: async (id, status, result) => { outcomes.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        newPage: async () => ({
          isClosed: () => false,
          once: () => {},
          on: (evt, fn) => { if (evt === 'load') loadCb = fn; },
          goto: async () => {},
          url: () => 'https://b.example/register'
        }),
        contexts: () => [{ pages: () => [{}] }],
        close: async () => {}
      })
    })
  });
  await m2.start({ id: 'cfg-b', sequenceNumber: 2, name: 'Site B', status: 'not_started', targetUrl: 'https://b.example/register' });
  assert.equal(outcomes.length, 1); // Did NOT auto-submit while CAPTCHA was present
  assert.match(m2.getState().message, /Human verification/);

  // User completes verification & clicks Register -> page loads -> Gemini classifies outcome!
  loadCb();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[1].id, 'cfg-b');
  assert.equal(outcomes[1].status, 'finished');
  await m2.stop();
});

test('autofillPage retries obstructed password inputs with force/native setter and supports passwordsOnly restore', async () => {
  const events = [];
  const domValues = { f0_1: '', f0_2: '' };

  const mockPage = {
    waitForTimeout: async () => {},
    evaluate: async () => ({
      pageTitle: 'Register',
      fields: [
        { key: 'f0_1', tag: 'input', type: 'password', name: 'password', id: 'password', label: 'Password', required: true, options: [] },
        { key: 'f0_2', tag: 'input', type: 'password', name: 'passwordconfirm', id: 'passwordconfirm', label: 'Confirm Password', required: true, options: [] },
        { key: 'f0_3', tag: 'input', type: 'text', name: 'city', id: 'city', label: 'City', required: false, options: [] }
      ]
    }),
    locator: sel => {
      const key = /"([^"]+)"/.exec(sel)?.[1] || '';
      return {
        fill: async (val, opts = {}) => {
          events.push({ key, op: opts.force ? 'fill-force' : 'fill', len: val.length });
          if (key === 'f0_1' && !opts.force) {
            throw Error('Element is obscured by password strength tooltip');
          }
          if (key === 'f0_2') {
            throw Error('Pointer intercepted');
          }
          domValues[key] = val;
        },
        evaluate: async (fn, arg) => {
          if (arg !== undefined) {
            events.push({ key, op: 'dom-setter', len: String(arg).length });
            domValues[key] = String(arg);
            return true;
          }
          return domValues[key] || '';
        }
      };
    }
  };

  const res = await autofillPage(
    mockPage,
    { primaryEmail: 'a@b.com', username: 'u', password: 'SecretPassword!9', location: 'NYC', timezone: 'America/New_York' },
    { enabled: true, provider: 'builtin' },
    { passwordsOnly: true }
  );

  assert.equal(res.filledCount, 2);
  assert.equal(res.configCount, 2);
  assert.equal(res.aiCount, 0);
  assert.equal(domValues.f0_1, 'SecretPassword!9');
  assert.equal(domValues.f0_2, 'SecretPassword!9');
  assert.ok(events.some(e => e.key === 'f0_1' && e.op === 'fill-force'));
  assert.ok(events.some(e => e.key === 'f0_2' && e.op === 'dom-setter'));

  // Missing saved password surfaces a clear warning instead of failing silently
  const missingPw = await buildFieldFillPlan(
    [{ key: 'p1', tag: 'input', type: 'password', name: 'password', label: 'Password', required: true }],
    { primaryEmail: 'a@b.com', username: 'u', password: '' },
    { enabled: true, provider: 'builtin' }
  );
  assert.equal(missingPw.plan.length, 0);
  assert.match(missingPw.aiWarning, /no password saved/i);
});

test('buildFieldFillPlan uses secondary email, username, and password when credentialMode is secondary without leaking passwords to LLM', async () => {
  const config = {
    primaryEmail: 'primary@example.com',
    secondaryEmail: 'backup@example.com',
    username: 'primary_user',
    secondaryUsername: 'backup_user',
    password: 'PrimaryPassword!1',
    secondaryPassword: 'SecondaryPassword!2',
    location: 'King Country',
    timezone: 'America/Los_Angeles'
  };
  const liveFields = [
    { key: 'e1', tag: 'input', type: 'email', name: 'email', label: 'Email', required: true },
    { key: 'e2', tag: 'input', type: 'email', name: 'emailconfirm', label: 'Confirm Email', required: true },
    { key: 'u1', tag: 'input', type: 'text', name: 'username', label: 'Username', required: true },
    { key: 'p1', tag: 'input', type: 'password', name: 'password', label: 'Password', required: true },
    { key: 'p2', tag: 'input', type: 'password', name: 'passwordconfirm', label: 'Confirm Password', required: true },
    { key: 'c1', tag: 'input', type: 'text', name: 'city', label: 'City', required: false }
  ];

  let sentBody = '';
  const mockFetch = async (_url, init) => {
    sentBody = init.body;
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ fields: { c1: 'Seattle' } }) } }]
      })
    };
  };

  const res = await buildFieldFillPlan(
    liveFields,
    config,
    { enabled: true, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: '' },
    { fetchFn: mockFetch, credentialMode: 'secondary' }
  );
  const byKey = new Map(res.plan.map(p => [p.key, p]));

  assert.equal(byKey.get('e1')?.value, 'backup@example.com');
  assert.equal(byKey.get('e2')?.value, 'backup@example.com');
  assert.equal(byKey.get('u1')?.value, 'backup_user');
  assert.equal(byKey.get('p1')?.value, 'SecondaryPassword!2');
  assert.equal(byKey.get('p2')?.value, 'SecondaryPassword!2');
  assert.equal(sentBody.includes('PrimaryPassword!1'), false);
  assert.equal(sentBody.includes('SecondaryPassword!2'), false);

  // If secondaryPassword or secondaryUsername is blank, falls back to primary password/username while still using secondaryEmail
  const partial = await buildFieldFillPlan(
    liveFields,
    { ...config, secondaryUsername: '', secondaryPassword: '' },
    { enabled: true, provider: 'builtin' },
    { credentialMode: 'secondary' }
  );
  const partialMap = new Map(partial.plan.map(p => [p.key, p]));
  assert.equal(partialMap.get('e1')?.value, 'backup@example.com');
  assert.equal(partialMap.get('u1')?.value, 'primary_user');
  assert.equal(partialMap.get('p1')?.value, 'PrimaryPassword!1');
});

test('CamoufoxManager rotates Gateway -> VPS -> Direct -> Secondary on Direct before marking blocked', async () => {
  const { CamoufoxManager, resolveConfigRoute } = require('../src/camoufox.cjs');

  const profiles = {
    gw: { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21232, username: 'u1', password: 'p1' },
    vps: { id: 'vps', name: 'VPS Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21231, username: 'u2', password: 'p2' },
    dir: { id: 'dir', name: 'Pay Gorn', scheme: 'direct' }
  };
  const routeDeps = {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async url => ({ ip: url.endsWith(':21232') ? '198.51.100.1' : '198.51.100.2' })
  };

  const woodworkConfig = {
    id: 'cfg-woodwork',
    sequenceNumber: 2,
    name: 'woodwork',
    status: 'not_started',
    primaryEmail: 'ngajduk902@gmail.com',
    secondaryEmail: 'backup902@gmail.com',
    username: 'luilopez5959',
    secondaryUsername: 'luilopez_alt',
    hasPassword: true,
    hasSecondaryPassword: true,
    targetUrl: 'https://www.woodworkforums.com/register.php',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' },
      { profileId: 'dir', profileName: 'Pay Gorn' }
    ]
  };

  // Case 1: Blocked on #1 Gateway, #2 VPS, #3 Direct (primary), then SUCCEEDS on #4 Direct (secondary)
  const attempts1 = [];
  const outcomes1 = [];
  const m1 = new CamoufoxManager({
    resolveRoute: (cfg, onProgress, opts) => resolveConfigRoute(cfg, routeDeps, onProgress, opts),
    fillPage: async (_page, _cfg, opts) => {
      attempts1[attempts1.length - 1].credentialMode = opts.credentialMode;
      return { filledCount: 8, configCount: 7, aiCount: 1 };
    },
    submitAndClassify: async () => {
      const current = attempts1[attempts1.length - 1];
      if (attempts1.length <= 3) {
        return {
          clicked: true,
          outcome: { status: 'blocked', reason: `Registration denied on attempt ${attempts1.length}` }
        };
      }
      return {
        clicked: true,
        outcome: { status: 'waiting_for_verification', reason: `Activation email sent (${current.credentialMode})` }
      };
    },
    onOutcome: async (id, status, result) => { outcomes1.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async opts => {
        attempts1.push({ proxy: opts.proxy?.server ?? 'direct', credentialMode: null });
        return {
          isConnected: () => true,
          once: () => {},
          newPage: async () => ({ isClosed: () => false, once: () => {}, on: () => {}, goto: async () => {}, url: () => woodworkConfig.targetUrl }),
          contexts: () => [{ pages: () => [{}] }],
          close: async () => {}
        };
      }
    })
  });

  await m1.start(woodworkConfig);
  assert.deepEqual(attempts1, [
    { proxy: 'socks5://192.255.160.240:21232', credentialMode: 'primary' },
    { proxy: 'socks5://192.255.160.240:21231', credentialMode: 'primary' },
    { proxy: 'direct', credentialMode: 'primary' },
    { proxy: 'direct', credentialMode: 'secondary' }
  ]);
  assert.equal(outcomes1.length, 1);
  assert.equal(outcomes1[0].status, 'waiting_for_verification');
  assert.equal(outcomes1[0].result.credentialMode, 'secondary');
  assert.equal(outcomes1[0].result.attempts.length, 3);
  await m1.stop();

  // Case 2: Blocked on ALL 4 attempts (Gateway, VPS, Direct primary, AND Direct secondary) -> marks BLOCKED only at the end
  const attempts2 = [];
  const outcomes2 = [];
  const m2 = new CamoufoxManager({
    resolveRoute: (cfg, onProgress, opts) => resolveConfigRoute(cfg, routeDeps, onProgress, opts),
    fillPage: async (_page, _cfg, opts) => {
      attempts2[attempts2.length - 1].credentialMode = opts.credentialMode;
      return { filledCount: 8, configCount: 7, aiCount: 1 };
    },
    submitAndClassify: async () => ({
      clicked: true,
      outcome: { status: 'blocked', reason: 'Registration denied due to active policy against spammers.' }
    }),
    onOutcome: async (id, status, result) => { outcomes2.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async opts => {
        attempts2.push({ proxy: opts.proxy?.server ?? 'direct', credentialMode: null });
        return {
          isConnected: () => true,
          once: () => {},
          newPage: async () => ({ isClosed: () => false, once: () => {}, on: () => {}, goto: async () => {}, url: () => woodworkConfig.targetUrl }),
          contexts: () => [{ pages: () => [{}] }],
          close: async () => {}
        };
      }
    })
  });

  await m2.start(woodworkConfig);
  assert.deepEqual(attempts2, [
    { proxy: 'socks5://192.255.160.240:21232', credentialMode: 'primary' },
    { proxy: 'socks5://192.255.160.240:21231', credentialMode: 'primary' },
    { proxy: 'direct', credentialMode: 'primary' },
    { proxy: 'direct', credentialMode: 'secondary' }
  ]);
  assert.equal(outcomes2.length, 1);
  assert.equal(outcomes2[0].status, 'blocked');
  assert.equal(outcomes2[0].result.attempts.length, 4);
  assert.match(outcomes2[0].result.reason, /Tried:.*Gateway Proxy.*VPS Proxy.*Pay Gorn.*\[Secondary\]/);
  await m2.stop();

  // Case 3: Config WITHOUT secondary credentials stops after #3 Direct and marks BLOCKED (no duplicate Direct retry)
  const attempts3 = [];
  const outcomes3 = [];
  const noSecondaryConfig = {
    ...woodworkConfig,
    id: 'cfg-primary-only',
    secondaryEmail: '',
    secondaryUsername: '',
    hasSecondaryPassword: false
  };
  const m3 = new CamoufoxManager({
    resolveRoute: (cfg, onProgress, opts) => resolveConfigRoute(cfg, routeDeps, onProgress, opts),
    fillPage: async (_page, _cfg, opts) => {
      attempts3[attempts3.length - 1].credentialMode = opts.credentialMode;
      return { filledCount: 5, configCount: 5, aiCount: 0 };
    },
    submitAndClassify: async () => ({
      clicked: true,
      outcome: { status: 'blocked', reason: 'Spam policy block' }
    }),
    onOutcome: async (id, status, result) => { outcomes3.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async opts => {
        attempts3.push({ proxy: opts.proxy?.server ?? 'direct', credentialMode: null });
        return {
          isConnected: () => true,
          once: () => {},
          newPage: async () => ({ isClosed: () => false, once: () => {}, on: () => {}, goto: async () => {}, url: () => woodworkConfig.targetUrl }),
          contexts: () => [{ pages: () => [{}] }],
          close: async () => {}
        };
      }
    })
  });

  await m3.start(noSecondaryConfig);
  assert.equal(attempts3.length, 3);
  assert.equal(outcomes3.length, 1);
  assert.equal(outcomes3[0].status, 'blocked');
  await m3.stop();
});

test('CamoufoxManager waits through Cloudflare 403 check and only rotates after post-registration blocked response', async () => {
  const { CamoufoxManager, resolveConfigRoute } = require('../src/camoufox.cjs');

  const profiles = {
    gw: { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21232, username: 'u1', password: 'p1' },
    vps: { id: 'vps', name: 'VPS Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21231, username: 'u2', password: 'p2' },
    dir: { id: 'dir', name: 'Pay Gorn', scheme: 'direct' }
  };
  const routeDeps = {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async () => ({ ip: '198.51.100.5' })
  };
  const config = {
    id: 'cfg-manual',
    sequenceNumber: 1,
    name: 'woodwork',
    status: 'not_started',
    primaryEmail: 'a@example.com',
    secondaryEmail: 'b@example.com',
    username: 'user_a',
    hasPassword: true,
    targetUrl: 'https://www.woodworkforums.com/register.php',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' },
      { profileId: 'dir', profileName: 'Pay Gorn' }
    ]
  };

  const loadListeners = [];
  const attempts = [];
  const outcomes = [];
  let cloudflarePassed = false;

  const manager = new CamoufoxManager({
    resolveRoute: (cfg, onProgress, opts) => resolveConfigRoute(cfg, routeDeps, onProgress, opts),
    fillPage: async (_page, _cfg, opts) => {
      const idx = attempts.length;
      attempts[idx - 1].credentialMode = opts.credentialMode;
      // On attempt #1 before Cloudflare passes, 0 fields are visible (Cloudflare 403 challenge!)
      if (idx === 1 && !cloudflarePassed) return { filledCount: 0, configCount: 0, aiCount: 0 };
      attempts[idx - 1].filled = true;
      return { filledCount: 6, configCount: 6, aiCount: 0 };
    },
    submitAndClassify: async () => ({
      pausedForAntiBot: true,
      reason: 'Human verification field requires manual input'
    }),
    classifyPage: async () => {
      const idx = attempts.length;
      if (idx <= 3) {
        return { status: 'blocked', reason: `Registration denied on attempt ${idx}` };
      }
      return { status: 'finished', reason: 'Account created!' };
    },
    onOutcome: async (id, status, result) => { outcomes.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async opts => {
        attempts.push({ proxy: opts.proxy?.server ?? 'direct', credentialMode: null, filled: false });
        return {
          isConnected: () => true,
          once: () => {},
          newPage: async () => ({
            isClosed: () => false,
            once: () => {},
            on: (evt, fn) => { if (evt === 'load') loadListeners.push(fn); },
            goto: async () => ({ status: () => 403 }),
            url: () => config.targetUrl
          }),
          contexts: () => [{ pages: () => [{}] }],
          close: async () => {}
        };
      }
    })
  });

  // Start -> hits Cloudflare 403 with 0 fields: MUST stay open on #1 Gateway and NOT rotate!
  await manager.start(config);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].proxy, 'socks5://192.255.160.240:21232');
  assert.equal(attempts[0].filled, false);
  assert.equal(outcomes.length, 0);

  // Cloudflare finishes and redirects to registration form -> page 'load' fills form & pauses for CAPTCHA
  cloudflarePassed = true;
  loadListeners[0]();
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].filled, true);
  assert.equal(outcomes.length, 0);

  // User solves CAPTCHA & submits on #1 Gateway -> post-registration response is blocked -> rotates to #2 VPS!
  loadListeners[0]();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].proxy, 'socks5://192.255.160.240:21231');
  assert.equal(attempts[1].credentialMode, 'primary');
  assert.equal(attempts[1].filled, true);
  assert.equal(outcomes.length, 0);

  // User submits on #2 VPS -> post-registration response is blocked -> rotates to #3 Direct (primary)!
  loadListeners[loadListeners.length - 1]();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(attempts.length, 3);
  assert.equal(attempts[2].proxy, 'direct');
  assert.equal(attempts[2].credentialMode, 'primary');
  assert.equal(attempts[2].filled, true);
  assert.equal(outcomes.length, 0);

  // User submits on #3 Direct (primary) -> post-registration response is blocked -> rotates to #4 Direct (secondary)!
  loadListeners[loadListeners.length - 1]();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(attempts.length, 4);
  assert.equal(attempts[3].proxy, 'direct');
  assert.equal(attempts[3].credentialMode, 'secondary');
  assert.equal(attempts[3].filled, true);
  assert.equal(outcomes.length, 0);

  // User submits on #4 Direct (secondary) -> succeeds!
  loadListeners[loadListeners.length - 1]();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].status, 'finished');
  assert.equal(outcomes[0].result.credentialMode, 'secondary');
  await manager.stop();
});

test('findUnfilledFormFields blocks submission whenever any visible form field remains empty and autofillPage runs pass-2 catchup on live frames', async () => {
  // 1. findUnfilledFormFields reports empty fields across non-captcha frames and ignores captcha frames
  const mockPageWithEmpty = {
    frames: () => [
      {
        url: () => 'https://challenges.cloudflare.com/turnstile/v0/frame',
        evaluate: async () => [{ tag: 'input', type: 'text', name: 'cf_ignored', label: 'Ignored' }]
      },
      {
        url: () => 'https://forum.example/register.php',
        evaluate: async () => [{ tag: 'input', type: 'text', name: 'location', label: 'Location' }]
      }
    ]
  };
  const missing = await findUnfilledFormFields(mockPageWithEmpty);
  assert.deepEqual(missing, [{ tag: 'input', type: 'text', name: 'location', label: 'Location' }]);

  // 2. autofillPage performs a 2nd pass on live pages to fill fields that appeared late or were cleared after pass 1
  let passCalls = 0;
  const filledKeys = [];
  const livePage = {
    waitForTimeout: async () => {},
    frames: () => [{
      url: () => 'https://forum.example/register.php',
      evaluate: async () => {
        passCalls++;
        if (passCalls === 1) {
          return {
            pageTitle: 'Register',
            fields: [
              { key: 'f0_0_1', tag: 'input', type: 'email', name: 'email', label: 'Email', required: true, options: [] }
            ]
          };
        }
        // Pass 2 sees a dynamically revealed / previously empty field
        return {
          pageTitle: 'Register',
          fields: [
            { key: 'f1_0_1', tag: 'input', type: 'text', name: 'city', label: 'City', required: false, options: [] }
          ]
        };
      },
      locator: sel => ({
        fill: async val => { filledKeys.push({ sel, val }); }
      })
    }]
  };

  const summary = await autofillPage(
    livePage,
    { primaryEmail: 'a@b.com', username: 'u', location: 'NYC', timezone: 'America/New_York' },
    { enabled: true, provider: 'builtin' }
  );
  assert.equal(passCalls, 2);
  assert.equal(summary.filledCount, 2);
  assert.deepEqual(filledKeys, [
    { sel: '[data-pd-fill-key="f0_0_1"]', val: 'a@b.com' },
    { sel: '[data-pd-fill-key="f1_0_1"]', val: 'New York' }
  ]);
});

test('CamoufoxManager auto-retries needs_attention 2x, then pauses cleanly and resumes full submit+rotation on Continue or Fill fields', async () => {
  const { CamoufoxManager, resolveConfigRoute } = require('../src/camoufox.cjs');

  const profiles = {
    gw: { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21232, username: 'u1', password: 'p1' },
    vps: { id: 'vps', name: 'VPS Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21231, username: 'u2', password: 'p2' },
    dir: { id: 'dir', name: 'Pay Gorn', scheme: 'direct' }
  };
  const routeDeps = {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async () => ({ ip: '198.51.100.7' })
  };
  const config = {
    id: 'cfg-retry',
    sequenceNumber: 2,
    name: 'woodwork',
    status: 'not_started',
    primaryEmail: 'a@example.com',
    secondaryEmail: 'b@example.com',
    username: 'user_a',
    hasPassword: true,
    targetUrl: 'https://www.woodworkforums.com/register.php',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' },
      { profileId: 'dir', profileName: 'Pay Gorn' }
    ]
  };

  let submitCalls = 0;
  let fullFillCalls = 0;
  const launchedRoutes = [];
  const outcomes = [];

  const manager = new CamoufoxManager({
    resolveRoute: (cfg, onProgress, opts) => resolveConfigRoute(cfg, routeDeps, onProgress, opts),
    fillPage: async (_page, _cfg, opts) => {
      if (!opts.passwordsOnly) fullFillCalls++;
      // On Continue after manual fix, simulate 0 remaining empty fields!
      if (submitCalls >= 3 && launchedRoutes.length === 1) {
        return { filledCount: 0, configCount: 0, aiCount: 0 };
      }
      return { filledCount: 2, configCount: 0, aiCount: 2 };
    },
    submitAndClassify: async () => {
      submitCalls++;
      // Initial submit + 2 auto-retries all return needs_attention (3 total submits)
      if (submitCalls <= 3) {
        return { clicked: true, outcome: { status: 'needs_attention', reason: 'Missing custom answer' } };
      }
      // After user clicks Continue on #1 Gateway -> returns blocked -> MUST rotate to #2 VPS!
      if (launchedRoutes.length === 1) {
        return { clicked: true, outcome: { status: 'blocked', reason: 'Gateway IP blocked' } };
      }
      // On #2 VPS -> succeeds!
      return { clicked: true, outcome: { status: 'finished', reason: 'Registered via VPS!' } };
    },
    onOutcome: async (id, status, result) => { outcomes.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async opts => {
        launchedRoutes.push(opts.proxy?.server ?? 'direct');
        return {
          isConnected: () => true,
          once: () => {},
          newPage: async () => ({
            isClosed: () => false,
            once: () => {},
            on: () => {},
            goto: async () => {},
            url: () => config.targetUrl
          }),
          contexts: () => [{ pages: () => [{}] }],
          close: async () => {}
        };
      }
    })
  });

  // Start -> initial submit + 2 auto-retries = 3 full fills & 3 submits -> pauses with needsAttention: true!
  const s1 = await manager.start(config);
  assert.equal(fullFillCalls, 3);
  assert.equal(submitCalls, 3);
  assert.equal(s1.needsAttention, true);
  assert.match(s1.message, /manual work needed after 2 auto-retries/i);
  assert.equal(launchedRoutes.length, 1);
  assert.equal(outcomes.length, 0);

  // User fixes the field manually and clicks Continue -> submits even with 0 newly filled fields,
  // gets blocked on Gateway -> automatically rotates to #2 VPS -> registers & finishes!
  await manager.continueRun();
  await new Promise(resolve => setTimeout(resolve, 60));

  assert.deepEqual(launchedRoutes, [
    'socks5://192.255.160.240:21232',
    'socks5://192.255.160.240:21231'
  ]);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].status, 'finished');
  assert.match(outcomes[0].result.reason, /VPS/);
  await manager.stop();
});

test('buildFieldFillPlan matches LLM responses by key, name, id, or {value} wrapper without falling back to hardcoded site topics', async () => {
  const config = {
    primaryEmail: 'user@example.com',
    username: 'user_99',
    password: 'SecretPassword!1',
    targetUrl: 'https://any-forum.example/register',
    location: 'Austin, TX',
    timezone: 'America/Chicago'
  };
  const liveFields = [
    { key: 'f0_0_1', tag: 'input', type: 'text', name: 'userfield[field5]', id: 'cfield_5', label: 'Favorite Topic', rowContext: 'Favorite Topic: Tell us what you enjoy discussing', required: false },
    { key: 'f0_0_2', tag: 'input', type: 'text', name: 'userfield[field6]', id: 'cfield_6', label: 'Workshop Gear', required: false },
    { key: 'f0_0_3', tag: 'input', type: 'text', name: 'custom_q', id: 'custom_q_id', label: 'How did you start?', required: false }
  ];

  // Simulate LLM returning one key by exact key, one by field name, and one by field id wrapped in {value}
  const mockGemini = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              fields: {
                f0_0_1: 'Astronomy and backyard telescopes',
                'userfield[field6]': '8-inch Dobsonian reflector',
                custom_q_id: { value: 'Started stargazing a few years ago' }
              }
            })
          }]
        }
      }]
    })
  });

  const res = await buildFieldFillPlan(
    liveFields,
    config,
    { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'AIzaTest' },
    { fetchFn: mockGemini, pageTitle: 'Register at Stargazers Forum' }
  );

  const byKey = new Map(res.plan.map(p => [p.key, p]));
  assert.equal(byKey.get('f0_0_1')?.value, 'Astronomy and backyard telescopes');
  assert.equal(byKey.get('f0_0_1')?.source, 'ai-llm');
  assert.equal(byKey.get('f0_0_2')?.value, '8-inch Dobsonian reflector');
  assert.equal(byKey.get('f0_0_2')?.source, 'ai-llm');
  assert.equal(byKey.get('f0_0_3')?.value, 'Started stargazing a few years ago');
  assert.equal(byKey.get('f0_0_3')?.source, 'ai-llm');
});

test('classifyRegistrationResponse never misclassifies blocked/redirected forum pages as finished', async () => {
  // 1. Redirected vBulletin page with "Welcome to ..." header + "Registration denied due to active policy against spammers."
  const blockedSnapshot = {
    initialUrl: 'https://www.woodworkforums.com/register.php',
    url: 'https://www.woodworkforums.com/register.php?do=addmember',
    redirected: true,
    title: 'vBulletin Message',
    dialogs: [],
    notices: ['vBulletin Message', 'Registration denied due to active policy against spammers.'],
    stillHasRegForm: false,
    bodyText: 'Welcome to Woodwork Forums! vBulletin Message: Registration denied due to active policy against spammers.'
  };

  // Heuristic classifies as blocked with exact reason snippet
  const h = classifyResponseHeuristic(blockedSnapshot);
  assert.equal(h.status, 'blocked');
  assert.match(h.reason, /Registration denied/i);

  // Even if LLM mistakenly responds "finished", hard blocked-guard overrides to "blocked"!
  const badGemini = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{ text: JSON.stringify({ status: 'finished', reason: 'Redirected to addmember page' }) }]
        }
      }]
    })
  });
  const guarded = await classifyRegistrationResponse(
    blockedSnapshot,
    { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'AIzaTest' },
    { fetchFn: badGemini }
  );
  assert.equal(guarded.status, 'blocked');
  assert.match(guarded.reason, /Registration denied/i);

  // 2. Ambiguous redirect without explicit success confirmation MUST NOT default to finished
  const ambiguousRedirect = classifyResponseHeuristic({
    initialUrl: 'https://forum.example/register.php',
    url: 'https://forum.example/register.php?do=addmember',
    redirected: true,
    title: 'Forum Message',
    notices: ['Welcome to Forum!'],
    stillHasRegForm: false,
    bodyText: 'Welcome to Forum! Please contact support.'
  });
  assert.equal(ambiguousRedirect.status, 'needs_attention');
});

test('generateUsBioWithAi generates strictly US location/timezone and DOB aged 30..59 in both built-in and LLM modes', async () => {
  const fixedNow = new Date(Date.UTC(2026, 11, 17)); // 2026-12-17
  const calcAge = dob => {
    let age = fixedNow.getFullYear() - dob.year;
    const m = fixedNow.getMonth() + 1;
    const d = fixedNow.getDate();
    if (m < dob.month || (m === dob.month && d < dob.day)) age--;
    return age;
  };

  // 1. Built-in randomized US bio across 20 runs
  for (let i = 0; i < 20; i++) {
    const bio = await generateUsBioWithAi({ enabled: true, provider: 'builtin' }, { now: fixedNow });
    assert.ok(US_IANA_TIMEZONES.includes(bio.timezone), `Unexpected timezone: ${bio.timezone}`);
    assert.ok(bio.location && bio.location.includes(','), `Expected US City, State: ${bio.location}`);
    const age = calcAge(bio.dob);
    assert.ok(age >= 30 && age < 60, `Expected age 30..59, got ${age}`);
  }

  // 2. External Gemini returning valid US bio -> uses Gemini values directly
  const goodGemini = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              dob: { day: 8, month: 4, year: 1984 },
              location: 'Madison, Wisconsin',
              timezone: 'America/Chicago'
            })
          }]
        }
      }]
    })
  });
  const aiBio = await generateUsBioWithAi(
    { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'AIzaTest' },
    { fetchFn: goodGemini, now: fixedNow }
  );
  assert.deepEqual(aiBio.dob, { day: 8, month: 4, year: 1984 });
  assert.equal(aiBio.location, 'Madison, Wisconsin');
  assert.equal(aiBio.timezone, 'America/Chicago');

  // 3. External LLM returning non-US location/timezone or underage/overage DOB -> strictly enforced back to US + age 30..59
  const badGemini = async () => ({
    ok: true,
    json: async () => ({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              dob: { day: 1, month: 1, year: 2005 }, // 21 years old -> rejected!
              location: 'Bratislava, Slovakia',
              timezone: 'Europe/Bratislava'
            })
          }]
        }
      }]
    })
  });
  const enforced = await generateUsBioWithAi(
    { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'AIzaTest' },
    { fetchFn: badGemini, now: fixedNow }
  );
  assert.ok(US_IANA_TIMEZONES.includes(enforced.timezone));
  assert.notEqual(enforced.location, 'Bratislava, Slovakia');
  const enforcedAge = calcAge(enforced.dob);
  assert.ok(enforcedAge >= 30 && enforcedAge < 60, `Expected enforced age 30..59, got ${enforcedAge}`);
});

test('CamoufoxManager supports instant Pause/Resume, interrupts stuck fills, Check & Submit, and Evaluate Page with rotation', async () => {
  const { CamoufoxManager, resolveConfigRoute } = require('../src/camoufox.cjs');

  const profiles = {
    gw: { id: 'gw', name: 'Gateway Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21232, username: 'u1', password: 'p1' },
    vps: { id: 'vps', name: 'VPS Proxy', scheme: 'socks5', host: '192.255.160.240', port: 21231, username: 'u2', password: 'p2' }
  };
  const routeDeps = {
    getProfile: async id => profiles[id],
    openProxy: async p => ({ url: 'http://127.0.0.1:' + p.port, close: async () => {} }),
    checkIp: async () => ({ ip: '198.51.100.9' })
  };
  const config = {
    id: 'cfg-smart',
    sequenceNumber: 1,
    name: 'forum',
    status: 'not_started',
    primaryEmail: 'a@example.com',
    username: 'user_a',
    hasPassword: true,
    targetUrl: 'https://forum.example/register',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' }
    ]
  };

  let firstFillAborted = false;
  let fillCount = 0;
  let submitCount = 0;
  let evalCount = 0;
  let loadCb;
  const launchedRoutes = [];
  const outcomes = [];

  const manager = new CamoufoxManager({
    resolveRoute: (cfg, onProgress, opts) => resolveConfigRoute(cfg, routeDeps, onProgress, opts),
    fillPage: async (_page, _cfg, opts = {}) => {
      fillCount++;
      if (fillCount === 1) {
        // First fill simulates a slow/stuck operation that listens to AbortSignal!
        await new Promise(resolve => {
          if (opts.signal) {
            opts.signal.addEventListener('abort', () => {
              firstFillAborted = true;
              resolve();
            }, { once: true });
          }
          setTimeout(resolve, 10000);
        });
        return { filledCount: 0, configCount: 0, aiCount: 0, aborted: firstFillAborted };
      }
      return { filledCount: 4, configCount: 4, aiCount: 0 };
    },
    submitAndClassify: async () => {
      submitCount++;
      if (launchedRoutes.length === 1) {
        return { pausedForAntiBot: true, reason: 'CAPTCHA detected' };
      }
      return { clicked: true, outcome: { status: 'finished', reason: 'Registered on VPS!' } };
    },
    classifyPage: async () => {
      evalCount++;
      return { status: 'blocked', reason: 'Registration denied on Gateway' };
    },
    onOutcome: async (id, status, result) => { outcomes.push({ id, status, result }); },
    loadModule: async () => ({
      installedVerStr: () => '135.0',
      Camoufox: async opts => {
        launchedRoutes.push(opts.proxy?.server ?? 'direct');
        return {
          isConnected: () => true,
          once: () => {},
          newPage: async () => ({
            isClosed: () => false,
            once: () => {},
            on: (evt, fn) => { if (evt === 'load') loadCb = fn; },
            goto: async () => {},
            url: () => config.targetUrl
          }),
          contexts: () => [{ pages: () => [{}] }],
          close: async () => {}
        };
      }
    })
  });

  // 1. Start launches and hangs inside fill #1
  const startPromise = manager.start(config);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(fillCount, 1);
  assert.equal(firstFillAborted, false);

  // 2. Clicking Pause IMMEDIATELY aborts the stuck fill and pauses cleanly!
  const pausedState = await manager.pause();
  await startPromise;
  assert.equal(firstFillAborted, true);
  assert.equal(pausedState.paused, true);
  assert.equal(pausedState.phase, 'paused');

  // While paused, page 'load' events MUST do nothing
  loadCb?.();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(fillCount, 1);
  assert.equal(evalCount, 0);

  // 3. Clicking Resume (Continue) unpauses and resumes from 'fill' -> fills & hits CAPTCHA pause!
  const resumedState = await manager.resume();
  assert.equal(resumedState.paused, false);
  assert.equal(fillCount, 2);
  assert.equal(submitCount, 1);

  // 4. Clicking Check & Submit runs submit handler directly without hanging
  await manager.checkAndSubmitNow();
  assert.equal(submitCount, 2);

  // 5. Clicking Evaluate Page reads currently open page -> gets 'blocked' -> rotates to #2 VPS and finishes!
  await manager.evaluateCurrentPage();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(evalCount, 1);
  assert.deepEqual(launchedRoutes, [
    'socks5://192.255.160.240:21232',
    'socks5://192.255.160.240:21231'
  ]);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].status, 'finished');
  await manager.stop();
});
