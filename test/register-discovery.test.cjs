const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeText,
  classifyFormCandidate,
  scoreDiscoveryCandidate,
  discoverRegistrationForm
} = require('../src/register-discovery.cjs');
const { CamoufoxManager } = require('../src/camoufox.cjs');
const { inferFieldRole } = require('../src/automation.cjs');
const {
  checkControlResilient,
  buildFieldFillPlan,
  clickRegistrationSubmit,
  classifyResponseHeuristic,
  classifyRegistrationResponse
} = require('../src/ai-filler.cjs');

test('classifyFormCandidate reliably separates Registration modals/forms from Login forms', () => {
  // 1. XenForo Register modal on base URL (exact modelrailroadforums.com/forum/ pattern)
  const xfRegisterModal = classifyFormCandidate({
    inModal: true,
    inHeaderOrNav: false,
    action: '/forum/register/register',
    heading: 'Register',
    submitTexts: ['Register'],
    bodyText: 'Register Username Required Email Required Password Required Date of birth Required I agree to the terms and privacy policy.',
    pageUrl: 'https://modelrailroadforums.com/forum/',
    controls: [
      { tag: 'input', type: 'text', name: 'username', label: 'Username:' },
      { tag: 'input', type: 'email', name: 'email', label: 'Email:' },
      { tag: 'input', type: 'password', name: 'password', label: 'Password:' },
      { tag: 'select', type: 'select', name: 'dob_month', label: 'Date of birth:' },
      { tag: 'input', type: 'checkbox', name: 'accept', label: 'I agree to the terms and privacy policy.' }
    ]
  });
  assert.equal(xfRegisterModal.kind, 'registration');

  // 2. Classic Login modal opened after clicking "Join" — MUST be classified as LOGIN, never registration!
  const loginAfterJoin = classifyFormCandidate({
    inModal: true,
    inHeaderOrNav: false,
    action: '/login',
    heading: 'Log in',
    submitTexts: ['Log in'],
    bodyText: 'Your name or email address Password Stay logged in Forgot your password? Don\'t have an account? Register now',
    hasForgotPasswordLink: true,
    hasSwitchToRegisterLink: true,
    pageUrl: 'https://example.com/',
    controls: [
      { tag: 'input', type: 'text', name: 'login', label: 'Your name or email address' },
      { tag: 'input', type: 'password', name: 'password', label: 'Password' },
      { tag: 'input', type: 'checkbox', name: 'remember', label: 'Stay logged in' }
    ]
  });
  assert.equal(loginAfterJoin.kind, 'login');

  // 3. Login form with type="email" + type="password" + Remember me + Sign in -> STILL LOGIN!
  const emailLoginForm = classifyFormCandidate({
    inModal: true,
    action: '/signin',
    heading: 'Sign in to continue',
    submitTexts: ['Sign in'],
    bodyText: 'Email Password Remember me Forgot password? Need an account? Sign up',
    hasForgotPasswordLink: true,
    hasSwitchToRegisterLink: true,
    controls: [
      { tag: 'input', type: 'email', name: 'email', label: 'Email' },
      { tag: 'input', type: 'password', name: 'password', autocomplete: 'current-password', label: 'Password' },
      { tag: 'input', type: 'checkbox', name: 'remember', label: 'Remember me' }
    ]
  });
  assert.equal(emailLoginForm.kind, 'login');

  // 4. Bare 2-field form (email + password, ambiguous button "Continue", no registration cues) -> NOT registration!
  const bareTwoField = classifyFormCandidate({
    inModal: false,
    action: '/auth',
    heading: 'Member access',
    submitTexts: ['Continue'],
    bodyText: 'Email Password',
    controls: [
      { tag: 'input', type: 'email', name: 'email', label: 'Email' },
      { tag: 'input', type: 'password', name: 'password', label: 'Password' }
    ]
  });
  assert.notEqual(bareTwoField.kind, 'registration');

  // 5. Registration with Email + Password + Confirm Password (no username) -> registration!
  const confirmPwRegister = classifyFormCandidate({
    inModal: true,
    action: '/signup',
    heading: 'Create an account',
    submitTexts: ['Create Account'],
    controls: [
      { tag: 'input', type: 'email', name: 'email', label: 'Email' },
      { tag: 'input', type: 'password', name: 'password', autocomplete: 'new-password', label: 'Password' },
      { tag: 'input', type: 'password', name: 'password_confirm', label: 'Confirm Password' }
    ]
  });
  assert.equal(confirmPwRegister.kind, 'registration');

  // 6. Email-first registration modal ("Create your account" + Email + "Continue") -> registration!
  const emailFirstRegister = classifyFormCandidate({
    inModal: true,
    action: '/register',
    heading: 'Create your account',
    submitTexts: ['Continue'],
    controls: [
      { tag: 'input', type: 'email', name: 'email', label: 'Email address' }
    ]
  });
  assert.equal(emailFirstRegister.kind, 'registration');

  // 7. Newsletter signup box -> 'other' (NEVER registration!)
  const newsletter = classifyFormCandidate({
    inModal: false,
    action: '/newsletter/subscribe',
    heading: 'Subscribe to our newsletter',
    submitTexts: ['Subscribe'],
    bodyText: 'Get weekly updates in your inbox.',
    controls: [
      { tag: 'input', type: 'email', name: 'email', label: 'Email' }
    ]
  });
  assert.equal(newsletter.kind, 'other');

  // 8. Pre-registration Forum Rules / COPPA gate -> 'pre_registration_gate'
  const rulesGate = classifyFormCandidate({
    inModal: false,
    action: '/register.php',
    heading: 'Forum Rules',
    submitTexts: ['I agree to these terms'],
    bodyText: 'Please read the registration agreement before continuing.',
    pageUrl: 'https://example.com/register.php',
    controls: [
      { tag: 'input', type: 'checkbox', name: 'agree', label: 'I have read and agree to the forum rules' }
    ]
  });
  assert.equal(rulesGate.kind, 'pre_registration_gate');
});

test('scoreDiscoveryCandidate matches diverse case-insensitive registration/join/login phrases and rejects traps', () => {
  assert.equal(normalizeText('  REGISTRÁCIA · Sign–Up  '), 'registracia · sign-up');

  const directVariants = [
    'REGISTER',
    'sign up',
    'SiGn-Up NoW',
    'CREATE AN ACCOUNT',
    'New Member',
    'Become a Member',
    'Open an account',
    'Registrácia',
    'Vytvoriť účet',
    'Registrieren',
    "S'inscrire",
    'Crear cuenta',
    "Don't have an account? Register now",
    'Not a member yet? Sign up'
  ];
  for (const label of directVariants) {
    const res = scoreDiscoveryCandidate({ text: label, inHeader: true }, { mode: 'homepage', currentUrl: 'https://forum.example/' });
    assert.equal(res.tier, 1, `Expected tier 1 for "${label}", got ${JSON.stringify(res)}`);
    assert.ok(res.score >= 100, `Expected high score for "${label}", got ${res.score}`);
  }

  // Tier 2 Join/Get Started scores lower than explicit Register so Register wins when both exist
  const joinRes = scoreDiscoveryCandidate({ text: 'JOIN THE COMMUNITY', inHeader: true }, { mode: 'homepage', currentUrl: 'https://forum.example/' });
  const regRes = scoreDiscoveryCandidate({ text: 'Register', inHeader: true }, { mode: 'homepage', currentUrl: 'https://forum.example/' });
  assert.equal(joinRes.tier, 2);
  assert.ok(regRes.score > joinRes.score);

  // In 'from_login' mode, Login buttons MUST be rejected, while Register/Sign up/Join inside modal score highest
  const loginAgain = scoreDiscoveryCandidate({ text: 'Log in', inModal: true }, { mode: 'from_login', currentUrl: 'https://forum.example/' });
  assert.ok(loginAgain.score < 0);

  const switchInsideModal = scoreDiscoveryCandidate({ text: "Don't have an account? Sign up", inModal: true, inLoginForm: true }, { mode: 'from_login', currentUrl: 'https://forum.example/' });
  assert.ok(switchInsideModal.score >= 180);

  const registerTab = scoreDiscoveryCandidate({ text: 'REGISTER', isTab: true, isActiveTab: false, inModal: true }, { mode: 'from_login', currentUrl: 'https://forum.example/' });
  assert.ok(registerTab.score >= 160);

  const activeTab = scoreDiscoveryCandidate({ text: 'Register', isTab: true, isActiveTab: true, inModal: true }, { mode: 'from_login', currentUrl: 'https://forum.example/' });
  assert.ok(activeTab.score < 0);

  // Excluded traps: OAuth, Forgot Password, Terms, External site
  for (const bad of [
    { text: 'Sign up with Google' },
    { text: 'Continue with Facebook' },
    { text: 'Forgot your password?' },
    { text: 'Terms and Conditions' },
    { text: 'Register', href: 'https://other-unrelated-domain.org/register' }
  ]) {
    const res = scoreDiscoveryCandidate(bad, { mode: 'homepage', currentUrl: 'https://forum.example/' });
    assert.ok(res.score < 0, `Expected rejection for ${JSON.stringify(bad)}, got ${JSON.stringify(res)}`);
  }
});

