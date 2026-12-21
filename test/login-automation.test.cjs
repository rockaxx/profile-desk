const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveRegisteredRoute,
  resolveRegisteredCredentials
} = require('../src/automation.cjs');
const {
  scoreLoginDiscoveryCandidate,
  findBestLoginFormContainer,
  runAutoLogin,
  refillLoginOnCurrentPage
} = require('../src/login-automation.cjs');

test('resolveRegisteredRoute matches exact profileId, legacy route string, and Direct/VPS/Gateway routes', () => {
  const profiles = [
    { id: 'gw-1', name: 'Gateway Proxy', scheme: 'socks5' },
    { id: 'vps-1', name: 'VPS Proxy', scheme: 'socks5' },
    { id: 'dir-1', name: 'Pay Gorn', scheme: 'direct' }
  ];

  // 1. Exact structured routeProfileId match
  const r1 = resolveRegisteredRoute({
    lastResult: {
      route: 'VPS Proxy (SOCKS5 · 10.20.30.40)',
      routeProfileId: 'vps-1',
      routeName: 'VPS Proxy',
      routeScheme: 'socks5',
      routeIp: '10.20.30.40'
    }
  }, profiles);
  assert.equal(r1.profileId, 'vps-1');
  assert.equal(r1.name, 'VPS Proxy');
  assert.equal(r1.scheme, 'socks5');

  // 2. Legacy config with ONLY lastResult.route string (no routeProfileId)
  const r2 = resolveRegisteredRoute({
    lastResult: {
      route: 'Gateway Proxy (SOCKS5 · 192.255.160.240)'
    }
  }, profiles);
  assert.equal(r2.profileId, 'gw-1');
  assert.equal(r2.name, 'Gateway Proxy');
  assert.equal(r2.scheme, 'socks5');

  // 3. Direct route match (even when named "Direct (Direct)" while local direct profile is "Pay Gorn")
  const r3 = resolveRegisteredRoute({
    lastResult: {
      route: 'Direct (Direct)'
    }
  }, profiles);
  assert.equal(r3.profileId, 'dir-1');
  assert.equal(r3.scheme, 'direct');

  // 4. Config with no lastResult returns null
  assert.equal(resolveRegisteredRoute({ lastResult: null }, profiles), null);
});

test('resolveRegisteredCredentials picks the exact email, username, and password used at registration', () => {
  const cfg = {
    primaryEmail: 'main@proton.me',
    username: 'saitama540',
    password: 'MainPassword!1',
    secondaryEmail: 'sec@proton.me',
    secondaryUsername: 'saitama840',
    secondaryPassword: 'SecPassword!2',
    fallbackEmails: [
      { id: 'f1', email: 'sec@proton.me', username: 'saitama840', password: 'SecPassword!2', hasPassword: true },
      { id: 'f2', email: 'third@proton.me', username: '', password: 'ThirdPassword!3', hasPassword: true }
    ],
    lastResult: {
      credentialMode: 'fallback:1',
      registeredEmail: 'third@proton.me',
      registeredUsername: 'saitama840'
    }
  };

  const autoCreds = resolveRegisteredCredentials(cfg, 'auto');
  assert.equal(autoCreds.mode, 'fallback:1');
  assert.equal(autoCreds.label, 'Email #3');
  assert.equal(autoCreds.email, 'third@proton.me');
  assert.equal(autoCreds.username, 'saitama840');
  assert.equal(autoCreds.password, 'ThirdPassword!3');

  const primCreds = resolveRegisteredCredentials(cfg, 'primary');
  assert.equal(primCreds.email, 'main@proton.me');
  assert.equal(primCreds.password, 'MainPassword!1');

  const secCreds = resolveRegisteredCredentials(cfg, 'secondary');
  assert.equal(secCreds.email, 'sec@proton.me');
  assert.equal(secCreds.password, 'SecPassword!2');
});

