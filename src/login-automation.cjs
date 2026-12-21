const {
  callLlmProvider,
  detectPageAntiBotGate
} = require('./ai-filler.cjs');
const {
  normalizeText,
  LOGIN_ENTRY_PATTERNS,
  LOGIN_URL_PATTERN,
  LOGIN_HEADING_OR_SUBMIT_PATTERN,
  EXCLUDED_TRIGGER_PATTERN,
  isSameSiteHref,
  classifyFormCandidate,
  collectClickableCandidates,
  waitForPageOrDomUpdate,
  inspectPageRegistrationState
} = require('./register-discovery.cjs');

const EMAIL_LOGIN_METHOD_PATTERN = /\b((log[\s-]*in|sign[\s-]*in|continue)\s+(?:with|using|by|via)\s+e-?mail|use\s+(?:your\s+)?e-?mail(\s+address)?)\b/i;
const STRICT_REGISTER_ONLY_PATTERN = /\b(register(\s+(now|here|free|today|account))?|sign[\s-]*up|create(\s+(an?|your|new|free))?\s+account|new\s+(account|member)|registracia|registrovat|registrieren)\b/i;
const STRICT_USERNAME_ONLY_PATTERN = /(vb_login_username|\buser\s*name\b|\busername\b|\bmember\s*name\b|\bscreen\s*name\b|\bdisplay\s*name\b|\bnickname\b|\blogin\s*name\b)/i;
const EMAIL_HINT_PATTERN = /(e-?mail|\bmail\b|@)/i;

function scoreLoginDiscoveryCandidate(cand, { currentUrl = '' } = {}) {
  if (!cand || typeof cand !== 'object') return { score: -100, tier: 0 };
  if (cand.isActiveTab) return { score: -100, tier: 0 };

  const text = normalizeText(cand.text || '');
  const aria = normalizeText(cand.ariaLabel || '');
  const title = normalizeText(cand.title || '');
  const href = String(cand.href || '').trim();
  const label = [text, aria, title].filter(Boolean).join(' ').trim();
  const hrefNorm = normalizeText(href);

  if (!label && !href) return { score: -100, tier: 0 };
  if (!isSameSiteHref(href, currentUrl)) return { score: -100, tier: 0 };
  if (EXCLUDED_TRIGGER_PATTERN.test(label) || EXCLUDED_TRIGGER_PATTERN.test(hrefNorm)) {
    return { score: -100, tier: 0 };
  }

  let score = 0;
  let tier = 0;

  if (EMAIL_LOGIN_METHOD_PATTERN.test(label)) {
    score = 135;
    tier = 1;
  } else if (LOGIN_ENTRY_PATTERNS.some(re => re.test(label))) {
    const combinedWithRegister = STRICT_REGISTER_ONLY_PATTERN.test(label);
    score = combinedWithRegister ? 98 : 118;
    tier = 1;
  } else if (LOGIN_URL_PATTERN.test(hrefNorm)) {
    score = 92;
    tier = 1;
  } else if (STRICT_REGISTER_ONLY_PATTERN.test(label)) {
    return { score: -80, tier: 0 };
  } else if (/\b(my\s+account|account|member\s+area|sign\s+in|log\s+in)\b/i.test(label)) {
    score = 55;
    tier = 2;
  } else {
    return { score: 0, tier: 0 };
  }

  if (cand.inModal) score += 40;
  else if (cand.hasOpenModal) score -= 25;
  if (cand.inHeader) score += 22;
  if (cand.isOverlayTrigger) score += 12;
  if (cand.isTab) score += 10;
  if (cand.inFooter) score -= 40;
  if (cand.inMainArticle) score -= 50;
  if (label.length > 45) score -= 18;

  return { score, tier };
}