// Helper to build a lightweight mock Playwright Page that runs through multi-step UI state transitions
function createStatefulMockPage(states) {
  let currentIndex = 0;
  const clickedKeys = [];
  return {
    clickedKeys,
    url: () => states[currentIndex].url,
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    evaluate: async (fn, arg) => {
      const st = states[currentIndex];
      const src = String(fn);
      // Detect inspectPageRegistrationState vs collectClickableCandidates vs checkbox helper
      if (src.includes('visibleLinksCount')) {
        return {
          title: st.title || '',
          bodySnippet: st.bodySnippet || '',
          visibleLinksCount: (st.clickables || []).length,
          containers: st.containers || []
        };
      }
      if (src.includes('data-pd-disc')) {
        if (typeof arg === 'string') {
          clickedKeys.push(arg);
          const item = (st.clickables || []).find(c => c.key === arg);
          if (item && Number.isInteger(item.nextState)) currentIndex = item.nextState;
          return true;
        }
        return st.clickables || [];
      }
      return null;
    },
    locator: selector => ({
      first: () => ({
        click: async () => {
          const m = /data-pd-disc="([^"]+)"/.exec(selector);
          const key = m?.[1];
          clickedKeys.push(key);
          const st = states[currentIndex];
          const item = (st.clickables || []).find(c => c.key === key);
          if (item && Number.isInteger(item.nextState)) {
            currentIndex = item.nextState;
          }
        }
      })
    })
  };
}

test('discoverRegistrationForm opens XenForo Register popup on the same base URL (modelrailroadforums pattern)', async () => {
  const page = createStatefulMockPage([
    // State 0: Forum homepage, no registration form yet
    {
      url: 'https://modelrailroadforums.com/forum/',
      title: 'Model Railroad Forums',
      containers: [],
      clickables: [
        { key: 'd0', tag: 'a', text: 'Log in', href: '/forum/login/', inHeader: true, isOverlayTrigger: true },
        { key: 'd1', tag: 'a', text: 'Register', href: '/forum/register/', inHeader: true, isOverlayTrigger: true }
      ]
    },
    // State 1: Same URL, XenForo Register modal overlay now open!
    {
      url: 'https://modelrailroadforums.com/forum/',
      title: 'Model Railroad Forums',
      containers: [
        {
          inModal: true,
          action: '/forum/register/register',
          heading: 'Register',
          submitTexts: ['Register'],
          bodyText: 'Username Email Password Date of birth I agree to the terms and privacy policy.',
          controls: [
            { tag: 'input', type: 'text', name: 'username', label: 'Username' },
            { tag: 'input', type: 'email', name: 'email', label: 'Email' },
            { tag: 'input', type: 'password', name: 'password', label: 'Password' },
            { tag: 'input', type: 'checkbox', name: 'accept', label: 'I agree to the terms' }
          ]
        }
      ],
      clickables: []
    }
  ]);

  // Note: link State 0 d1 -> State 1
  const res = await discoverRegistrationForm(createStatefulMockPage([
    {
      url: 'https://modelrailroadforums.com/forum/',
      title: 'Model Railroad Forums',
      containers: [],
      clickables: [
        { key: 'd0', tag: 'a', text: 'Log in', href: '/forum/login/', inHeader: true, isOverlayTrigger: true, nextState: 0 },
        { key: 'd1', tag: 'a', text: 'Register', href: '/forum/register/', inHeader: true, isOverlayTrigger: true, nextState: 1 }
      ]
    },
    {
      url: 'https://modelrailroadforums.com/forum/',
      title: 'Model Railroad Forums',
      containers: [
        {
          inModal: true,
          action: '/forum/register/register',
          heading: 'Register',
          submitTexts: ['Register'],
          bodyText: 'Username Email Password Date of birth I agree to the terms and privacy policy.',
          controls: [
            { tag: 'input', type: 'text', name: 'username', label: 'Username' },
            { tag: 'input', type: 'email', name: 'email', label: 'Email' },
            { tag: 'input', type: 'password', name: 'password', label: 'Password' },
            { tag: 'input', type: 'checkbox', name: 'accept', label: 'I agree to the terms' }
          ]
        }
      ],
      clickables: []
    }
  ]));

  assert.equal(res.found, true);
  assert.equal(res.inModal, true);
  assert.equal(res.steps.length, 1);
  assert.equal(res.steps[0].label, 'Register');
  assert.ok(page); // keep reference clean
});

test('discoverRegistrationForm handles "Join" opening a LOGIN modal first, then switches to REGISTER', async () => {
  const progress = [];
  const page = createStatefulMockPage([
    // State 0: Homepage only has "JOIN NOW" button
    {
      url: 'https://community.example.com/',
      title: 'Community Forum',
      containers: [],
      clickables: [
        { key: 'd0', tag: 'button', text: 'JOIN NOW', inHeader: true, isOverlayTrigger: true, nextState: 1 }
      ]
    },
    // State 1: Clicking JOIN NOW opened a LOGIN popup (NOT registration!)
    {
      url: 'https://community.example.com/',
      title: 'Community Forum',
      containers: [
        {
          inModal: true,
          action: '/login',
          heading: 'Sign in',
          submitTexts: ['Log in'],
          bodyText: 'Email or Username Password Remember me Forgot password? Don\'t have an account? Create an account',
          hasForgotPasswordLink: true,
          hasSwitchToRegisterLink: true,
          controls: [
            { tag: 'input', type: 'text', name: 'identifier', label: 'Username or Email' },
            { tag: 'input', type: 'password', name: 'password', label: 'Password' },
            { tag: 'input', type: 'checkbox', name: 'remember', label: 'Remember me' }
          ]
        }
      ],
      clickables: [
        { key: 'm0', tag: 'button', text: 'Log in', inModal: true, inLoginForm: true, nextState: 1 },
        { key: 'm1', tag: 'a', text: 'Forgot password?', inModal: true, nextState: 1 },
        { key: 'm2', tag: 'button', text: "Don't have an account? Create an account", inModal: true, inLoginForm: true, nextState: 2 }
      ]
    },
    // State 2: Modal switched to real Registration form!
    {
      url: 'https://community.example.com/',
      title: 'Community Forum',
      containers: [
        {
          inModal: true,
          action: '/register',
          heading: 'Create an account',
          submitTexts: ['Create Account'],
          bodyText: 'Username Email Password Confirm Password I agree to terms',
          controls: [
            { tag: 'input', type: 'text', name: 'username', label: 'Username' },
            { tag: 'input', type: 'email', name: 'email', label: 'Email' },
            { tag: 'input', type: 'password', name: 'password', autocomplete: 'new-password', label: 'Password' },
            { tag: 'input', type: 'password', name: 'password2', label: 'Confirm Password' },
            { tag: 'input', type: 'checkbox', name: 'tos', label: 'I agree to terms' }
          ]
        }
      ],
      clickables: []
    }
  ]);

  const res = await discoverRegistrationForm(page, { onProgress: msg => progress.push(msg) });
  assert.equal(res.found, true);
  assert.equal(res.inModal, true);
  assert.equal(res.steps.length, 2);
  assert.equal(res.steps[0].label, 'JOIN NOW');
  assert.equal(res.steps[1].mode, 'from_login');
  assert.match(res.steps[1].label, /Create an account/i);
  assert.deepEqual(page.clickedKeys, ['d0', 'm2']);
  assert.ok(progress.some(p => /Login form detected/i.test(p)));
});