test('scoreLoginDiscoveryCandidate favors Log in / Sign in with email and rejects OAuth & Register-only links', () => {
  const currentUrl = 'https://forum.example/';
  const loginLink = scoreLoginDiscoveryCandidate({
    text: 'Log in',
    href: '/login/',
    inHeader: true
  }, { currentUrl });
  const emailLogin = scoreLoginDiscoveryCandidate({
    text: 'Sign in with email',
    inModal: true
  }, { currentUrl });
  const regOnly = scoreLoginDiscoveryCandidate({
    text: 'Register',
    href: '/register/',
    inHeader: true
  }, { currentUrl });
  const oauthGoogle = scoreLoginDiscoveryCandidate({
    text: 'Continue with Google',
    inModal: true
  }, { currentUrl });

  assert.ok(emailLogin.score > loginLink.score);
  assert.ok(loginLink.score > 100);
  assert.ok(regOnly.score < 0);
  assert.ok(oauthGoogle.score < 0);
});

test('findBestLoginFormContainer picks login modal/form and ignores registration forms', () => {
  const state = {
    pageUrl: 'https://forum.example/',
    containers: [
      {
        formIndex: 0,
        inModal: false,
        inHeaderOrNav: false,
        heading: 'Register',
        submitTexts: ['Register'],
        controls: [
          { tag: 'input', type: 'email', name: 'email', label: 'Email' },
          { tag: 'input', type: 'text', name: 'username', label: 'Username' },
          { tag: 'input', type: 'password', name: 'password', autocomplete: 'new-password' },
          { tag: 'input', type: 'password', name: 'password_confirm', label: 'Confirm password' }
        ]
      },
      {
        formIndex: 1,
        inModal: true,
        inHeaderOrNav: false,
        heading: 'Log in',
        submitTexts: ['Log in'],
        hasForgotPasswordLink: true,
        controls: [
          { tag: 'input', type: 'text', name: 'login', label: 'Your name or email address' },
          { tag: 'input', type: 'password', name: 'password', label: 'Password' }
        ]
      }
    ]
  };
  const best = findBestLoginFormContainer(state);
  assert.equal(best.formIndex, 1);
  assert.equal(best.inModal, true);
  assert.equal(best.hasPassword, true);
});