function findBestLoginFormContainer(state) {
  const containers = Array.isArray(state?.containers) ? state.containers : [];
  let best = null;

  for (const container of containers) {
    const controls = Array.isArray(container.controls) ? container.controls : [];
    const res = classifyFormCandidate({ ...container, pageUrl: state?.pageUrl || '' });
    if (res.kind === 'registration') continue;

    const passwordCount = controls.filter(c => String(c.type || '').toLowerCase() === 'password').length;
    const hasIdentifier = controls.some(c => {
      const t = String(c.type || '').toLowerCase();
      return ['email', 'text'].includes(t) && String(c.tag || '').toLowerCase() === 'input';
    });

    const headingAndSubmit = normalizeText([container.heading, ...(container.submitTexts || [])].join(' '));
    const isStep1EmailLogin = passwordCount === 0 && hasIdentifier && controls.length <= 3 &&
      (LOGIN_HEADING_OR_SUBMIT_PATTERN.test(headingAndSubmit) || LOGIN_URL_PATTERN.test(state?.pageUrl || '')) &&
      !STRICT_REGISTER_ONLY_PATTERN.test(headingAndSubmit);

    const isDirectLoginForm = res.kind === 'login' || (passwordCount === 1 && hasIdentifier && res.kind !== 'pre_registration_gate');
    if (!isDirectLoginForm && !isStep1EmailLogin) continue;

    let score = (isDirectLoginForm ? 100 : 60) + (res.confidence || 0);
    if (container.inModal) score += 60;
    else if (!container.inHeaderOrNav) score += 35;
    else score -= 10; // Header quick-login is valid, just ranked below modal/main login form

    if (!best || score > best.score) {
      best = {
        formIndex: container.formIndex,
        inModal: Boolean(container.inModal),
        inHeaderOrNav: Boolean(container.inHeaderOrNav),
        hasPassword: passwordCount > 0,
        step1EmailOnly: isStep1EmailLogin,
        score,
        heading: container.heading || ''
      };
    }
  }

  return best;
}