test('discoverRegistrationForm handles hidden Register behind Log in -> Register tab', async () => {
  const page = createStatefulMockPage([
    // State 0: Only "Log in" visible in header
    {
      url: 'https://hiddenreg.example.com/',
      title: 'Hidden Reg Forum',
      containers: [],
      clickables: [
        { key: 'h0', tag: 'a', text: 'Log in', inHeader: true, isOverlayTrigger: true, nextState: 1 }
      ]
    },
    // State 1: Login modal with tabs: [Log in (active)] | [Sign Up (inactive)]
    {
      url: 'https://hiddenreg.example.com/',
      title: 'Hidden Reg Forum',
      containers: [
        {
          inModal: true,
          heading: 'Log in',
          submitTexts: ['Log in'],
          bodyText: 'Email Password Stay logged in',
          controls: [
            { tag: 'input', type: 'email', name: 'email', label: 'Email' },
            { tag: 'input', type: 'password', name: 'password', autocomplete: 'current-password', label: 'Password' },
            { tag: 'input', type: 'checkbox', name: 'stay', label: 'Stay logged in' }
          ]
        }
      ],
      clickables: [
        { key: 't0', tag: 'button', text: 'Log in', role: 'tab', isTab: true, isActiveTab: true, inModal: true, nextState: 1 },
        { key: 't1', tag: 'button', text: 'SIGN UP', role: 'tab', isTab: true, isActiveTab: false, inModal: true, nextState: 2 }
      ]
    },
    // State 2: Sign Up tab active with registration fields
    {
      url: 'https://hiddenreg.example.com/',
      title: 'Hidden Reg Forum',
      containers: [
        {
          inModal: true,
          heading: 'Sign Up',
          submitTexts: ['Sign Up'],
          controls: [
            { tag: 'input', type: 'text', name: 'username', label: 'Username' },
            { tag: 'input', type: 'email', name: 'email', label: 'Email' },
            { tag: 'input', type: 'password', name: 'password', label: 'Password' }
          ]
        }
      ],
      clickables: []
    }
  ]);

  const res = await discoverRegistrationForm(page);
  assert.equal(res.found, true);
  assert.equal(res.inModal, true);
  assert.deepEqual(page.clickedKeys, ['h0', 't1']);
});

test('discoverRegistrationForm pauses cleanly on Cloudflare challenge without clicking', async () => {
  const page = createStatefulMockPage([
    {
      url: 'https://protected.example.com/',
      title: 'Just a moment...',
      bodySnippet: 'Checking your browser before accessing protected.example.com.',
      containers: [],
      clickables: []
    }
  ]);

  const res = await discoverRegistrationForm(page);
  assert.equal(res.found, false);
  assert.equal(res.kind, 'challenge');
  assert.equal(res.steps.length, 0);
});

test('CamoufoxManager runs discoverPage before fillPage and refuses to fill when stuck on a Login form', async () => {
  let fillCalls = 0;
  let discoverCalls = 0;
  const states = [];

  const manager = new CamoufoxManager({
    onState: s => states.push(s),
    resolveRoute: async () => ({
      profileId: 'direct',
      name: 'Direct',
      scheme: 'direct',
      proxy: undefined,
      ip: '',
      priorityIndex: 0
    }),
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://loginonly.example.com/',
          goto: async () => {},
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    discoverPage: async () => {
      discoverCalls++;
      return { found: false, kind: 'login', inModal: true, steps: [] };
    },
    fillPage: async () => {
      fillCalls++;
      return { filledCount: 2, configCount: 2, aiCount: 0 };
    }
  });

  await manager.start([{
    id: 'cfg-login-guard',
    sequenceNumber: 1,
    name: 'loginonly',
    targetUrl: 'https://loginonly.example.com/',
    status: 'not_started'
  }]);

  assert.equal(discoverCalls, 1);
  assert.equal(fillCalls, 0, 'Must NEVER fill a Login form when Register was not found');
  assert.ok(states.some(s => /Login form detected/i.test(s.message || '')));
  await manager.stop();
});

test('checkControlResilient checks Terms & Conditions checkbox directly without coordinate clicking <a> links', async () => {
  let coordinateCheckCalled = false;
  let linkClicked = false;
  let inputClickCount = 0;

  // Simulate DOM checkbox inside a <label> that contains <a href="/terms">Terms and Conditions</a>
  const fakeAnchor = { href: '/terms', click: () => { linkClicked = true; } };
  const fakeLabel = {
    querySelector: sel => (sel === 'a[href]' ? fakeAnchor : null)
  };
  const fakeInput = {
    id: 'agree_terms',
    checked: false,
    closest: sel => (sel === 'label' ? fakeLabel : null),
    scrollIntoView: () => {},
    focus: () => {},
    click: () => {
      inputClickCount++;
      fakeInput.checked = !fakeInput.checked;
    },
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 16, height: 16 }),
    dispatchEvent: () => true
  };

  const prevDoc = global.document;
  const prevCss = global.CSS;
  global.CSS = { escape: s => s };
  global.document = {
    querySelector: () => null,
    elementFromPoint: () => fakeAnchor // Even if center point hits the <a> link!
  };

  try {
    const locator = {
      evaluate: async fn => fn(fakeInput),
      check: async () => { coordinateCheckCalled = true; }
    };
    await checkControlResilient(locator);
  } finally {
    global.document = prevDoc;
    global.CSS = prevCss;
  }

  assert.equal(fakeInput.checked, true);
  assert.equal(inputClickCount, 1);
  assert.equal(coordinateCheckCalled, false, 'Must NEVER call coordinate-based locator.check() when a Terms/Privacy <a> link is nearby');
  assert.equal(linkClicked, false, 'Must NEVER click the Terms and Conditions <a> link');
});

test('real-time email OTP page mentioning "check your spam" trusts AI context (never falsely blocked) and passive link stays waiting_for_verification', async () => {
  // 1. Exact OpenPass / MTBR screen ("Verify Your Email Address ... be sure to check your spam.") -> awaiting_email_code, NOT blocked!
  const openPassHeuristic = classifyResponseHeuristic({
    title: 'Verify Your Email Address',
    notices: ['Verify Your Email Address'],
    bodyText: "We sent a code to roronoa512@proton.me. It expires in 10 minutes. Enter code Didn't get a code? It may take a few minutes — be sure to check your spam.",
    hasOtpPrompt: true,
    otpReason: 'Website is asking for a real-time multi-digit verification code.'
  });
  assert.equal(openPassHeuristic.status, 'awaiting_email_code');

  // 2. When AI is configured, AI decides strictly from context without hardcoded regex overrides
  const aiDecided = await classifyRegistrationResponse(
    {
      initialUrl: 'https://mtbr.com/register',
      url: 'https://auth.openpass.com/verify',
      title: 'Verify Your Email Address',
      bodyText: "We sent a code to roronoa512@proton.me. Enter code. Didn't get a code? Be sure to check your spam.",
      hasOtpPrompt: true,
      otpReason: 'Website is asking for a real-time email verification code (OTP).'
    },
    { enabled: true, provider: 'openai', baseUrl: 'https://api.example.test/v1', model: 'gpt-4o-mini', apiKey: 'test-key' },
    {
      fetchFn: async () => ({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ status: 'awaiting_email_code', reason: 'Page is waiting for 6-digit email verification code.' }) } }]
        })
      })
    }
  );
  assert.equal(aiDecided.status, 'awaiting_email_code');
  assert.equal(aiDecided.source, 'openai:gpt-4o-mini');

  // 3. Passive link-only email verification mentioning "check your spam folder" -> waiting_for_verification, NOT blocked!
  const passiveLink = classifyResponseHeuristic({
    title: 'Thank you for registering',
    notices: ['Please check your email and click the activation link we sent you. Be sure to check your spam folder.'],
    bodyText: 'An email has been sent with an activation link. Check your spam folder if you do not see it.',
    hasOtpPrompt: false
  });
  assert.equal(passiveLink.status, 'waiting_for_verification');
});