test('runAutoLogin clicks Log in on homepage, fills registered email & password, and submits cleanly', async () => {
  let modalOpen = false;
  const filledValues = {};
  let submitted = false;

  const mockPage = {
    url: () => (modalOpen ? 'https://forum.example/login/' : 'https://forum.example/'),
    waitForTimeout: async () => {},
    waitForEvent: async () => false,
    evaluate: async (fn, arg) => {
      const src = String(fn);
      // 1. Cookie banner check
      if (src.includes('onetrust-accept-btn-handler')) return false;
      // 2. inspectPageRegistrationState
      if (src.includes('hasLoginMethodPicker')) {
        return {
          title: modalOpen ? 'Log in | Forum' : 'Forum Home',
          bodySnippet: modalOpen ? 'Log in to your account' : 'Welcome to Forum',
          visibleLinksCount: 10,
          hasLoginMethodPicker: false,
          containers: modalOpen
            ? [{
                formIndex: 0,
                inModal: true,
                inHeaderOrNav: false,
                action: '/login/login',
                heading: 'Log in',
                submitTexts: ['Log in'],
                bodyText: 'Your name or email address Password Stay logged in Log in',
                hasForgotPasswordLink: true,
                hasSwitchToRegisterLink: true,
                controls: [
                  { tag: 'input', type: 'text', name: 'login', label: 'Your name or email address' },
                  { tag: 'input', type: 'password', name: 'password', label: 'Password' },
                  { tag: 'input', type: 'checkbox', name: 'remember', label: 'Stay logged in' }
                ]
              }]
            : []
        };
      }
      // 3. collectClickableCandidates
      if (src.includes('data-pd-disc')) {
        return modalOpen
          ? []
          : [{
              key: 'd0',
              tag: 'a',
              type: '',
              text: 'Log in',
              ariaLabel: '',
              title: '',
              href: '/login/',
              inModal: false,
              hasOpenModal: false,
              inHeader: true,
              inFooter: false,
              inMainArticle: false,
              isOverlayTrigger: true,
              isTab: false,
              isActiveTab: false
            }];
      }
      // 4. fillLoginForm inspect inputs
      if (src.includes('data-pd-login-field')) {
        return [
          { key: 'lf0', type: 'text', name: 'login', id: 'login', placeholder: '', autocomplete: 'username', label: 'Your name or email address', checked: false },
          { key: 'lf1', type: 'password', name: 'password', id: 'pass', placeholder: '', autocomplete: 'current-password', label: 'Password', checked: false }
        ];
      }
      // 5. detectPageAntiBotGate
      if (src.includes('cf-turnstile') || src.includes('g-recaptcha') || src.includes('h-captcha')) {
        return { detected: false };
      }
      // 6. clickLoginSubmit locate button
      if (src.includes('data-pd-login-submit')) {
        return '1';
      }
      return null;
    },
    locator: sel => ({
      first: () => ({
        click: async () => {
          if (sel === '[data-pd-disc="d0"]') modalOpen = true;
          if (sel === '[data-pd-login-submit="1"]') submitted = true;
        },
        fill: async val => {
          filledValues[sel] = val;
        },
        inputValue: async () => filledValues[sel] ?? '',
        count: async () => 1,
        press: async () => { submitted = true; }
      })
    })
  };

  const res = await runAutoLogin(mockPage, {
    email: 'anarchymaster@proton.me',
    username: 'saitama540',
    password: 'Avalanche151515.#-'
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'submitted');
  assert.equal(modalOpen, true);
  assert.equal(filledValues['[data-pd-login-field="lf0"]'], 'anarchymaster@proton.me');
  assert.equal(filledValues['[data-pd-login-field="lf1"]'], 'Avalanche151515.#-');
  assert.equal(submitted, true);
});

test('refillLoginOnCurrentPage immediately fills & submits a manually opened login form and supports Fill Only', async () => {
  const filledValues = {};
  let submitCount = 0;

  const mockPage = {
    url: () => 'https://forum.example/custom-login',
    waitForTimeout: async () => {},
    waitForEvent: async () => false,
    evaluate: async fn => {
      const src = String(fn);
      if (src.includes('onetrust-accept-btn-handler')) return false;
      if (src.includes('hasLoginMethodPicker')) {
        return {
          title: 'Sign in',
          bodySnippet: 'Sign in to forum',
          visibleLinksCount: 4,
          hasLoginMethodPicker: false,
          containers: [{
            formIndex: 0,
            inModal: true,
            inHeaderOrNav: false,
            action: '/signin',
            heading: 'Sign in',
            submitTexts: ['Sign in'],
            bodyText: 'Email Password Sign in',
            hasForgotPasswordLink: true,
            controls: [
              { tag: 'input', type: 'email', name: 'email', label: 'Email' },
              { tag: 'input', type: 'password', name: 'password', label: 'Password' }
            ]
          }]
        };
      }
      if (src.includes('data-pd-login-field')) {
        return [
          { key: 'lf0', type: 'email', name: 'email', id: 'email', placeholder: '', autocomplete: 'email', label: 'Email', checked: false },
          { key: 'lf1', type: 'password', name: 'password', id: 'password', placeholder: '', autocomplete: 'current-password', label: 'Password', checked: false }
        ];
      }
      if (src.includes('cf-turnstile') || src.includes('g-recaptcha')) return { detected: false };
      if (src.includes('data-pd-login-submit')) return '1';
      return null;
    },
    locator: sel => ({
      first: () => ({
        click: async () => {
          if (sel === '[data-pd-login-submit="1"]') submitCount++;
        },
        fill: async val => { filledValues[sel] = val; },
        inputValue: async () => filledValues[sel] ?? '',
        count: async () => 1
      })
    })
  };

  // 1. Fill Only (autoSubmit: false) fills both inputs without submitting
  const fillOnly = await refillLoginOnCurrentPage(mockPage, {
    email: 'sec@proton.me',
    username: 'saitama840',
    password: 'SecPassword!2'
  }, { autoSubmit: false });
  assert.equal(fillOnly.ok, true);
  assert.equal(fillOnly.status, 'filled_only');
  assert.equal(filledValues['[data-pd-login-field="lf0"]'], 'sec@proton.me');
  assert.equal(filledValues['[data-pd-login-field="lf1"]'], 'SecPassword!2');
  assert.equal(submitCount, 0);

  // 2. Refill & Login (autoSubmit: true) fills and submits immediately
  const refillSubmit = await refillLoginOnCurrentPage(mockPage, {
    email: 'sec@proton.me',
    username: 'saitama840',
    password: 'SecPassword!2'
  }, { autoSubmit: true });
  assert.equal(refillSubmit.ok, true);
  assert.equal(refillSubmit.status, 'submitted');
  assert.equal(submitCount, 1);
});