async function evaluateLoginStepWithAi(state, candidates, aiSettings, { fetchFn, signal } = {}) {
  if (!aiSettings || aiSettings.enabled === false || !aiSettings.provider || aiSettings.provider === 'builtin') {
    return null;
  }

  const pageUrl = state?.pageUrl || '';
  const pageTitle = String(state?.pageTitle || '').slice(0, 160);
  const pageSummary = String(state?.pageSummary || '').slice(0, 1200);

  const visibleForms = (state?.containers ?? []).slice(0, 10).map((c, idx) => ({
    formIndex: Number.isInteger(c.formIndex) ? c.formIndex : idx,
    inModal: Boolean(c.inModal) || undefined,
    inHeaderOrNav: Boolean(c.inHeaderOrNav) || undefined,
    heading: String(c.heading || '').slice(0, 120) || undefined,
    submitButtons: (c.submitTexts || []).slice(0, 4),
    fields: (c.controls || []).slice(0, 10).map(ctrl => {
      const lbl = ctrl.label || ctrl.placeholder || ctrl.name || ctrl.id || ctrl.type;
      return `${lbl} (${ctrl.type || ctrl.tag})`;
    }),
    excerpt: String(c.bodyText || '').slice(0, 180)
  }));

  const filtered = candidates.filter(c => {
    const lbl = normalizeText([c.text, c.ariaLabel, c.title].filter(Boolean).join(' '));
    if (!lbl && !c.href) return false;
    if (c.isActiveTab) return false;
    if (!isSameSiteHref(c.href, pageUrl)) return false;
    if (EXCLUDED_TRIGGER_PATTERN.test(lbl)) return false;
    return true;
  });

  const shortlist = [...filtered]
    .sort((a, b) => scoreLoginDiscoveryCandidate(b, { currentUrl: pageUrl }).score - scoreLoginDiscoveryCandidate(a, { currentUrl: pageUrl }).score)
    .slice(0, 30);

  const compactClickables = shortlist.map(c => ({
    key: c.key,
    text: (c.text || c.ariaLabel || c.title || '').slice(0, 70),
    href: (c.href || '').slice(0, 110) || undefined,
    inModal: c.inModal || undefined,
    inHeader: c.inHeader || undefined
  }));

  const prompt = [
    'You are controlling a browser to LOG IN to an existing forum/website account (NOT register a new account).',
    'Inspect the current page, visible forms, and clickable elements. Return ONE JSON action:',
    '- {"action":"fill_login","formIndex":<number>,"reason":"short"} -> A LOGIN form is visible right now (email/username + password, or step-1 email login). NEVER pick a registration, search, or newsletter form.',
    '- {"action":"click","key":"<clickable key>","reason":"short"} -> Click a Log in / Sign in / Continue with email button or link to open the login form.',
    '- {"action":"already_logged_in","reason":"short"} -> The user is already signed in (shows username/profile menu/Log out and no login form).',
    '- {"action":"wait","reason":"short"} -> Cloudflare / anti-bot interstitial is loading.',
    '- {"action":"blocked","reason":"short"} -> Hard IP/ASN block or Access Denied page.',
    '- {"action":"stop","reason":"short"} -> No login option exists on this page.',
    'RULES: Prefer email/password login over OAuth (Google/Facebook/Apple). Never click Register/Sign up unless it is a combined "Log in / Register" menu trigger.',
    '',
    'Page:',
    JSON.stringify({ url: pageUrl, title: pageTitle, summary: pageSummary, visibleForms, clickables: compactClickables }),
    'Return ONLY valid JSON.'
  ].join('\n');

  try {
    const res = await callLlmProvider(aiSettings, prompt, { fetchFn, signal });
    const parsed = res?.parsed;
    if (!parsed || typeof parsed !== 'object') return null;
    const action = String(parsed.action || '').trim().toLowerCase();
    const reason = String(parsed.reason || '').trim().slice(0, 160);
    if (action === 'fill_login') {
      const idx = Number.isInteger(parsed.formIndex) ? parsed.formIndex : Number.parseInt(parsed.formIndex, 10);
      if (Number.isInteger(idx) && visibleForms.some(f => f.formIndex === idx)) {
        const picked = visibleForms.find(f => f.formIndex === idx);
        return { action: 'fill_login', formIndex: idx, inModal: Boolean(picked?.inModal), reason };
      }
      return null;
    }
    if (action === 'click' && parsed.key) {
      const cand = shortlist.find(c => c.key === String(parsed.key).trim());
      if (cand) return { action: 'click', cand, reason };
      return null;
    }
    if (['already_logged_in', 'wait', 'blocked', 'stop'].includes(action)) {
      return { action, reason };
    }
    return null;
  } catch {
    return null;
  }
}

async function dismissCookieBannerIfPresent(page) {
  if (!page || typeof page.evaluate !== 'function') return false;
  return page.evaluate(() => {
    const isVisible = el => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    const selectors = [
      '#onetrust-accept-btn-handler',
      '.onetrust-close-btn-handler',
      'button[id*="accept-cookie" i]',
      'button[class*="accept-cookie" i]',
      '[aria-label*="accept all" i]',
      '.fc-cta-consent',
      '.qc-cmp2-summary-buttons button[mode="primary"]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && isVisible(btn)) {
        btn.click();
        return true;
      }
    }
    return false;
  }).catch(() => false);
}

async function setInputValueResilient(page, selector, value) {
  const strVal = String(value ?? '');
  try {
    const loc = page.locator(selector).first();
    await loc.click({ timeout: 2500 }).catch(() => {});
    await loc.fill(strVal, { timeout: 3500 });
    const actual = await loc.inputValue({ timeout: 1500 }).catch(() => null);
    if (actual === strVal) return true;
  } catch {
    // Fall back to direct native DOM setter
  }

  return page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    el.focus?.();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return el.value === val;
  }, { sel: selector, val: strVal }).catch(() => false);
}

/**
 * Inspect the target login form, decide email vs username for the identifier field
 * (preferring email by default, only using username on strictly username-only inputs like vBulletin),
 * fill identifier + password, and optionally check "Remember me".
 */