test('CamoufoxManager pauses on real-time email OTP and auto-continues when user submits code on page (AJAX/modal)', async () => {
  let otpStillVisible = true;
  let outcomes = [];
  const states = [];

  const manager = new CamoufoxManager({
    otpWatchIntervalMs: 25,
    onState: s => states.push(s),
    onOutcome: async (id, status, result) => {
      outcomes.push({ id, status, result });
    },
    resolveRoute: async () => ({
      profileId: 'direct',
      name: 'Direct',
      scheme: 'direct',
      proxy: undefined,
      ip: '',
      priorityIndex: 0
    }),
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://otpforum.example.com/register',
          goto: async () => {},
          waitForTimeout: async () => {},
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    fillPage: async () => ({ filledCount: 3, configCount: 3, aiCount: 0 }),
    submitAndClassify: async () => ({
      clicked: true,
      outcome: { status: 'awaiting_email_code', reason: 'Website is asking for a real-time email one-time code (OTP).' }
    }),
    checkOtpPrompt: async () => ({ detected: otpStillVisible, filled: false }),
    classifyPage: async () => ({
      status: 'finished',
      reason: 'Email verified and account created.'
    })
  });

  await manager.start([{
    id: 'cfg-otp-1',
    sequenceNumber: 1,
    name: 'otpforum',
    targetUrl: 'https://otpforum.example.com/register',
    status: 'not_started'
  }]);

  // Browser must stay open and paused in awaitingEmailCode mode — NOT finalized!
  assert.equal(manager.awaitingEmailCode, true);
  assert.equal(manager.isRunning(), true);
  assert.equal(outcomes.length, 0);
  assert.ok(states.some(s => /one-time code|OTP/i.test(s.message || '')));

  // Simulate user typing the code and clicking Apply/Confirm on the webpage -> OTP prompt disappears
  otpStillVisible = false;
  await new Promise(resolve => setTimeout(resolve, 120));

  assert.equal(manager.awaitingEmailCode, false);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].status, 'finished');
  await manager.stop();
});

test('CamoufoxManager Continue submits filled OTP code via Apply/Confirm and advances automatically', async () => {
  let otpSubmitted = false;
  let outcomes = [];

  const manager = new CamoufoxManager({
    otpWatchIntervalMs: 5000,
    onOutcome: async (id, status, result) => {
      outcomes.push({ id, status, result });
    },
    resolveRoute: async () => ({
      profileId: 'direct',
      name: 'Direct',
      scheme: 'direct',
      proxy: undefined,
      ip: '',
      priorityIndex: 0
    }),
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://otpcontinue.example.com/register',
          goto: async () => {},
          waitForTimeout: async () => {},
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    fillPage: async () => ({ filledCount: 3, configCount: 3, aiCount: 0 }),
    submitAndClassify: async () => ({
      clicked: true,
      outcome: { status: 'awaiting_email_code', reason: 'Enter one-time code from email.' }
    }),
    checkOtpPrompt: async () => ({ detected: !otpSubmitted, filled: true }),
    clickOtpSubmit: async () => {
      otpSubmitted = true;
      return { clicked: true, label: 'Confirm' };
    },
    classifyPage: async () => ({
      status: 'finished',
      reason: 'Registration completed after email code.'
    })
  });

  await manager.start([{
    id: 'cfg-otp-2',
    sequenceNumber: 1,
    name: 'otpcontinue',
    targetUrl: 'https://otpcontinue.example.com/register',
    status: 'not_started'
  }]);

  assert.equal(manager.awaitingEmailCode, true);
  assert.equal(outcomes.length, 0);

  // User typed the code into the box and clicked Continue in Profile Desk!
  await manager.resume();

  assert.equal(otpSubmitted, true);
  assert.equal(manager.awaitingEmailCode, false);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].status, 'finished');
  await manager.stop();
});

test('discoverRegistrationForm navigates auth method picker: Login -> Sign up -> Sign up using email (prefers email over phone/OAuth)', async () => {
  const page = createStatefulMockPage([
    // State 0: "Let's get you signed in" method picker (no inputs yet!)
    {
      url: 'https://thehide.tv/authenticate/login?redirect_url=%2F',
      title: 'HideTV',
      bodySnippet: "Let's get you signed in Log in with Google Log in with Facebook Log in using email Phone Username Don't have an account? Sign up",
      containers: [],
      clickables: [
        { key: 'a0', tag: 'button', text: 'Log in with Google', inModal: true, nextState: 0 },
        { key: 'a1', tag: 'button', text: 'Log in with Facebook', inModal: true, nextState: 0 },
        { key: 'a2', tag: 'button', text: 'Log in using email', inModal: true, nextState: 0 },
        { key: 'a3', tag: 'a', text: 'Sign up', href: '/authenticate/sign-up?redirect_url=%2F', inModal: true, nextState: 1 }
      ]
    },
    // State 1: "Create an account" method picker -> MUST pick "Sign up using email" over Google/Facebook/Phone!
    {
      url: 'https://thehide.tv/authenticate/sign-up?redirect_url=%2F',
      title: 'HideTV',
      bodySnippet: 'Create an account Sign up with Google Sign up with Facebook Sign up using email Sign up using phone Already have an account? Log in',
      containers: [],
      clickables: [
        { key: 'b0', tag: 'button', text: 'Sign up with Google', inModal: true, nextState: 1 },
        { key: 'b1', tag: 'button', text: 'Sign up with Facebook', inModal: true, nextState: 1 },
        { key: 'b2', tag: 'button', text: 'Sign up using phone', inModal: true, nextState: 1 },
        { key: 'b3', tag: 'button', text: 'Sign up using email', inModal: true, nextState: 2 },
        { key: 'b4', tag: 'a', text: 'Log in', inModal: true, nextState: 0 }
      ]
    },
    // State 2: Email + Username + Terms form (no password yet because "Sign in with an emailed code" is default)
    {
      url: 'https://thehide.tv/authenticate/sign-up/email?redirect_url=%2F',
      title: 'HideTV',
      containers: [
        {
          inModal: true,
          action: '/authenticate/sign-up/email',
          heading: 'Create an account',
          submitTexts: ['Sign up'],
          bodyText: 'Email address Username I agree to the terms and conditions. Choose your sign-in method: Sign in with an emailed code / Enter a password',
          controls: [
            { tag: 'input', type: 'email', name: 'email', label: 'Email address' },
            { tag: 'input', type: 'text', name: 'username', label: 'Username' },
            { tag: 'input', type: 'checkbox', name: 'terms', label: 'I agree to the terms and conditions.' }
          ]
        }
      ],
      clickables: []
    }
  ]);

  const res = await discoverRegistrationForm(page);
  assert.equal(res.found, true);
  assert.equal(res.inModal, true);
  assert.deepEqual(page.clickedKeys, ['a3', 'b3']);
});

test('CamoufoxManager passes monitor window bounds to Camoufox and autofills (never finishes) when user manually opens register page before submit', async () => {
  let capturedLaunchArgs = null;
  let loadHandler = null;
  let fillCount = 0;
  let classifyCount = 0;

  const manager = new CamoufoxManager({
    getWindowBounds: () => ({ width: 1920, height: 1040, screenWidth: 1920, screenHeight: 1080 }),
    resolveRoute: async () => ({
      profileId: 'direct',
      name: 'Direct',
      scheme: 'direct',
      proxy: undefined,
      ip: '',
      priorityIndex: 0
    }),
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async opts => {
        capturedLaunchArgs = opts;
        return {
          isConnected: () => true,
          once: () => {},
          contexts: () => [],
          newPage: async () => ({
            url: () => 'https://thehide.tv/authenticate/sign-up/email',
            goto: async () => {},
            on: (ev, fn) => { if (ev === 'load') loadHandler = fn; },
            once: () => {}
          }),
          close: async () => {}
        };
      }
    }),
    discoverPage: async () => ({ found: false, kind: 'login', inModal: true, steps: [] }),
    fillPage: async () => {
      fillCount++;
      return { filledCount: 3, configCount: 3, aiCount: 0 };
    },
    classifyPage: async () => {
      classifyCount++;
      return { status: 'finished', reason: 'Should NOT be called before any submit' };
    }
  });

  await manager.start([{
    id: 'cfg-hide-1',
    sequenceNumber: 1,
    name: 'HideTV',
    targetUrl: 'https://thehide.tv/',
    status: 'not_started'
  }]);

  // Verify fixed monitor window bounds were passed to Camoufox
  assert.deepEqual(capturedLaunchArgs.window, [1920, 1040]);
  assert.equal(capturedLaunchArgs.screen.maxWidth, 1920);
  assert.equal(capturedLaunchArgs.screen.maxHeight, 1080);

  // Suppose automation paused on Login before any submit, then user manually navigated to /sign-up/email
  manager.waitingForManualSubmit = true;
  manager.autoSubmitAttempted = false;
  manager.discoverPage = async () => ({ found: true, kind: 'registration', inModal: true, steps: [] });
  assert.equal(typeof loadHandler, 'function');
  loadHandler();
  await new Promise(resolve => setTimeout(resolve, 40));

  assert.equal(classifyCount, 0, 'Must NOT evaluate as finished before registration was ever submitted');
  assert.equal(fillCount, 1, 'Should immediately autofill the manually opened registration form');
  await manager.stop();
});

test('classifyRegistrationResponse reads overlaid popup dialogs (e.g. vBulletin 6 jQuery UI popup on top of registration form)', async () => {
  const popupText = 'Registration Thank you for registering, saitama525. An email has been dispatched to roronoa512@proton.me with details on how to activate your account. You will receive an email in your inbox. You MUST follow the link in that email before you can post on these forums.';

  // 1. Offline fallback classifies popup over still-visible form as waiting_for_verification
  const heuristicRes = await classifyRegistrationResponse({
    initialUrl: 'https://forums.pelicanparts.com/register',
    url: 'https://forums.pelicanparts.com/register',
    redirected: false,
    title: 'Register - Pelican Parts Forums',
    popupModals: [popupText],
    notices: [popupText],
    stillHasRegForm: true,
    bodyText: `[POPUP DIALOG]\n${popupText}\n\nPassword Confirm Password Email Confirm Email Complete Signup`
  }, null);
  assert.equal(heuristicRes.status, 'waiting_for_verification');

  // 2. AI prompt receives activePopupModals explicitly so Gemini reads the popup above the form
  let sentPrompt = '';
  const aiRes = await classifyRegistrationResponse(
    {
      initialUrl: 'https://forums.pelicanparts.com/register',
      url: 'https://forums.pelicanparts.com/register',
      redirected: false,
      title: 'Register - Pelican Parts Forums',
      popupModals: [popupText],
      notices: [popupText],
      stillHasRegForm: true,
      bodyText: `[POPUP DIALOG]\n${popupText}`
    },
    { enabled: true, provider: 'openai', baseUrl: 'https://api.example.test/v1', model: 'gpt-4o-mini', apiKey: 'test-key' },
    {
      fetchFn: async (_url, init) => {
        sentPrompt = String(init?.body || '');
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ status: 'waiting_for_verification', reason: 'Popup says activation email was dispatched.' }) } }]
          })
        };
      }
    }
  );
  assert.equal(aiRes.status, 'waiting_for_verification');
  assert.match(sentPrompt, /activePopupModals/);
  assert.match(sentPrompt, /An email has been dispatched/);
});

test('discoverRegistrationForm lets AI evaluate EVERY page: ignores homepage newsletter box -> clicks REGISTER -> picks Free Sign Up -> fill_form', async () => {
  const page = createStatefulMockPage([
    // State 0: CorvetteForum homepage WITH bottom newsletter box ("Receive the Latest News ... Email Address + Subscribe") + header REGISTER
    {
      url: 'https://www.corvetteforum.com/',
      title: 'CorvetteForum - Chevrolet Corvette Forum Discussion',
      bodySnippet: 'CorvetteForum LOG IN REGISTER Forum Discussions Latest Trending Receive the Latest News from CorvetteForum Email Address Subscribe',
      containers: [
        {
          formIndex: 0,
          inModal: false,
          heading: 'Receive the Latest News from CorvetteForum',
          submitTexts: ['Subscribe'],
          bodyText: 'Receive the Latest News from CorvetteForum Email Address Subscribe',
          controls: [
            { tag: 'input', type: 'email', name: 'email', placeholder: 'Email Address' }
          ]
        }
      ],
      clickables: [
        { key: 'hdr_login', tag: 'a', text: 'LOG IN', href: '/forums/login.php', inHeader: true, nextState: 0 },
        { key: 'hdr_reg', tag: 'a', text: 'REGISTER', href: '/forums/register.php', inHeader: true, nextState: 1 },
        { key: 'sub_btn', tag: 'button', text: 'Subscribe', context: 'Receive the Latest News from CorvetteForum Email Address Subscribe', nextState: 0 }
      ]
    },
    // State 1: "Choose Your Account Type" with 5 identical "Sign Up" buttons (1 Free, 4 Paid)
    {
      url: 'https://www.corvetteforum.com/forums/register.php',
      title: 'CorvetteForum - Choose Your Account Type',
      bodySnippet: 'Choose Your Account Type Existing User? Log In Sign up for a free account or choose a Premium Membership option. Basic Membership Free Silver ($25/Year) Gold ($50/Year)',
      containers: [],
      clickables: [
        { key: 'p0', tag: 'a', text: 'Sign Up', href: '/forums/register.php?plan=gold', context: 'Gold ($50/Year) Sign Up Gold Member', nextState: 1 },
        { key: 'p1', tag: 'a', text: 'Sign Up', href: '/forums/register.php?plan=silver', context: 'Silver ($25/Year) Sign Up Supporting Member', nextState: 1 },
        { key: 'p2', tag: 'a', text: 'Sign Up', href: '/forums/register.php?plan=free', context: 'Basic Membership Free Sign Up Custom Signature', nextState: 2 },
        { key: 'p3', tag: 'a', text: 'Sign Up', href: '/forums/register.php?plan=lifetime_silver', context: 'Lifetime Silver (One Time $100 Payment) Sign Up', nextState: 1 },
        { key: 'p4', tag: 'a', text: 'Sign Up', href: '/forums/register.php?plan=lifetime_gold', context: 'Lifetime Gold (One Time $200 Payment) Sign Up', nextState: 1 }
      ]
    },
    // State 2: Free registration form opened!
    {
      url: 'https://www.corvetteforum.com/forums/register.php?plan=free',
      title: 'Register - CorvetteForum',
      containers: [
        {
          formIndex: 0,
          inModal: false,
          action: '/forums/register.php?do=addmember',
          heading: 'Register',
          submitTexts: ['Complete Registration'],
          controls: [
            { tag: 'input', type: 'text', name: 'username', label: 'Username' },
            { tag: 'input', type: 'email', name: 'email', label: 'Email' },
            { tag: 'input', type: 'password', name: 'password', label: 'Password' }
          ]
        }
      ],
      clickables: []
    }
  ]);

  let aiCalls = 0;
  const res = await discoverRegistrationForm(page, {
    aiSettings: { enabled: true, provider: 'openai', baseUrl: 'https://api.example.test/v1', model: 'gpt-4o-mini', apiKey: 'test-key' },
    fetchFn: async (_url, init) => {
      aiCalls++;
      const bodyObj = JSON.parse(String(init?.body || '{}'));
      const userMsg = bodyObj.messages[1].content;
      const formsMatch = /Visible forms \(\d+\):\n(\[[\s\S]*?\])\nClickable items/.exec(userMsg);
      const forms = formsMatch ? JSON.parse(formsMatch[1]) : [];
      const listMatch = /Clickable items \(\d+\):\n(\[[\s\S]*\])$/.exec(userMsg);
      const list = listMatch ? JSON.parse(listMatch[1]) : [];

      // If real registration form (with Username + Email + Password) is visible -> fill_form
      const regForm = forms.find(f => f.fields.length >= 3 && /Register/i.test(f.heading || ''));
      if (regForm) {
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ action: 'fill_form', formIndex: regForm.formIndex, reason: 'Real registration form visible' }) } }]
          })
        };
      }
      // On account-type chooser -> pick Basic Membership Free
      const freeItem = list.find(it => /Basic Membership Free/i.test(it.context || ''));
      if (freeItem) {
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ action: 'click', index: freeItem.i, reason: 'Free Basic Membership plan' }) } }]
          })
        };
      }
      // On homepage with newsletter -> ignore newsletter, click REGISTER!
      const regBtn = list.find(it => /^REGISTER$/i.test(it.text || ''));
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ action: 'click', index: regBtn.i, reason: 'Header Register link (ignore newsletter)' }) } }]
        })
      };
    }
  });

  assert.equal(aiCalls, 3, 'AI must evaluate every single page (homepage, plan chooser, and final reg form)');
  assert.equal(res.found, true);
  assert.equal(res.viaAi, true);
  assert.equal(res.formIndex, 0);
  assert.equal(res.steps.length, 2);
  assert.deepEqual(page.clickedKeys, ['hdr_reg', 'p2']);
});