async function fillLoginForm(page, credentials, { formIndex = null } = {}) {
  const email = String(credentials?.email || '').trim();
  const username = String(credentials?.username || '').trim();
  const password = String(credentials?.password || '');

  const fields = await page.evaluate(targetIdx => {
    const isVisible = el => {
      if (!el || el.disabled || el.readOnly) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const getLabel = el => {
      const parts = [];
      if (el.id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl) parts.push(lbl.innerText || lbl.textContent || '');
      }
      const wrap = el.closest('label');
      if (wrap) parts.push(wrap.innerText || wrap.textContent || '');
      if (el.getAttribute('aria-label')) parts.push(el.getAttribute('aria-label'));
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    };

    document.querySelectorAll('[data-pd-login-field]').forEach(el => el.removeAttribute('data-pd-login-field'));

    let root = targetIdx !== null && targetIdx !== undefined
      ? document.querySelector(`[data-pd-form-idx="${targetIdx}"]`)
      : null;

    if (!root) {
      const forms = Array.from(document.querySelectorAll('form')).filter(isVisible);
      root = forms.find(f => Array.from(f.querySelectorAll('input[type="password"]')).some(isVisible))
        || forms.find(f => Array.from(f.querySelectorAll('input[type="email"]')).some(isVisible))
        || document;
    }

    const inputs = Array.from(root.querySelectorAll('input')).filter(el => {
      const t = (el.type || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'image', 'reset', 'file', 'radio'].includes(t)) return false;
      return isVisible(el);
    });

    const out = [];
    let idx = 0;
    for (const el of inputs) {
      const key = `lf${idx++}`;
      el.setAttribute('data-pd-login-field', key);
      out.push({
        key,
        type: (el.type || 'text').toLowerCase(),
        name: el.name || '',
        id: el.id || '',
        placeholder: el.placeholder || '',
        autocomplete: el.getAttribute('autocomplete') || '',
        label: getLabel(el),
        checked: Boolean(el.checked)
      });
    }
    return out;
  }, formIndex);

  let filledIdentifier = false;
  let identifierUsed = '';
  let filledPassword = false;
  let hasPasswordField = false;

  const passwordFields = fields.filter(f => f.type === 'password');
  hasPasswordField = passwordFields.length > 0;

  const candidateIdFields = fields.filter(f => ['email', 'text'].includes(f.type));
  const emailField = candidateIdFields.find(f => f.type === 'email');
  const otherIdField = candidateIdFields.find(f => {
    if (f === emailField) return false;
    const sig = normalizeText([f.name, f.id, f.placeholder, f.label, f.autocomplete].join(' '));
    // Skip search/captcha/otp inputs
    if (/(search|captcha|code|otp|token|pin|query)/i.test(sig) && !/(login|user|email|mail|account)/i.test(sig)) {
      return false;
    }
    return true;
  });

  if (emailField && email) {
    const ok = await setInputValueResilient(page, `[data-pd-login-field="${emailField.key}"]`, email);
    if (ok) {
      filledIdentifier = true;
      identifierUsed = email;
    }
  } else if (otherIdField) {
    const sig = normalizeText([otherIdField.name, otherIdField.id, otherIdField.placeholder, otherIdField.label, otherIdField.autocomplete].join(' '));
    const strictlyUsernameOnly = STRICT_USERNAME_ONLY_PATTERN.test(sig) && !EMAIL_HINT_PATTERN.test(sig);
    const chosenVal = strictlyUsernameOnly && username ? username : (email || username);
    if (chosenVal) {
      const ok = await setInputValueResilient(page, `[data-pd-login-field="${otherIdField.key}"]`, chosenVal);
      if (ok) {
        filledIdentifier = true;
        identifierUsed = chosenVal;
      }
    }
  }

  if (passwordFields.length && password) {
    const ok = await setInputValueResilient(page, `[data-pd-login-field="${passwordFields[0].key}"]`, password);
    if (ok) filledPassword = true;
  }

  // Optionally check "Remember me" / "Stay logged in" checkbox inside the login form
  for (const box of fields.filter(f => f.type === 'checkbox' && !f.checked)) {
    const sig = normalizeText([box.name, box.id, box.label].join(' '));
    if (/(remember|stay\s+logged|keep\s+me\s+(logged|signed)|stay\s+signed|auto\s*login|zapamat)/i.test(sig)) {
      await page.locator(`[data-pd-login-field="${box.key}"]`).first().click({ force: true, timeout: 1500 }).catch(() => {});
      break;
    }
  }

  return { filledIdentifier, identifierUsed, filledPassword, hasPasswordField };
}