test('Cloudflare Error 1005 Access denied (ASN banned) is detected as blocked and rotates CamoufoxManager to next route', async () => {
  const error1005Page = createStatefulMockPage([
    {
      url: 'https://corvetteforum.com/',
      title: 'Access denied | corvetteforum.com',
      bodySnippet: 'Error 1005 Access denied What happened? The owner of this website (corvetteforum.com) has banned the autonomous system number (ASN) your IP address is in (36352) from accessing this website. Cloudflare Ray ID: a6be69b3189b69c8',
      containers: [],
      clickables: [
        { key: 'btn0', tag: 'button', text: 'Yes' },
        { key: 'btn1', tag: 'button', text: 'No' }
      ]
    }
  ]);

  // 1. Offline detection classifies Error 1005 as blocked (not challenge!)
  const offlineRes = await discoverRegistrationForm(error1005Page);
  assert.equal(offlineRes.found, false);
  assert.equal(offlineRes.kind, 'blocked');

  // 2. AI-first path classifies Error 1005 as blocked
  const aiRes = await discoverRegistrationForm(error1005Page, {
    aiSettings: { enabled: true, provider: 'openai', baseUrl: 'https://api.example.test/v1', model: 'gpt-4o-mini', apiKey: 'test-key' },
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ action: 'blocked', reason: 'Cloudflare Error 1005 ASN banned' }) } }]
      })
    })
  });
  assert.equal(aiRes.found, false);
  assert.equal(aiRes.kind, 'blocked');
  assert.equal(aiRes.viaAi, true);

  // 3. CamoufoxManager rotates immediately from route #1 (Error 1005 blocked) -> route #2 (VPS Proxy)
  const triedRoutes = [];
  const manager = new CamoufoxManager({
    resolveRoute: async (_cfg, _prog, { startIndex = 0 } = {}) => {
      triedRoutes.push(startIndex);
      return {
        profileId: startIndex === 0 ? 'gw' : 'vps',
        name: startIndex === 0 ? 'Gateway Proxy' : 'VPS Proxy',
        scheme: 'socks5',
        ip: startIndex === 0 ? '1.1.1.1' : '2.2.2.2',
        priorityIndex: startIndex
      };
    },
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://corvetteforum.com/',
          goto: async () => {},
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    discoverPage: async () => {
      if (triedRoutes.length === 1) {
        return { found: false, kind: 'blocked', reason: 'Error 1005 Access denied (ASN banned)', viaAi: true, steps: [] };
      }
      return { found: true, kind: 'registration', inModal: false, steps: [] };
    },
    fillPage: async () => ({ filledCount: 3, configCount: 3, aiCount: 0 })
  });

  await manager.start({
    id: 'cfg-cf1005',
    sequenceNumber: 1,
    name: 'CorvetteForum',
    targetUrl: 'https://corvetteforum.com/',
    status: 'not_started',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' }
    ]
  });

  assert.deepEqual(triedRoutes, [0, 1], 'Error 1005 on route #1 must automatically rotate to route #2');
  await manager.stop();
});

test('Country / legal-residence <select> picks active IP country first, falling back to United States when absent', async () => {
  const options = [
    { value: '', label: 'Select country...' },
    { value: 'AF', label: 'Afghanistan' },
    { value: 'AL', label: 'Albania' },
    { value: 'DZ', label: 'Algeria' },
    { value: 'BM', label: 'Bermuda' },
    { value: 'DE', label: 'Germany' }
  ];
  for (let i = 0; i < 224; i++) {
    options.push({ value: `C${i}`, label: `Country ${i}` });
  }
  options.push({ value: 'US', label: 'United States' });
  options.push({ value: 'ZW', label: 'Zimbabwe' });

  const countryField = {
    key: 'f0_1',
    tag: 'select',
    type: 'select',
    name: 'legal_country',
    id: 'legal_country',
    label: 'Choose your country for law reasons',
    rowContext: 'Choose your country for law reasons',
    required: true,
    hasEmptySelection: true,
    options
  };
  const cfg = {
    username: 'saitama526',
    primaryEmail: 'roronoa512@proton.me',
    location: 'Austin, Texas',
    timezone: 'America/Chicago',
    targetUrl: 'https://example.com/register'
  };

  // 1. Active IP is in Germany (DE) -> picks Germany!
  const deRes = await buildFieldFillPlan([countryField], cfg, { enabled: true, provider: 'builtin' }, { routeCountryCode: 'DE' });
  assert.equal(deRes.plan.length, 1);
  assert.equal(deRes.plan[0].value, 'DE');

  // 2. Active IP is in Slovakia (SK), which is NOT in options -> falls back to United States (US)!
  const skFallback = await buildFieldFillPlan([countryField], cfg, { enabled: true, provider: 'builtin' }, { routeCountryCode: 'SK' });
  assert.equal(skFallback.plan.length, 1);
  assert.equal(skFallback.plan[0].value, 'US');

  // 3. No IP country detected -> falls back to United States (US)!
  const defaultUs = await buildFieldFillPlan([countryField], cfg, { enabled: true, provider: 'builtin' });
  assert.equal(defaultUs.plan.length, 1);
  assert.equal(defaultUs.plan[0].value, 'US');
});

test('vBulletin flagged-by-screening-partner message with Forum Jump + Go is classified as blocked and NEVER clicks Forum Jump Go', async () => {
  const flaggedPage = createStatefulMockPage([
    {
      url: 'https://www.corvetteforum.com/forums/register.php?step=addmember',
      title: 'CorvetteForum - vBulletin Message',
      bodySnippet: 'vBulletin Message "Your registration has been flagged by our third-party screening partner, We apologize if this seems to be an error and please go here to remove yourself from the filter and continue the registration process." Forum Jump User Control Panel Go',
      containers: [
        {
          formIndex: 0,
          inModal: false,
          action: 'forumdisplay.php',
          heading: 'Forum Jump',
          submitTexts: ['Go'],
          bodyText: 'Forum Jump User Control Panel Go',
          controls: [
            { tag: 'select', type: 'select', name: 'f', label: 'Forum Jump' }
          ]
        }
      ],
      clickables: [
        { key: 'go_btn', tag: 'input', type: 'submit', text: 'Go', context: 'Forum Jump User Control Panel Go', nextState: 0 }
      ]
    }
  ]);

  // 1. AI returns blocked (never fill_form or click Go!)
  const aiRes = await discoverRegistrationForm(flaggedPage, {
    aiSettings: { enabled: true, provider: 'openai', baseUrl: 'https://api.example.test/v1', model: 'gpt-4o-mini', apiKey: 'test-key' },
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ action: 'blocked', reason: 'Registration flagged by third-party screening partner' }) } }]
      })
    })
  });
  assert.equal(aiRes.found, false);
  assert.equal(aiRes.kind, 'blocked');
  assert.deepEqual(flaggedPage.clickedKeys, []);

  // 2. Offline heuristic also recognizes flagged registration as blocked
  const heur = classifyResponseHeuristic({
    title: 'vBulletin Message',
    bodyText: 'Your registration has been flagged by our third-party screening partner.'
  });
  assert.equal(heur.status, 'blocked');
});

test('post-registration temporary Cloudflare loading check returns challenge_pending and NEVER closes or marks blocked', async () => {
  const cfLoading = classifyResponseHeuristic({
    title: 'Just a moment...',
    bodyText: 'Checking if the site connection is secure. Performing security verification...'
  });
  assert.equal(cfLoading.status, 'challenge_pending');

  let finalized = 0;
  let routeCount = 0;
  const manager = new CamoufoxManager({
    onOutcome: async () => { finalized++; },
    resolveRoute: async () => {
      routeCount++;
      return { profileId: 'gw', name: 'Gateway', scheme: 'socks5', ip: '1.1.1.1', priorityIndex: 0 };
    },
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://example.com/register',
          goto: async () => {},
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    fillPage: async () => ({ filledCount: 3, configCount: 3, aiCount: 0 }),
    submitAndClassify: async () => ({
      clicked: true,
      outcome: { status: 'challenge_pending', reason: 'Temporary Cloudflare check is still loading.' }
    })
  });

  await manager.start({
    id: 'cfg-cf-post',
    sequenceNumber: 1,
    name: 'CfPostSite',
    targetUrl: 'https://example.com/register',
    status: 'not_started',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway' },
      { profileId: 'vps', profileName: 'VPS' }
    ]
  });

  assert.equal(manager.isRunning(), true, 'Browser must stay open while Cloudflare check is loading');
  assert.equal(routeCount, 1, 'Must NOT rotate proxy during temporary Cloudflare loading check');
  assert.equal(finalized, 0, 'Must NOT mark config as blocked during temporary Cloudflare loading check');
  assert.equal(manager.waitingForManualSubmit, true);
  await manager.stop();
});

test('CorvetteForum newsletter box with Privacy Policy / withdraw consent checkbox is NEVER classified as registration or ToS', async () => {
  // 1. inferFieldRole must classify newsletter email-opt-in checkbox (even with "agree" + "Privacy Policy") as marketing_consent!
  const marketingRole = inferFieldRole({
    tag: 'input',
    type: 'checkbox',
    name: 'newsletter_consent',
    id: 'newsletter_consent',
    label: 'I agree to receive emails from the site. I can unsubscribe anytime to withdraw my consent. Read our Privacy Policy for more info.'
  });
  assert.equal(marketingRole, 'marketing_consent');

  // Genuine registration Terms checkbox still returns tos_consent!
  const tosRole = inferFieldRole({
    tag: 'input',
    type: 'checkbox',
    name: 'agree',
    id: 'agree',
    label: 'I have read and agreed to the Terms of Service and Privacy Policy.'
  });
  assert.equal(tosRole, 'tos_consent');

  // 2. classifyFormCandidate must reject newsletter box even when class="newsletter-signup" AND checkbox mentions "agree" + "Privacy Policy"!
  const cfNewsletter = classifyFormCandidate({
    inModal: false,
    action: '/newsletter-signup',
    className: 'newsletter-signup-form',
    heading: 'Receive the Latest News from CorvetteForum',
    submitTexts: ['Subscribe'],
    bodyText: 'Receive the Latest News from CorvetteForum I agree to receive emails from the site. I can unsubscribe anytime to withdraw my consent. Read our Privacy Policy for more info.',
    controls: [
      { tag: 'input', type: 'email', name: 'email', placeholder: 'Email Address' },
      { tag: 'input', type: 'checkbox', name: 'consent', label: 'I agree to receive emails from the site. I can unsubscribe anytime to withdraw my consent. Read our Privacy Policy for more info.' }
    ]
  });
  assert.equal(cfNewsletter.kind, 'other');

  // 3. Even if AI throws an HTTP error on homepage with newsletter + REGISTER, discovery clicks REGISTER and NEVER fills the newsletter!
  const page = createStatefulMockPage([
    {
      url: 'https://www.corvetteforum.com/',
      title: 'CorvetteForum',
      containers: [
        {
          formIndex: 0,
          inModal: false,
          action: '/newsletter-signup',
          className: 'newsletter-signup',
          heading: 'Receive the Latest News from CorvetteForum',
          submitTexts: ['Subscribe'],
          bodyText: 'Receive the Latest News from CorvetteForum I agree to receive emails from the site. I can unsubscribe anytime to withdraw my consent. Read our Privacy Policy for more info.',
          controls: [
            { tag: 'input', type: 'email', name: 'email', placeholder: 'Email Address' },
            { tag: 'input', type: 'checkbox', name: 'consent', label: 'I agree to receive emails from the site. I can unsubscribe anytime to withdraw my consent. Read our Privacy Policy for more info.' }
          ]
        }
      ],
      clickables: [
        { key: 'hdr_reg', tag: 'a', text: 'REGISTER', href: '/forums/register.php', inHeader: true, nextState: 1 },
        { key: 'sub_btn', tag: 'button', text: 'Subscribe', nextState: 0 }
      ]
    },
    {
      url: 'https://www.corvetteforum.com/forums/register.php',
      title: 'Register - CorvetteForum',
      containers: [
        {
          formIndex: 0,
          inModal: false,
          action: '/forums/register.php?do=addmember',
          heading: 'Register',
          submitTexts: ['Complete Registration'],
          controls: [
            { tag: 'input', type: 'text', name: 'username', label: 'Username' },
            { tag: 'input', type: 'email', name: 'email', label: 'Email' },
            { tag: 'input', type: 'password', name: 'password', label: 'Password' }
          ]
        }
      ],
      clickables: []
    }
  ]);

  const progress = [];
  const res = await discoverRegistrationForm(page, {
    aiSettings: { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'test-key' },
    onProgress: note => progress.push(note),
    fetchFn: async () => ({ ok: false, status: 400, text: async () => 'Invalid key' })
  });
  assert.equal(res.found, true);
  assert.deepEqual(page.clickedKeys, ['hdr_reg']);
  assert.ok(progress.some(p => /AI warning/i.test(p)), 'AI error must be surfaced transparently');

  // 4. CamoufoxManager NEVER falls through to fillPage when discoverPage throws, AND runs discoverPage on fillNow() (Refill)!
  let discoverCalls = 0;
  let fillCalls = 0;
  const mgr = new CamoufoxManager({
    resolveRoute: async () => ({ profileId: 'direct', name: 'Direct', scheme: 'direct', ip: '1.2.3.4', priorityIndex: 0 }),
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://www.corvetteforum.com/',
          goto: async () => {},
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    discoverPage: async () => {
      discoverCalls++;
      throw Error('Simulated discovery crash');
    },
    fillPage: async () => {
      fillCalls++;
      return { filledCount: 2, configCount: 2, aiCount: 0 };
    }
  });

  await mgr.start({
    id: 'cfg-no-fallthrough',
    sequenceNumber: 1,
    name: 'CorvetteForum',
    targetUrl: 'https://www.corvetteforum.com/',
    status: 'not_started'
  });
  assert.equal(discoverCalls, 1);
  assert.equal(fillCalls, 0, 'Must NEVER fall through to fillPage when discoverPage throws');
  assert.match(mgr.getState().message, /Page evaluation error: Simulated discovery crash/);

  await mgr.fillNow();
  assert.equal(discoverCalls, 2, 'Refill / Continue MUST still run discoverPage (AI evaluation) instead of skipping straight to fillPage');
  assert.equal(fillCalls, 0);
  await mgr.stop();
});