async function clickLoginSubmit(page, { formIndex = null } = {}) {
  const gate = await detectPageAntiBotGate(page).catch(() => ({ detected: false }));
  if (gate?.detected) {
    return { clicked: false, pausedForAntiBot: true, reason: gate.reason || 'Complete verification / CAPTCHA to finish login.' };
  }

  const targetKey = await page.evaluate(targetIdx => {
    const isVisible = el => {
      if (!el || el.disabled) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 4 && r.height > 4;
    };
    document.querySelectorAll('[data-pd-login-submit]').forEach(el => el.removeAttribute('data-pd-login-submit'));

    let root = targetIdx !== null && targetIdx !== undefined
      ? document.querySelector(`[data-pd-form-idx="${targetIdx}"]`)
      : null;
    if (!root) {
      const passEl = document.querySelector('[data-pd-login-field]');
      root = passEl?.closest('form') || passEl?.closest('[role="dialog"], .modal, .overlay') || document;
    }

    const buttons = Array.from(root.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]')).filter(isVisible);
    let best = null;
    let bestScore = -1;
    for (const btn of buttons) {
      const type = (btn.getAttribute('type') || '').toLowerCase();
      const txt = (btn.innerText || btn.value || btn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (/(forgot|reset|cancel|close|register|sign\s*up|google|facebook|apple|show\s*password|hide\s*password)/i.test(txt)) continue;
      let score = 0;
      if (type === 'submit' || (btn.tagName === 'BUTTON' && !type)) score += 40;
      if (/\b(log[\s-]*in|sign[\s-]*in|continue|next|submit|prihlasit|anmelden|connexion|entrar|войти)\b/i.test(txt)) score += 60;
      if (score > bestScore) {
        bestScore = score;
        best = btn;
      }
    }
    if (!best) return null;
    best.setAttribute('data-pd-login-submit', '1');
    return '1';
  }, formIndex).catch(() => null);

  if (targetKey) {
    try {
      await page.locator('[data-pd-login-submit="1"]').first().click({ timeout: 3500 });
      return { clicked: true, pausedForAntiBot: false };
    } catch {
      try {
        await page.locator('[data-pd-login-submit="1"]').first().click({ force: true, timeout: 2000 });
        return { clicked: true, pausedForAntiBot: false };
      } catch {
        const jsClicked = await page.evaluate(() => {
          const btn = document.querySelector('[data-pd-login-submit="1"]');
          if (!btn) return false;
          btn.click();
          return true;
        }).catch(() => false);
        if (jsClicked) return { clicked: true, pausedForAntiBot: false };
      }
    }
  }

  // Fallback: press Enter inside the password or identifier field
  try {
    const passLoc = page.locator('[data-pd-login-field][type="password"]').first();
    if (await passLoc.count().catch(() => 0)) {
      await passLoc.press('Enter', { timeout: 2000 });
      return { clicked: true, pausedForAntiBot: false };
    }
  } catch {
    // ignore
  }
  return { clicked: false, pausedForAntiBot: false, reason: 'Login submit button not found — click Log in manually.' };
}

/**
 * Full automated login flow on an already-opened Camoucat page:
 * 1. Dismiss cookie banner / wait briefly if Cloudflare challenge is loading
 * 2. Discover & open the Login form (AI + heuristic fallback)
 * 3. Fill the registered email (or username on strictly username-only forms) & password
 * 4. Support 2-step logins (email -> Continue -> password -> Log in)
 * 5. Submit automatically (or pause cleanly if CAPTCHA is detected)
 */
async function runAutoLogin(page, credentials, { aiSettings = null, onProgress, fetchFn, signal = null, maxSteps = 5 } = {}) {
  const steps = [];
  const clickedSignatures = new Set();
  const hasAiProvider = Boolean(aiSettings && aiSettings.enabled !== false && aiSettings.provider && aiSettings.provider !== 'builtin');

  await dismissCookieBannerIfPresent(page);

  for (let step = 0; step <= maxSteps; step++) {
    if (signal?.aborted) {
      return { ok: false, status: 'aborted', message: 'Login aborted.', steps };
    }

    let state = null;
    for (let inspectTry = 0; inspectTry < 3; inspectTry++) {
      try {
        state = await inspectPageRegistrationState(page);
        break;
      } catch (err) {
        const isNavRace = /(execution context|navigat|detached|target closed)/i.test(String(err?.message || ''));
        if (isNavRace && inspectTry < 2) {
          await page.waitForLoadState?.('domcontentloaded', { timeout: 5000 }).catch(() => {});
          await page.waitForTimeout?.(500).catch(() => {});
          continue;
        }
        return { ok: false, status: 'error', message: err?.message || 'Could not inspect page.', steps };
      }
    }
    if (!state) return { ok: false, status: 'error', message: 'Could not inspect page.', steps };

    if (state.kind === 'blocked') {
      return { ok: false, status: 'blocked', message: state.reason || 'Access denied / connection failed.', steps };
    }

    if (state.kind === 'challenge') {
      onProgress?.('Waiting for Cloudflare / security check…');
      await page.waitForTimeout?.(3000).catch(() => {});
      continue;
    }

    // Check heuristic login form first (prioritizing modal/main login forms)
    const heuristicLoginForm = findBestLoginFormContainer(state);
    let candidates = [];
    try {
      candidates = await collectClickableCandidates(page);
    } catch {
      candidates = [];
    }
    const currentUrl = state.pageUrl || (typeof page.url === 'function' ? String(page.url() || '') : '');
    const sigOf = c => `${normalizeText(c.text || c.ariaLabel || c.title)}|${(c.href || '').toLowerCase()}|${c.inModal ? 'm' : 'p'}`;
    const unclicked = candidates.filter(c => !clickedSignatures.has(sigOf(c)));

    let targetLoginForm = null;
    let clickCandidate = null;

    // If a full modal/main login form with password is already open, fill it directly!
    if (heuristicLoginForm && heuristicLoginForm.hasPassword && !heuristicLoginForm.inHeaderOrNav) {
      targetLoginForm = heuristicLoginForm;
    } else if (hasAiProvider) {
      onProgress?.('AI is locating the login form…');
      const decision = await evaluateLoginStepWithAi({ ...state, pageUrl: currentUrl }, unclicked, aiSettings, { fetchFn, signal });
      if (decision?.action === 'fill_login') {
        targetLoginForm = { formIndex: decision.formIndex, inModal: decision.inModal };
      } else if (decision?.action === 'already_logged_in') {
        return { ok: true, status: 'already_logged_in', message: decision.reason || 'Already logged in.', steps };
      } else if (decision?.action === 'blocked') {
        return { ok: false, status: 'blocked', message: decision.reason || 'Access denied.', steps };
      } else if (decision?.action === 'wait') {
        onProgress?.('Waiting for security check…');
        await page.waitForTimeout?.(3000).catch(() => {});
        continue;
      } else if (decision?.action === 'click' && decision.cand) {
        clickCandidate = decision.cand;
      }
    }

    if (!targetLoginForm && !clickCandidate) {
      if (heuristicLoginForm) {
        targetLoginForm = heuristicLoginForm;
      } else {
        const scored = unclicked
          .map(cand => ({ cand, ...scoreLoginDiscoveryCandidate(cand, { currentUrl }) }))
          .filter(x => x.score > 0)
          .sort((a, b) => b.score - a.score);
        clickCandidate = scored[0]?.cand ?? null;
      }
    }

    if (targetLoginForm) {
      onProgress?.(`Filling login credentials (${credentials.email || credentials.username})…`);
      const filled = await fillLoginForm(page, credentials, { formIndex: targetLoginForm.formIndex });
      if (!filled.filledIdentifier && !filled.filledPassword) {
        return { ok: false, status: 'not_found', message: 'Login inputs could not be filled — enter credentials manually.', steps };
      }

      const submitRes = await clickLoginSubmit(page, { formIndex: targetLoginForm.formIndex });
      if (submitRes.pausedForAntiBot) {
        return {
          ok: true,
          status: 'paused_captcha',
          message: `Login filled (${filled.identifierUsed || credentials.email}) — solve CAPTCHA & click Log in.`,
          identifierUsed: filled.identifierUsed,
          steps
        };
      }

      // Support 2-step login (Step 1 only had email -> Next/Continue -> Step 2 reveals password field!)
      if (filled.filledIdentifier && !filled.filledPassword && submitRes.clicked && step < maxSteps) {
        steps.push({ action: 'submit_step1', identifierUsed: filled.identifierUsed });
        await waitForPageOrDomUpdate(page, currentUrl, signal, { expectNav: false });
        continue;
      }

      if (!submitRes.clicked) {
        return {
          ok: true,
          status: 'filled_only',
          message: `Login filled (${filled.identifierUsed || credentials.email}) — ${submitRes.reason || 'click Log in manually.'}`,
          identifierUsed: filled.identifierUsed,
          steps
        };
      }

      steps.push({ action: 'submit_login', identifierUsed: filled.identifierUsed });
      return {
        ok: true,
        status: 'submitted',
        message: `Logged in with ${filled.identifierUsed || credentials.email}`,
        identifierUsed: filled.identifierUsed,
        steps
      };
    }

    if (!clickCandidate || step === maxSteps) {
      return { ok: false, status: 'not_found', message: 'Could not find Login button/form on this page — log in manually in Camoucat.', steps };
    }

    clickedSignatures.add(sigOf(clickCandidate));
    const chosenLabel = (clickCandidate.text || clickCandidate.ariaLabel || clickCandidate.title || 'Log in').trim().slice(0, 60);
    onProgress?.(`Opening login ("${chosenLabel}")…`);
    steps.push({ action: 'click', label: chosenLabel, href: clickCandidate.href || '' });

    const hrefVal = String(clickCandidate.href || '').trim();
    const expectNav = Boolean(clickCandidate.tag === 'a' && hrefVal && !hrefVal.startsWith('#') && !/^javascript:/i.test(hrefVal) && !clickCandidate.isOverlayTrigger);
    const navPromise = typeof page.waitForEvent === 'function'
      ? page.waitForEvent('domcontentloaded', { timeout: expectNav ? 10000 : 3000 }).then(() => true).catch(() => false)
      : null;

    let clicked = false;
    try {
      await page.locator(`[data-pd-disc="${clickCandidate.key}"]`).first().click({ timeout: 3500 });
      clicked = true;
    } catch {
      try {
        await page.locator(`[data-pd-disc="${clickCandidate.key}"]`).first().click({ force: true, timeout: 2000 });
        clicked = true;
      } catch {
        clicked = await page.evaluate(key => {
          const el = document.querySelector(`[data-pd-disc="${key}"]`);
          if (!el) return false;
          el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
          el.click?.();
          return true;
        }, clickCandidate.key).catch(() => false);
      }
    }
    if (!clicked) continue;
    await waitForPageOrDomUpdate(page, currentUrl, signal, { navPromise, expectNav });
  }

  return { ok: false, status: 'not_found', message: 'Could not complete login automatically — finish in Camoucat.', steps };
}

/**
 * Refill login credentials on the currently open Camoucat page (e.g. after the user manually
 * opened a login modal or navigated to /login). First tries filling any visible login inputs
 * immediately; if none are visible, falls back to runAutoLogin discovery from the current page.
 */
async function refillLoginOnCurrentPage(page, credentials, { aiSettings = null, onProgress, fetchFn, signal = null, autoSubmit = true, allowDiscovery = true } = {}) {
  if (!page) {
    return { ok: false, status: 'error', message: 'Login browser tab is no longer open.' };
  }
  await dismissCookieBannerIfPresent(page);

  let state = null;
  try {
    state = await inspectPageRegistrationState(page);
  } catch {
    state = null;
  }

  const bestForm = state ? findBestLoginFormContainer(state) : null;
  onProgress?.(`Filling login credentials (${credentials.email || credentials.username})…`);

  // Try filling visible login inputs immediately (even if it's a custom SPA modal without a <form> tag)
  const filled = await fillLoginForm(page, credentials, { formIndex: bestForm?.formIndex ?? null });
  if (filled.filledIdentifier || filled.filledPassword) {
    if (!autoSubmit) {
      return {
        ok: true,
        status: 'filled_only',
        message: `Filled login credentials (${filled.identifierUsed || credentials.email}) — click Log in when ready.`,
        identifierUsed: filled.identifierUsed
      };
    }

    const prevUrl = typeof page.url === 'function' ? String(page.url() || '') : '';
    const submitRes = await clickLoginSubmit(page, { formIndex: bestForm?.formIndex ?? null });
    if (submitRes.pausedForAntiBot) {
      return {
        ok: true,
        status: 'paused_captcha',
        message: `Login filled (${filled.identifierUsed || credentials.email}) — solve CAPTCHA & click Log in.`,
        identifierUsed: filled.identifierUsed
      };
    }

    // 2-step login: Step 1 only filled email -> clicked Continue -> now fill password on Step 2!
    if (filled.filledIdentifier && !filled.filledPassword && submitRes.clicked) {
      await waitForPageOrDomUpdate(page, prevUrl, signal, { expectNav: false });
      const step2 = await fillLoginForm(page, credentials, { formIndex: null });
      if (step2.filledPassword) {
        const submit2 = await clickLoginSubmit(page, { formIndex: null });
        if (submit2.pausedForAntiBot) {
          return {
            ok: true,
            status: 'paused_captcha',
            message: `Login filled (${filled.identifierUsed || credentials.email}) — solve CAPTCHA & click Log in.`,
            identifierUsed: filled.identifierUsed
          };
        }
        return {
          ok: true,
          status: submit2.clicked ? 'submitted' : 'filled_only',
          message: submit2.clicked
            ? `Logged in with ${filled.identifierUsed || credentials.email}`
            : `Password filled — ${submit2.reason || 'click Log in manually.'}`,
          identifierUsed: filled.identifierUsed
        };
      }
    }

    if (!submitRes.clicked) {
      return {
        ok: true,
        status: 'filled_only',
        message: `Login filled (${filled.identifierUsed || credentials.email}) — ${submitRes.reason || 'click Log in manually.'}`,
        identifierUsed: filled.identifierUsed
      };
    }

    return {
      ok: true,
      status: 'submitted',
      message: `Logged in with ${filled.identifierUsed || credentials.email}`,
      identifierUsed: filled.identifierUsed
    };
  }

  if (allowDiscovery) {
    return runAutoLogin(page, credentials, { aiSettings, onProgress, fetchFn, signal, maxSteps: 4 });
  }
  return {
    ok: false,
    status: 'not_found',
    message: 'No visible login inputs on current page — open the login form and click Refill Login.'
  };
}

module.exports = {
  scoreLoginDiscoveryCandidate,
  findBestLoginFormContainer,
  fillLoginForm,
  clickLoginSubmit,
  runAutoLogin,
  refillLoginOnCurrentPage
};