test('Browser connection timeout ("Problem loading page / The connection has timed out") rotates as blocked', async () => {
  // 1. Discovery immediately marks Firefox neterror page as blocked (no wasted click on Try Again!)
  const timeoutPage = createStatefulMockPage([
    {
      url: 'https://camaro5.com/',
      title: 'Problem loading page',
      bodySnippet: 'The connection has timed out. The server at camaro5.com is taking too long to respond. Try Again',
      containers: [],
      clickables: [{ key: 'retry', tag: 'button', text: 'Try Again', nextState: 0 }]
    }
  ]);
  const discRes = await discoverRegistrationForm(timeoutPage, {
    aiSettings: { enabled: true, provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', apiKey: 'test-key' }
  });
  assert.equal(discRes.found, false);
  assert.equal(discRes.kind, 'blocked');
  assert.deepEqual(timeoutPage.clickedKeys, []);

  // 2. page.goto throwing NS_ERROR_NET_TIMEOUT automatically rotates Gateway -> VPS -> Direct!
  const tried = [];
  const mgr = new CamoufoxManager({
    resolveRoute: async (_cfg, _prog, { startIndex = 0 } = {}) => {
      tried.push(startIndex);
      return {
        profileId: startIndex === 0 ? 'gw' : 'vps',
        name: startIndex === 0 ? 'Gateway Proxy' : 'VPS Proxy',
        scheme: 'socks5',
        ip: startIndex === 0 ? '1.1.1.1' : '2.2.2.2',
        priorityIndex: startIndex
      };
    },
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://camaro5.com/',
          goto: async () => {
            if (tried.length === 1) throw Error('page.goto: NS_ERROR_NET_TIMEOUT at https://camaro5.com/');
          },
          evaluate: async () => false,
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    discoverPage: async () => ({ found: true, kind: 'registration', inModal: false, steps: [] }),
    fillPage: async () => ({ filledCount: 3, configCount: 3, aiCount: 0 })
  });

  await mgr.start({
    id: 'cfg-camaro-timeout',
    sequenceNumber: 1,
    name: 'Camaro5',
    targetUrl: 'https://camaro5.com/',
    status: 'not_started',
    connectionPriority: [
      { profileId: 'gw', profileName: 'Gateway Proxy' },
      { profileId: 'vps', profileName: 'VPS Proxy' }
    ]
  });
  assert.deepEqual(tried, [0, 1], 'NS_ERROR_NET_TIMEOUT on route #1 must rotate automatically to route #2');
  await mgr.stop();
});

test('Concurrent duplicate blocked events during VPS -> Direct rotation never clobber Direct (primary), and open form rules are never false-blocked', async () => {
  // 1. Open registration form mentioning spammers/VPN in forum rules is NEVER classified as blocked by heuristic
  const openFormWithSpamRule = classifyResponseHeuristic({
    title: 'Register - Forum',
    stillHasRegForm: true,
    bodyText: 'Create your account. Note: We have a strict policy against spammers and VPN/proxy abusers. Username Email Password'
  });
  assert.equal(openFormWithSpamRule.status, 'needs_attention');

  // 2. Duplicate blocked triggers on VPS Proxy only rotate ONCE to Direct (primary), NOT straight to Secondary!
  const launchedModes = [];
  let activeBrowserRef = null;
  const mgr = new CamoufoxManager({
    resolveRoute: async (_cfg, _prog, { startIndex = 0, directOnly = false } = {}) => {
      if (directOnly) {
        launchedModes.push('direct-secondary');
        return { profileId: 'direct', name: 'Direct', scheme: 'direct', ip: '9.9.9.9', priorityIndex: 2 };
      }
      const names = ['Gateway', 'VPS', 'Direct'];
      launchedModes.push(`${names[startIndex]}-primary`);
      return {
        profileId: names[startIndex].toLowerCase(),
        name: names[startIndex],
        scheme: startIndex === 2 ? 'direct' : 'socks5',
        ip: `1.1.1.${startIndex + 1}`,
        priorityIndex: startIndex
      };
    },
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => {
        const b = {
          isConnected: () => true,
          once: () => {},
          contexts: () => [],
          newPage: async () => ({
            url: () => 'https://example.com/register',
            goto: async () => {},
            on: () => {},
            once: () => {}
          }),
          close: async () => {}
        };
        activeBrowserRef = b;
        return b;
      }
    }),
    discoverPage: async () => ({ found: true, kind: 'registration', inModal: false, steps: [] }),
    fillPage: async () => ({ filledCount: 3, configCount: 3, aiCount: 0 })
  });

  const cfg = {
    id: 'cfg-rot-guard',
    sequenceNumber: 1,
    name: 'Example',
    targetUrl: 'https://example.com/register',
    status: 'not_started',
    primaryEmail: 'a@proton.me',
    secondaryEmail: 'b@proton.me',
    connectionPriority: [
      { profileId: 'gateway', profileName: 'Gateway' },
      { profileId: 'vps', profileName: 'VPS' },
      { profileId: 'direct', profileName: 'Direct' }
    ]
  };

  await mgr.start(cfg);
  assert.deepEqual(launchedModes, ['Gateway-primary']);

  // Trigger TWO concurrent blocked outcomes on Gateway before rotation finishes
  const dyingBrowser = activeBrowserRef;
  const r1 = await mgr.applyClassifiedOutcome({ status: 'blocked', reason: 'Blocked 1' }, cfg, dyingBrowser, '#1 · Example', 'Gateway (SOCKS5)', { inTransition: false });
  const r2 = await mgr.applyClassifiedOutcome({ status: 'blocked', reason: 'Blocked 2 (stale duplicate)' }, cfg, dyingBrowser, '#1 · Example', 'Gateway (SOCKS5)', { inTransition: false });
  assert.equal(r1.rotating, true);
  assert.equal(r2.handled, false, 'Second stale blocked call must be ignored while rotation is locked');

  // Wait for queued rotation to finish
  await mgr.transition;
  assert.deepEqual(launchedModes, ['Gateway-primary', 'VPS-primary'], 'Must rotate cleanly to VPS-primary once without skipping a route');
  await mgr.stop();
});

test('Auto-retry landing on vBulletin "Registration denied" (no Register button left) evaluates page and rotates instead of getting stuck', async () => {
  const tried = [];
  let submitAttempt = 0;
  const mgr = new CamoufoxManager({
    resolveRoute: async (_cfg, _prog, { startIndex = 0, directOnly = false } = {}) => {
      tried.push(directOnly ? 'direct-secondary' : `route-${startIndex}`);
      return {
        profileId: directOnly ? 'direct' : 'direct',
        name: 'DirectCON',
        scheme: 'direct',
        ip: '150.228.29.198',
        priorityIndex: startIndex
      };
    },
    loadModule: async () => ({
      installedVerStr: () => '150.0.2',
      Camoufox: async () => ({
        isConnected: () => true,
        once: () => {},
        contexts: () => [],
        newPage: async () => ({
          url: () => 'https://ls1tech.com/forums/register.php?step=addmember',
          goto: async () => {},
          waitForTimeout: async () => {},
          on: () => {},
          once: () => {}
        }),
        close: async () => {}
      })
    }),
    discoverPage: async () => ({ found: true, kind: 'registration', inModal: false, steps: [] }),
    fillPage: async () => ({ filledCount: submitAttempt === 0 ? 4 : 0, configCount: submitAttempt === 0 ? 4 : 0, aiCount: 0 }),
    submitAndClassify: async () => {
      submitAttempt++;
      if (submitAttempt === 1) {
        // First submit got transient needs_attention -> triggers auto-retry (attemptRound = 1, forceSubmit = false)
        return { clicked: true, outcome: { status: 'needs_attention', reason: 'Still loading' } };
      }
      if (submitAttempt === 2) {
        // On auto-retry, page already shows "vBulletin Message: Registration denied" -> no Register button left!
        return { clicked: false };
      }
      return { clicked: true, outcome: { status: 'waiting_for_verification', reason: 'Activation email sent.' } };
    },
    classifyPage: async () => ({
      status: 'blocked',
      reason: 'Registration denied, this forum runs an active policy of not allowing spammers.'
    })
  });

  await mgr.start({
    id: 'cfg-ls1tech',
    sequenceNumber: 37,
    name: 'LS1Tech',
    targetUrl: 'https://ls1tech.com/',
    status: 'not_started',
    primaryEmail: 'roronoa512@proton.me',
    secondaryEmail: 'anarchymaster@proton.me',
    connectionPriority: [{ profileId: 'direct', profileName: 'DirectCON' }]
  });

  assert.deepEqual(tried, ['route-0', 'direct-secondary'], 'clicked:false during auto-retry must evaluate page as blocked and rotate to Direct [Secondary]');
  await mgr.stop();
});

test('clickRegistrationSubmit waits for temporarily disabled "Complete Registration" button to enable and clicks it', async () => {
  let evalCall = 0;
  let clicked = false;
  const mockPage = {
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    evaluate: async fn => {
      const src = String(fn);
      if (src.includes('BTN_SELECTOR')) {
        evalCall++;
        // First 2 checks: button is still disabled while username/password AJAX validates; 3rd check: enabled!
        return { label: 'Complete Registration', disabled: evalCall < 3 };
      }
      return false;
    },
    locator: () => ({
      first: () => ({
        click: async () => { clicked = true; }
      })
    })
  };

  const res = await clickRegistrationSubmit(mockPage);
  assert.equal(res.clicked, true);
  assert.equal(res.label, 'Complete Registration');
  assert.equal(clicked, true);
  assert.equal(evalCall, 3);
});
