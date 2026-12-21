const { callLlmProvider } = require('./ai-filler.cjs');

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Strict negative exclusions — NEVER click these during registration discovery
const EXCLUDED_TRIGGER_PATTERN = /(continue\s+with|sign\s*(?:in|up)\s+(?:with|using)|log\s*in\s+(?:with|using)|register\s+(?:with|using)|connect\s+with|use)\s+(google|facebook|fb|apple|twitter|x\b|github|discord|steam|microsoft|twitch|linkedin|reddit|yahoo|amazon|vk|tiktok|openid|sso|phone|sms|mobile|passkey)|\b(google|facebook|apple|twitter|github|discord|steam|microsoft|twitch|linkedin)\s+(login|sign\s*(?:in|up)|register|auth)\b|\b(forgot|reset|lost|recover|retrieve)\s+(?:your\s+)?(password|pass|username|login|account)|\b(privacy(\s*policy)?|terms(\s*(?:of\s*(?:use|service)|and\s*conditions|&\s*conditions))?|cookie\s*(?:policy|settings|preferences)|help|faq|contact\s*us|about\s*us|advertise|advertising|donate|donation|upgrade|premium|vip|pricing|plans|subscribe|newsletter|rss|sitemap|search|log\s*out|logout|sign\s*out|signout|close|cancel|dismiss|back\s*to|go\s*back|download|app\s*store|google\s*play|dark\s*mode|light\s*mode|language)\b/i;

const EMAIL_SIGNUP_METHOD_PATTERN = /\b((sign[\s-]*up|register|create\s+(?:an?\s+)?account|continue)\s+(?:with|using|by|via)\s+e-?mail|use\s+(?:your\s+)?e-?mail(\s+address)?)\b/i;

// Tier 1: Unambiguous registration triggers (case-insensitive, normalized)
const DIRECT_REGISTER_PATTERNS = [
  EMAIL_SIGNUP_METHOD_PATTERN,
  /\b(register(\s+(now|here|free|today|account|an\s+account|new\s+account|for\s+free))?)\b/i,
  /\b(sign[\s-]*up(\s+(now|here|free|today|with\s+email|using\s+email|by\s+email|for\s+free))?)\b/i,
  /\b(create(\s+(an?|your|my|new|free))?\s+account)\b/i,
  /\b(new\s+(account|member|user|registration))\b/i,
  /\b(open(\s+an?)?\s+account|make(\s+an?)?\s+account|set\s*up(\s+an?)?\s+account|start(\s+an?)?\s+account)\b/i,
  /\b(become\s+a\s+member|member\s+registration|account\s+registration|user\s+registration|free\s+registration)\b/i,
  /\b(don'?t\s+have\s+an?\s+account|do\s+not\s+have\s+an?\s+account|no\s+account(\s+yet)?|need\s+an?\s+account|not\s+a\s+member|not\s+registered(\s+yet)?|not\s+signed\s+up|first\s+time\s+here|new\s+here|new\s+to\b)\b/i,
  // Multi-language registration phrases (normalized without accents)
  /\b(registracia|registrovat(\s+sa)?|registrace|vytvorit\s+ucet|novy\s+ucet|zalozit\s+ucet|registrieren|konto\s+erstellen|neues\s+konto|s'?inscrire|inscription|creer\s+un\s+compte|registrarse|crear(\s+una)?\s+cuenta|nueva\s+cuenta|registrati|crea(\s+un)?\s+account|rejestracja|zarejestruj(\s+sie)?|zaloz\s+konto|registreren|account\s+aanmaken|criar(\s+uma)?\s+conta|cadastrar|cadastro|регистрация|зарегистрироваться|создать\s+аккаунт)\b/i
];

// Tier 2: Ambiguous "Join / Get Started" triggers (may open Register OR Login!)
const AMBIGUOUS_JOIN_PATTERNS = [
  /\b(join(\s+(now|us|free|today|here|the\s+community|community|the\s+forum|forum|the\s+club|club|the\s+discussion|discussion|in|up))?)\b/i,
  /\b(get\s+started(\s+free|\s+now)?|start\s+now|start\s+free|pridat\s+sa|pridaj\s+sa|pridat\s+se|mitmachen|rejoindre|unirse|unete|dolacz|doe\s+mee)\b/i
];

// Tier 3: Login / Account entry triggers (to reach hidden Register inside Login modal/page)
const LOGIN_ENTRY_PATTERNS = [
  /\b(log[\s-]*in\s*(\/|or|&|\|)\s*(register|sign[\s-]*up|join))\b/i,
  /\b(sign[\s-]*in\s*(\/|or|&|\|)\s*(register|sign[\s-]*up|join))\b/i,
  /\b(log[\s-]*in|sign[\s-]*in|member\s+login|user\s+login|account\s+login)\b/i,
  /\b(my\s+account|account|guest|prihlasit(\s+sa)?|prihlasenie|prihlaseni|anmelden|einloggen|connexion|se\s+connecter|iniciar\s+sesion|acceder|accedi|zaloguj(\s+sie)?|inloggen|entrar|вход|войти)\b/i
];

const REGISTER_URL_PATTERN = /(\/register\b|\/signup\b|\/sign-up\b|\/create-?account\b|\/new-?account\b|\/join\b|register\.php|signup\.php|mode=register|action=register|do=register|view=register|tab=register|section=register|task=register)/i;
const LOGIN_URL_PATTERN = /(\/login\b|\/signin\b|\/sign-in\b|login\.php|mode=login|action=login|do=login)/i;

const REGISTRATION_HEADING_OR_SUBMIT_PATTERN = /\b(register(\s+now|\s+account|\s+for\s+free)?|complete\s+registration|finish\s+registration|sign[\s-]*up|create(\s+(an?|your|my|new|free))?\s+account|new\s+(account|member)|become\s+a\s+member|account\s+registration|member\s+registration|registracia|registrovat|registrace|vytvorit\s+ucet|registrieren|konto\s+erstellen|s'?inscrire|creer\s+un\s+compte|registrarse|crear\s+cuenta|rejestracja|zarejestruj|registreren|criar\s+conta|регистрация)\b/i;

const LOGIN_HEADING_OR_SUBMIT_PATTERN = /\b(log[\s-]*in|sign[\s-]*in|member\s+login|user\s+login|welcome\s+back|prihlasit|prihlasenie|anmelden|einloggen|connexion|se\s+connecter|iniciar\s+sesion|accedi|zaloguj|inloggen|entrar|войти|вход)\b/i;

const PRE_REG_AGREE_PATTERN = /\b(i\s+agree(\s+to\s+(these|the)\s+(terms|rules|conditions|forum\s+rules))?|i\s+have\s+read\s+and\s+agree|accept\s+(and\s+continue|terms|rules)|agree\s+(&|and)\s+(continue|proceed|register)|proceed\s+to\s+registration|continue\s+to\s+registration|i\s+am\s+(at\s+least|over)\s+\d+|over\s+\d+\s+years?\s+old|born\s+(on\s+or\s+)?before)\b/i;

const CHALLENGE_PAGE_PATTERN = /(just a moment|checking your browser|verify you are human|ddos-guard|enable javascript and cookies to continue)/i;

const HARD_ACCESS_BLOCKED_PATTERN = /(error\s*10(05|06|07|08|09|10|15|20)\b|error\s*52[0-6]\b|has\s+banned\s+the\s+autonomous\s+system\s+number|has\s+banned\s+your\s+ip|access\s+denied[\s\S]{0,200}(banned|cloudflare|ray\s*id|error\s*10\d\d|403|forbidden|blocked)|sorry,\s*you\s+have\s+been\s+blocked|you\s+are\s+unable\s+to\s+access|403\s*forbidden|problem\s+loading\s+page|the\s+connection\s+has\s+timed\s+out|taking\s+too\s+long\s+to\s+respond|unable\s+to\s+connect|the\s+connection\s+was\s+reset|the\s+proxy\s+server\s+is\s+refusing\s+connections|secure\s+connection\s+failed|pr_connect_reset_error|pr_end_of_file_error|ns_error_net_timeout|ns_error_connection_refused|ns_error_proxy_connection_refused|err_timed_out|err_connection_timed_out|err_connection_refused|err_connection_reset|err_proxy_connection_failed|502\s*bad\s*gateway|503\s*service\s*unavailable|504\s*gateway\s*timeout)/i;

/**
 * Strictly classify a candidate form / modal container as:
 * - 'registration': Confirmed registration form (NEVER a login form)
 * - 'login': Login form (e.g. username/email + password + Remember me / Forgot password / Log in)
 * - 'pre_registration_gate': Multi-step registration rules / COPPA age gate before the real fields
 * - 'other': Search, newsletter, comment, or unknown non-auth container
 */
function classifyFormCandidate(info) {
  if (!info || typeof info !== 'object') {
    return { kind: 'other', confidence: 0, score: 0, reasons: [] };
  }

  const meta = normalizeText([info.action, info.id, info.name, info.className].filter(Boolean).join(' '));
  const heading = normalizeText(info.heading || '');
  const submitText = normalizeText((info.submitTexts || []).join(' '));
  const bodyText = normalizeText(info.bodyText || '');
  const urlText = normalizeText(info.pageUrl || '');

  const controls = Array.isArray(info.controls) ? info.controls : [];
  let hasDedicatedEmail = false;
  let hasLoginIdentifier = false;
  let hasDedicatedUsername = false;
  let passwordCount = 0;
  let emailCount = 0;
  let hasNewPasswordAc = false;
  let hasCurrentPasswordAc = false;
  let hasConfirmPassword = false;
  let hasConfirmEmail = false;
  let hasDob = false;
  let hasTermsCheckbox = false;
  let hasRememberMeCheckbox = false;
  let hasRegisterExtraFields = false;

  for (const ctrl of controls) {
    const tag = String(ctrl.tag || '').toLowerCase();
    const type = String(ctrl.type || '').toLowerCase();
    const ac = normalizeText(ctrl.autocomplete || '');
    const sig = normalizeText([ctrl.name, ctrl.id, ctrl.label, ctrl.placeholder, ac].filter(Boolean).join(' '));

    if (type === 'checkbox') {
      const isMarketingBox = /(newsletter|marketing|promo|offers|unsubscribe|mailing\s+list|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?|updates)|withdraw\s+(?:my|your)\s+consent)/i.test(sig);
      if (!isMarketingBox && /(terms|tos|privacy|policy|agree|rules|consent|accept|podmienk|suhlas|18\+|code\s+of\s+conduct|guidelines)/i.test(sig)) {
        hasTermsCheckbox = true;
      }
      if (/(remember|stay\s+logged|keep\s+me\s+(logged|signed)|stay\s+signed|auto\s*login|zapamat|trvale)/i.test(sig)) {
        hasRememberMeCheckbox = true;
      }
      continue;
    }

    if (type === 'password' || ac.includes('password') || (tag !== 'select' && /\b(password|passwd|passcode|heslo|passwort)\b/i.test(sig))) {
      passwordCount++;
      if (ac === 'new-password') hasNewPasswordAc = true;
      if (ac === 'current-password') hasCurrentPasswordAc = true;
      if (/(confirm|repeat|retype|verify|again|match|password2|passwd2|pass2|pwd2|repassword|cpassword|pass_confirm|passwordconfirm|zopak)/i.test(sig)) {
        hasConfirmPassword = true;
      }
      continue;
    }

    // Detect combined login identifier ("Your name or email address", "Username or Email", "Email or Username")
    if (/(name\s+or\s+e-?mail|username\s+or\s+e-?mail|e-?mail\s+or\s+username|e-?mail\s+or\s+name|user\s+or\s+e-?mail|login\s*name\s+or\s+e-?mail|login_or_email)/i.test(sig)) {
      hasLoginIdentifier = true;
      continue;
    }

    if (type === 'email' || ac === 'email' || (tag !== 'select' && /(^|[\s_-])(e-?mail|emailaddress|mail_address|emailconfirm|confirmemail)([\s_-]|$)/i.test(sig))) {
      emailCount++;
      hasDedicatedEmail = true;
      if (/(confirm|repeat|retype|verify|again|email2|emailconfirm|confirmemail)/i.test(sig)) {
        hasConfirmEmail = true;
      }
      continue;
    }

    if (/(birth|dob|bday|date\s+of\s+birth|narod)/i.test(sig) || ac.startsWith('bday')) {
      hasDob = true;
      continue;
    }

    if (ac === 'username' || /(^|[\s_-])(username|user[\s_-]*name|display[\s_-]*name|nickname|nick|handle|screen[\s_-]*name|member[\s_-]*name|pouzivatel)([\s_-]|$)/i.test(sig)) {
      hasDedicatedUsername = true;
      continue;
    }

    if (/(location|time[\s_-]*zone|country|city|first[\s_-]*name|last[\s_-]*name|full[\s_-]*name|referral|referrer|invite\s*code|about\s*you|bio)/i.test(sig)) {
      hasRegisterExtraFields = true;
    }
  }

  if (passwordCount >= 2) hasConfirmPassword = true;
  if (emailCount >= 2) hasConfirmEmail = true;

  const hasForgotPassword = Boolean(info.hasForgotPasswordLink) ||
    /\b(forgot(\s+your)?\s+password|reset(\s+your)?\s+password|lost(\s+your)?\s+password|can'?t\s+sign\s+in|trouble\s+logging\s+in|zabudnut[ae]\s+heslo)\b/i.test(bodyText);
  const hasSwitchToRegister = Boolean(info.hasSwitchToRegisterLink) ||
    /\b(don'?t\s+have\s+an?\s+account|no\s+account(\s+yet)?|not\s+a\s+member|need\s+an?\s+account|register\s+now)\b/i.test(bodyText);

  const headingLooksRegister = REGISTRATION_HEADING_OR_SUBMIT_PATTERN.test(heading);
  const headingLooksLogin = LOGIN_HEADING_OR_SUBMIT_PATTERN.test(heading) && !headingLooksRegister;
  const submitLooksRegister = REGISTRATION_HEADING_OR_SUBMIT_PATTERN.test(submitText);
  const submitLooksLogin = LOGIN_HEADING_OR_SUBMIT_PATTERN.test(submitText) && !submitLooksRegister;
  const metaLooksRegister = /(register|signup|sign-up|create.?account|newuser|regform)/i.test(meta);
  const metaLooksLogin = /(login|signin|sign-in|auth_login)/i.test(meta) && !metaLooksRegister;

  // Compute strong registration vs strong login evidence
  let regScore = 0;
  let loginScore = 0;
  const reasons = [];

  if (hasDedicatedEmail && hasDedicatedUsername) { regScore += 45; reasons.push('email+username'); }
  else if (hasDedicatedEmail && (headingLooksRegister || submitLooksRegister || metaLooksRegister)) { regScore += 15; reasons.push('email+register-cue'); }
  if (hasConfirmPassword) { regScore += 40; reasons.push('confirm-password'); }
  if (hasConfirmEmail) { regScore += 35; reasons.push('confirm-email'); }
  if (hasNewPasswordAc) { regScore += 28; reasons.push('new-password-ac'); }
  if (hasDob) { regScore += 25; reasons.push('dob'); }
  if (hasTermsCheckbox && (hasDedicatedEmail || hasDedicatedUsername || passwordCount > 0)) { regScore += 30; reasons.push('terms+auth'); }
  if (hasRegisterExtraFields && (hasDedicatedEmail || hasDedicatedUsername || passwordCount > 0)) { regScore += 18; reasons.push('extra-profile-fields'); }
  if (headingLooksRegister) { regScore += 22; reasons.push('register-heading'); }
  if (submitLooksRegister) { regScore += 22; reasons.push('register-submit'); }
  if (metaLooksRegister) { regScore += 18; reasons.push('register-meta'); }
  if (info.inModal) { regScore += 6; }

  if (hasLoginIdentifier) { loginScore += 35; reasons.push('login-identifier'); }
  if (hasRememberMeCheckbox) { loginScore += 32; reasons.push('remember-me'); }
  if (hasCurrentPasswordAc) { loginScore += 28; reasons.push('current-password-ac'); }
  if (hasForgotPassword) { loginScore += 30; reasons.push('forgot-password'); }
  if (hasSwitchToRegister) { loginScore += 24; reasons.push('switch-to-register-prompt'); }
  if (headingLooksLogin) { loginScore += 26; reasons.push('login-heading'); }
  if (submitLooksLogin) { loginScore += 26; reasons.push('login-submit'); }
  if (metaLooksLogin) { loginScore += 22; reasons.push('login-meta'); }

  // Classic 2-field login trap: only (email OR username) + 1 password, no confirm/DOB/terms/extra fields
  const isTwoFieldAuth =
    passwordCount === 1 &&
    !hasConfirmPassword &&
    !hasConfirmEmail &&
    !hasDob &&
    !hasTermsCheckbox &&
    !(hasDedicatedEmail && hasDedicatedUsername) &&
    !hasRegisterExtraFields;

  if (isTwoFieldAuth && !headingLooksRegister && !submitLooksRegister && !metaLooksRegister && !hasNewPasswordAc) {
    loginScore += 25;
    reasons.push('bare-two-field-auth');
  }

  // Must have at least ONE real auth/account input to be a registration form
  const hasCoreRegInputs =
    (hasDedicatedEmail && hasDedicatedUsername) ||
    (hasDedicatedEmail && passwordCount >= 1) ||
    (hasDedicatedUsername && passwordCount >= 1) ||
    (hasDedicatedEmail && (headingLooksRegister || submitLooksRegister || metaLooksRegister || hasTermsCheckbox || hasDob));

  // Unconditional newsletter / mailing-list / email-subscription guard (MUST run BEFORE scoring as registration,
  // even if the box has a "newsletter-signup" class or an "I agree to receive emails... Privacy Policy" checkbox!)
  if (!passwordCount && !hasDedicatedUsername && !hasDob &&
      (/\b(newsletter|subscribe|mailing\s+list|unsubscribe)\b|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?|updates)|withdraw\s+(?:my|your)\s+consent/i.test(`${heading} ${submitText} ${bodyText} ${meta}`))) {
    return { kind: 'other', confidence: 0, score: 0, reasons: ['newsletter'] };
  }

  // Hard guard against misclassifying a Login form as Registration!
  if (hasCoreRegInputs && regScore >= 35 && regScore > loginScore + 10) {
    // Extra safety: if it's a 2-field form with remember-me or forgot-password or login submit/heading, it's LOGIN!
    if (isTwoFieldAuth && (hasRememberMeCheckbox || hasForgotPassword || submitLooksLogin || headingLooksLogin || hasLoginIdentifier || hasCurrentPasswordAc)) {
      return { kind: 'login', confidence: loginScore, score: loginScore, reasons };
    }
    return { kind: 'registration', confidence: regScore, score: regScore - loginScore, reasons };
  }

  // Detect Login form (so discovery knows to look for "Don't have an account / Register" inside it!)
  const hasLoginInputs = passwordCount >= 1 && (hasLoginIdentifier || hasDedicatedEmail || hasDedicatedUsername || controls.some(c => c.type === 'text'));
  if ((hasLoginInputs && loginScore >= 25) || (loginScore >= 40 && (hasLoginInputs || hasDedicatedEmail))) {
    return { kind: 'login', confidence: loginScore, score: loginScore, reasons };
  }

  // Detect Pre-Registration Gate (e.g. Forum Rules / Terms / COPPA age check step before real fields)
  const onRegisterContext = headingLooksRegister || metaLooksRegister || REGISTER_URL_PATTERN.test(urlText) ||
    /\b(forum\s+rules|registration\s+agreement|terms\s+of\s+registration|coppa|age\s+verification)\b/i.test(heading + ' ' + bodyText);
  const hasAgreeAction = PRE_REG_AGREE_PATTERN.test(submitText) || PRE_REG_AGREE_PATTERN.test(bodyText) || hasTermsCheckbox || hasDob;
  if (onRegisterContext && hasAgreeAction && !hasCoreRegInputs && !hasLoginInputs && (info.submitTexts?.length > 0 || hasDob)) {
    return { kind: 'pre_registration_gate', confidence: 30, score: 30, reasons: ['pre-registration-gate'] };
  }

  return { kind: 'other', confidence: 0, score: 0, reasons };
}

function isSameSiteHref(href, currentUrl) {
  if (!href) return true;
  const trimmed = String(href).trim();
  if (!trimmed || trimmed.startsWith('#') || /^javascript:/i.test(trimmed)) return true;
  const base = URL.parse(currentUrl || 'https://example.com/');
  const target = base ? URL.parse(trimmed, base.href) : URL.parse(trimmed);
  if (!target) return true;
  if (!['http:', 'https:'].includes(target.protocol)) return false;
  if (!base) return true;
  const hostA = base.hostname.toLowerCase().replace(/^www\./, '');
  const hostB = target.hostname.toLowerCase().replace(/^www\./, '');
  if (hostA === hostB) return true;
  // Allow same registrable domain (e.g. auth.example.com <-> forums.example.com)
  const partsA = hostA.split('.');
  const partsB = hostB.split('.');
  if (partsA.length >= 2 && partsB.length >= 2) {
    const rootA = partsA.slice(-2).join('.');
    const rootB = partsB.slice(-2).join('.');
    if (rootA === rootB) return true;
  }
  return false;
}

/**
 * Score a clickable element for registration discovery.
 * @param {object} el - { text, ariaLabel, title, href, id, className, role, tag, inModal, inHeader, isOverlayTrigger, isTab, isActiveTab }
 * @param {{ mode: 'homepage' | 'from_login' | 'pre_reg_gate', currentUrl?: string }} opts
 */
function scoreDiscoveryCandidate(el, { mode = 'homepage', currentUrl = '' } = {}) {
  if (!el || typeof el !== 'object') return { score: -100, tier: 0 };

  const text = normalizeText(el.text || '');
  const aria = normalizeText(el.ariaLabel || '');
  const title = normalizeText(el.title || '');
  const label = [text, aria, title].filter(Boolean).join(' ').trim();
  const href = String(el.href || '').trim();
  const hrefNorm = href.toLowerCase();
  const attrSig = normalizeText([el.id, el.className, el.dataClick].filter(Boolean).join(' '));

  if (!label && !hrefNorm) return { score: -100, tier: 0 };
  if (label.length > 90) return { score: -100, tier: 0 }; // Avoid giant paragraph blocks
  if (!isSameSiteHref(href, currentUrl)) return { score: -100, tier: 0 };
  if (EXCLUDED_TRIGGER_PATTERN.test(label) || EXCLUDED_TRIGGER_PATTERN.test(attrSig)) {
    return { score: -100, tier: 0 };
  }
  if (/(oauth|google|facebook|twitter|apple|github|discord|steam|logout|signout|lost-?password|forgot)/i.test(hrefNorm)) {
    return { score: -100, tier: 0 };
  }
  if (el.isActiveTab) {
    return { score: -100, tier: 0 };
  }

  if (mode === 'pre_reg_gate') {
    let score = 0;
    if (PRE_REG_AGREE_PATTERN.test(label)) score += 60;
    else if (/\b(i\s+agree|agree|accept|continue|proceed|next|submit|register)\b/i.test(label)) score += 35;
    else return { score: -100, tier: 0 };
    if (el.inModal) score += 20;
    if (el.tag === 'button' || el.type === 'submit') score += 10;
    return { score, tier: 1 };
  }

  let score = 0;
  let tier = 0;

  const matchesEmailMethod = EMAIL_SIGNUP_METHOD_PATTERN.test(label);
  const matchesLogin = LOGIN_ENTRY_PATTERNS.some(rx => rx.test(label)) || LOGIN_URL_PATTERN.test(hrefNorm);
  // "Log in using email" is LOGIN, never direct registration!
  const matchesDirectReg = (!(/\b(log[\s-]*in|sign[\s-]*in)\b/i.test(label) && !/\b(register|sign[\s-]*up|create\s+(?:an?\s+)?account)\b/i.test(label))) &&
    (matchesEmailMethod || DIRECT_REGISTER_PATTERNS.some(rx => rx.test(label)) || REGISTER_URL_PATTERN.test(hrefNorm));
  const matchesJoin = AMBIGUOUS_JOIN_PATTERNS.some(rx => rx.test(label));

  if (matchesDirectReg) {
    tier = 1;
    score += 100;
    // Strongly prefer "Sign up using email" / "Continue with email" on auth method pickers!
    if (matchesEmailMethod) {
      score += 55;
    }
    // Exact / clean short labels like "Register", "Sign up", "Create account" get a bonus
    if (/^(register(\s+now)?|sign[\s-]*up(\s+now)?|create(\s+an?)?\s+account|new\s+account|registracia|registrovat|registrieren|s'?inscrire|registrarse)$/i.test(label)) {
      score += 25;
    }
    if (REGISTER_URL_PATTERN.test(hrefNorm)) score += 18;
    if (el.isOverlayTrigger) score += 12;
    if (el.isTab) score += 15;
  } else if (matchesJoin) {
    tier = 2;
    score += 60;
    if (/^(join(\s+(now|us|free|today|community|forum))?|get\s+started)$/i.test(label)) score += 12;
    if (el.isOverlayTrigger) score += 8;
  } else if (mode === 'homepage' && matchesLogin) {
    // Only use Login/Account entry from homepage (to uncover hidden Register inside Login modal/page)
    tier = 3;
    score += 35;
    if (/\b(log[\s-]*in|sign[\s-]*in)\s*(\/|or|&|\|)\s*(register|sign[\s-]*up|join)\b/i.test(label)) {
      score += 30; // Combined "Log in / Sign up" button is very likely to lead to registration!
    }
    if (el.isOverlayTrigger) score += 8;
  } else {
    return { score: -100, tier: 0 };
  }

  // On a Login modal/page, NEVER click another Login button — only click Register/Sign up/Join switches!
  if (mode === 'from_login') {
    if (tier === 3) return { score: -100, tier: 0 };
    if (matchesLogin && !matchesDirectReg && !matchesJoin) return { score: -100, tier: 0 };
    // Strongly prefer triggers INSIDE the currently open login modal/form
    if (el.inModal) score += 40;
    if (el.inLoginForm) score += 30;
    if (/\b(don'?t\s+have\s+an?\s+account|no\s+account|not\s+a\s+member|need\s+an?\s+account|register\s+now|create(\s+an?)?\s+account)\b/i.test(label)) {
      score += 25;
    }
  } else {
    // On homepage, prefer header/nav auth buttons & visible overlay triggers over deep forum posts
    if (el.inModal) score += 35;
    if (el.inHeader) score += 18;
    if (el.inFooter) score -= 12;
    if (el.inMainArticle) score -= 18;
  }

  return { score, tier };
}

async function inspectPageRegistrationState(page) {
  const pageUrl = typeof page.url === 'function' ? String(page.url() || '') : '';
  const raw = await page.evaluate(() => {
    const isVisible = el => {
      if (!el) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    };

    const MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .overlay-container .overlay, .overlay.is-active, .modal.show, .modal.in, .modal.is-active, .modal.open, .modal-dialog, .xf-overlay, .ipsDialog, .d-modal, .ModalManager .Modal, .popup.open, .popup.active';
    const isCookieBanner = el => {
      if (!el) return false;
      const sig = [el.id, typeof el.className === 'string' ? el.className : '', el.getAttribute?.('aria-label')].filter(Boolean).join(' ').toLowerCase();
      if (/(onetrust|ot-sdk|cookie-?banner|cookie-?consent|cookie-?notice|cookie-?policy|qc-cmp|fc-consent|didomi|cookiebot|your choice on cookies)/i.test(sig)) return true;
      const txt = (el.innerText || '').slice(0, 260).toLowerCase();
      return /(your choice on cookies|we and our \d+ partners|we use cookies|this website uses cookies|manage cookie)/i.test(txt);
    };

    const isInsideModal = el => {
      if (!el) return false;
      const modalAncestor = el.closest(MODAL_SELECTOR);
      if (modalAncestor && isVisible(modalAncestor) && !isCookieBanner(modalAncestor)) return true;
      // Fallback: check for fixed/overlay container with high z-index that doesn't cover the whole body as a navbar
      let cur = el.parentElement;
      for (let d = 0; d < 8 && cur && cur !== document.body; d++) {
        if (isCookieBanner(cur)) return false;
        const st = getComputedStyle(cur);
        const z = Number.parseInt(st.zIndex, 10);
        if ((st.position === 'fixed' || st.position === 'absolute') && Number.isFinite(z) && z >= 20) {
          const rect = cur.getBoundingClientRect();
          if (rect.height > 180 && rect.width > 240 && !cur.matches('header, nav, #navbar, .navbar')) {
            return true;
          }
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const getControlLabel = el => {
      if (el.id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl) return (lbl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      }
      const wrap = el.closest('label');
      if (wrap) return (wrap.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const aria = el.getAttribute('aria-label');
      if (aria) return aria.trim().slice(0, 120);
      const dd = el.closest('dd');
      if (dd?.previousElementSibling?.tagName === 'DT') {
        return (dd.previousElementSibling.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      }
      const row = el.closest('.formRow, .blockrow, .form-group, .field, tr');
      const rowLbl = row?.querySelector('label, dt, .formRow-label');
      if (rowLbl && !rowLbl.contains(el)) {
        return (rowLbl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      }
      return '';
    };

    const extractContainerInfo = container => {
      const controls = Array.from(container.querySelectorAll('input, select, textarea'))
        .filter(el => {
          const tag = el.tagName.toLowerCase();
          const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;
          if (['hidden', 'submit', 'button', 'reset', 'image', 'file', 'search'].includes(type)) return false;
          if (el.disabled) return false;
          return isVisible(el);
        })
        .map(el => ({
          tag: el.tagName.toLowerCase(),
          type: el.tagName === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : el.tagName.toLowerCase(),
          name: el.getAttribute('name') || '',
          id: el.id || '',
          autocomplete: el.getAttribute('autocomplete') || '',
          placeholder: el.getAttribute('placeholder') || '',
          label: getControlLabel(el)
        }));

      const modalRoot = container.closest(MODAL_SELECTOR) || (container.matches?.(MODAL_SELECTOR) ? container : null);
      const textRoot = modalRoot && isVisible(modalRoot) ? modalRoot : container;
      const headingNodes = Array.from(textRoot.querySelectorAll('h1, h2, h3, h4, .overlay-title, .modal-title, .p-title-value, .blockhead, legend, .ipsDialog_title'))
        .filter(isVisible)
        .slice(0, 3);
      let heading = headingNodes.map(n => (n.innerText || n.textContent || '').trim()).filter(Boolean).join(' ');
      if (!heading && !modalRoot) {
        const pageH1 = document.querySelector('h1, .p-title-value, .blockhead');
        if (pageH1 && isVisible(pageH1)) heading = (pageH1.innerText || '').trim().slice(0, 120);
      }

      const submitTexts = Array.from(container.querySelectorAll('button, input[type="submit"], input[type="button"]'))
        .filter(el => !el.disabled && isVisible(el))
        .map(el => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 8);

      const links = Array.from(textRoot.querySelectorAll('a, button, [role="tab"], [role="button"]'))
        .filter(isVisible)
        .map(el => (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim());

      const hasForgotPasswordLink = links.some(t => /forgot.*password|reset.*password|lost.*password|zabudnut.*heslo/i.test(t));
      const hasSwitchToRegisterLink = links.some(t => /(don'?t\s+have\s+an?\s+account|no\s+account|not\s+a\s+member|register\s+now|sign\s*up|create\s+(an?\s+)?account)/i.test(t));

      return {
        inModal: isInsideModal(container) || Boolean(modalRoot && isVisible(modalRoot)),
        inHeaderOrNav: Boolean(container.closest('header, nav, footer, [role="search"], #navbar, .navbar')),
        action: container.getAttribute?.('action') || '',
        id: container.id || '',
        name: container.getAttribute?.('name') || '',
        className: typeof container.className === 'string' ? container.className : '',
        heading: heading.slice(0, 160),
        submitTexts,
        bodyText: (textRoot.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 900),
        hasForgotPasswordLink,
        hasSwitchToRegisterLink,
        controls
      };
    };

    const containers = [];
    const seen = new Set();
    document.querySelectorAll('[data-pd-form-idx]').forEach(el => el.removeAttribute('data-pd-form-idx'));

    // 1. All visible <form> elements (skip cookie consent forms)
    for (const form of document.querySelectorAll('form')) {
      if (!isVisible(form) || isCookieBanner(form) || isCookieBanner(form.closest(MODAL_SELECTOR))) continue;
      seen.add(form);
      const info = extractContainerInfo(form);
      if (info.controls.length || info.submitTexts.length) {
        const fIdx = containers.length;
        form.setAttribute('data-pd-form-idx', String(fIdx));
        containers.push({ ...info, formIndex: fIdx });
      }
    }

    // 2. Active visible modals that have inputs NOT inside a <form> (React/Vue/SPA popups)
    for (const modal of document.querySelectorAll(MODAL_SELECTOR)) {
      if (!isVisible(modal) || isCookieBanner(modal)) continue;
      const hasFormInside = Array.from(modal.querySelectorAll('form')).some(f => seen.has(f));
      if (!hasFormInside && modal.querySelector('input, select, textarea')) {
        const info = extractContainerInfo(modal);
        if (info.controls.length || info.submitTexts.length) {
          const fIdx = containers.length;
          modal.setAttribute('data-pd-form-idx', String(fIdx));
          containers.push({ ...info, formIndex: fIdx });
        }
      }
    }

    const title = document.title || '';
    // Read main page content / message boxes FIRST without header/nav/footer clutter so AI always sees vBulletin Message / alerts!
    const noticeBits = [];
    for (const box of document.querySelectorAll('[role="alert"], [role="dialog"], .ui-dialog, .blockMessage, .blockbody .blockrow, .blockbody .restore, .standard_error, .alert, .notice, .panel-body')) {
      if (!isVisible(box) || box.closest('header, nav, footer, #navbar, .navbar')) continue;
      const txt = (box.innerText || '').replace(/\s+/g, ' ').trim();
      if (txt.length >= 10 && txt.length <= 800 && !noticeBits.includes(txt)) {
        noticeBits.push(txt);
        if (noticeBits.length >= 4) break;
      }
    }
    let mainSnippet = '';
    const mainEl = document.querySelector('main, #main_content, #content, .p-body-content, .body_wrapper');
    if (mainEl) {
      mainSnippet = (mainEl.innerText || '').replace(/\s+/g, ' ').trim();
    } else if (document.body) {
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll('header, nav, footer, #navbar, .navbar, script, style, noscript').forEach(n => n.remove());
      mainSnippet = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    }
    if (!mainSnippet) {
      mainSnippet = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
    }
    const bodySnippet = (noticeBits.length ? `${noticeBits.join(' | ')} — ${mainSnippet}` : mainSnippet).slice(0, 1600);
    const visibleLinksCount = Array.from(document.querySelectorAll('a, button')).filter(isVisible).length;

    // Detect OAuth / Auth-method-picker Login modal with NO inputs yet (e.g. "Let's get you signed in" + "Log in with Google" + "Don't have an account? Sign up")
    const hasLoginMethodPicker = containers.length === 0 &&
      /(let'?s\s+get\s+you\s+signed\s+in|log[\s-]*in\s+(?:with|using)\s+(?:google|facebook|email)|sign[\s-]*in\s+(?:with|using)\s+(?:google|facebook|email))/i.test(bodySnippet) &&
      /(don'?t\s+have\s+an?\s+account|no\s+account|sign[\s-]*up|register|create\s+(?:an?\s+)?account)/i.test(bodySnippet);

    return {
      title,
      bodySnippet,
      visibleLinksCount,
      hasLoginMethodPicker,
      containers
    };
  });

  // Detect permanent IP / ASN / WAF block pages OR browser network/timeout error pages ("Problem loading page", "The connection has timed out")
  const challengeText = `${raw.title} ${raw.bodySnippet}`;
  const isBrowserNetError = /^about:neterror/i.test(pageUrl) ||
    /(problem\s+loading\s+page|the\s+connection\s+has\s+timed\s+out|taking\s+too\s+long\s+to\s+respond|unable\s+to\s+connect|the\s+connection\s+was\s+reset|the\s+proxy\s+server\s+is\s+refusing\s+connections|secure\s+connection\s+failed)/i.test(challengeText);
  if (isBrowserNetError || (HARD_ACCESS_BLOCKED_PATTERN.test(challengeText) && raw.containers.length === 0)) {
    const reason = (raw.bodySnippet || raw.title || 'Access denied / connection timed out').slice(0, 180);
    return { kind: 'blocked', inModal: false, best: null, reason, pageUrl, pageTitle: raw.title, pageSummary: raw.bodySnippet, containers: [] };
  }

  // Detect Cloudflare / anti-bot interstitial page (wait, don't click!)
  if (CHALLENGE_PAGE_PATTERN.test(challengeText) && raw.containers.length === 0 && raw.visibleLinksCount <= 6) {
    return { kind: 'challenge', inModal: false, best: null, pageUrl, pageTitle: raw.title, pageSummary: raw.bodySnippet, containers: [] };
  }

  let bestReg = null;
  let bestLogin = null;
  let bestGate = null;

  for (const container of raw.containers) {
    const res = classifyFormCandidate({ ...container, pageUrl });
    const priorityBoost = (container.inModal ? 50 : 0) - (container.inHeaderOrNav && !container.inModal ? 30 : 0);
    const weighted = res.confidence + priorityBoost;

    if (res.kind === 'registration') {
      if (!bestReg || weighted > bestReg.weighted) {
        bestReg = { ...res, inModal: container.inModal, weighted, heading: container.heading };
      }
    } else if (res.kind === 'login') {
      // Ignore tiny hidden header quick-login unless it's inside an active modal or main page body!
      const isMainOrModalLogin = container.inModal || !container.inHeaderOrNav;
      if (isMainOrModalLogin && (!bestLogin || weighted > bestLogin.weighted)) {
        bestLogin = { ...res, inModal: container.inModal, weighted, heading: container.heading };
      }
    } else if (res.kind === 'pre_registration_gate') {
      if (!bestGate || weighted > bestGate.weighted) {
        bestGate = { ...res, inModal: container.inModal, weighted, heading: container.heading };
      }
    }
  }

  const baseState = {
    pageUrl,
    pageTitle: raw.title,
    pageSummary: raw.bodySnippet,
    containers: raw.containers
  };

  // If an active modal is open with a Login form (even if a background form exists), modal takes precedence!
  if (bestReg && bestLogin && bestLogin.inModal && !bestReg.inModal) {
    return { kind: 'login', inModal: true, best: bestLogin, ...baseState };
  }
  if (bestReg) {
    return { kind: 'registration', inModal: bestReg.inModal, best: bestReg, ...baseState };
  }
  if (bestGate) {
    return { kind: 'pre_registration_gate', inModal: bestGate.inModal, best: bestGate, ...baseState };
  }
  if (bestLogin) {
    return { kind: 'login', inModal: bestLogin.inModal, best: bestLogin, ...baseState };
  }
  if (raw.hasLoginMethodPicker) {
    return { kind: 'login', inModal: true, best: { kind: 'login', heading: 'Login method picker' }, ...baseState };
  }
  return { kind: 'none', inModal: false, best: null, ...baseState };
}

async function collectClickableCandidates(page) {
  return page.evaluate(() => {
    document.querySelectorAll('[data-pd-disc]').forEach(el => el.removeAttribute('data-pd-disc'));

    const isVisible = el => {
      if (!el) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return false;
      // Use document coordinates so header links (REGISTER / LOG IN) scrolled above viewport remain visible,
      // while CSS offscreen-hidden (left: -9999px) sr-only elements are still excluded.
      const docLeft = rect.left + (window.scrollX || 0);
      const docTop = rect.top + (window.scrollY || 0);
      return docLeft + rect.width > -50 && docTop + rect.height > -50;
    };

    const MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .overlay-container .overlay, .overlay.is-active, .modal.show, .modal.in, .modal.is-active, .modal.open, .modal-dialog, .xf-overlay, .ipsDialog, .d-modal, .ModalManager .Modal, .popup.open, .popup.active';
    const isCookieBanner = el => {
      if (!el) return false;
      const sig = [el.id, typeof el.className === 'string' ? el.className : '', el.getAttribute?.('aria-label')].filter(Boolean).join(' ').toLowerCase();
      if (/(onetrust|ot-sdk|cookie-?banner|cookie-?consent|cookie-?notice|cookie-?policy|qc-cmp|fc-consent|didomi|cookiebot|your choice on cookies)/i.test(sig)) return true;
      const txt = (el.innerText || '').slice(0, 260).toLowerCase();
      return /(your choice on cookies|we and our \d+ partners|we use cookies|this website uses cookies|manage cookie)/i.test(txt);
    };
    const hasOpenModal = Array.from(document.querySelectorAll(MODAL_SELECTOR)).some(m => isVisible(m) && !isCookieBanner(m));

    const nodes = new Set(document.querySelectorAll('a, button, input[type="submit"], input[type="button"], [role="button"], [role="tab"], [data-xf-click]'));
    // Also capture React/SPA clickable <span>/<div> elements (cursor: pointer) with short auth labels (e.g. "Sign up" / "Sign up using email")
    for (const el of document.querySelectorAll('span, div, p, li')) {
      if (nodes.has(el) || el.childElementCount > 3 || !isVisible(el)) continue;
      const txt = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 55) continue;
      if (!/(register|sign[\s-]*up|create\s+(?:an?\s+)?account|using\s+e-?mail|with\s+e-?mail|join|log[\s-]*in|sign[\s-]*in)/i.test(txt)) continue;
      if (getComputedStyle(el).cursor === 'pointer') {
        nodes.add(el);
      }
    }
    const items = [];
    let idx = 0;

    for (const el of nodes) {
      if (el.disabled || !isVisible(el)) continue;
      const tag = el.tagName.toLowerCase();
      const text = (el.innerText || el.value || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      const ariaLabel = (el.getAttribute('aria-label') || '').trim().slice(0, 100);
      const title = (el.getAttribute('title') || '').trim().slice(0, 100);
      const href = tag === 'a' ? (el.getAttribute('href') || '').trim() : '';
      if (!text && !ariaLabel && !title && !href) continue;

      const modalEl = el.closest(MODAL_SELECTOR);
      const inCookieBanner = Boolean(modalEl && isCookieBanner(modalEl));
      if (inCookieBanner) continue;
      const inModal = Boolean(modalEl && isVisible(modalEl) && !inCookieBanner);
      const formEl = el.closest('form');
      const formMeta = formEl ? [formEl.getAttribute('action'), formEl.id, formEl.className].join(' ').toLowerCase() : '';
      const inLoginForm = Boolean(formEl && (/(login|signin|sign-in)/i.test(formMeta) || Boolean(formEl.querySelector('input[type="password"]'))));
      const inHeader = Boolean(el.closest('header, nav, #navbar, .navbar, .p-nav, .p-header, .topbar, .header, [role="banner"], [role="navigation"]'));
      const inFooter = Boolean(el.closest('footer, .footer, .p-footer, [role="contentinfo"]'));
      const inMainArticle = Boolean(el.closest('article, .message-body, .postbody, .post-content, .bbWrapper'));
      const dataClick = el.getAttribute('data-xf-click') || el.getAttribute('data-toggle') || el.getAttribute('data-bs-toggle') || '';
      const isOverlayTrigger = Boolean(dataClick && /(overlay|modal|popup|dialog)/i.test(dataClick));
      const role = (el.getAttribute('role') || '').toLowerCase();
      const isTab = role === 'tab' || Boolean(el.closest('[role="tablist"], .tabs, .nav-tabs'));
      const isActiveTab = isTab && (el.getAttribute('aria-selected') === 'true' || el.classList.contains('is-active') || el.classList.contains('active'));

      // Extract tight surrounding card/column/row context (crucial when 5 buttons all say "Sign Up" — e.g. Free vs Paid tiers!)
      let context = '';
      let cur = el.parentElement;
      for (let depth = 0; depth < 5 && cur && cur !== document.body; depth++) {
        const cText = (cur.innerText || '').replace(/\s+/g, ' ').trim();
        if (cText.length > text.length + 3 && cText.length <= 420) {
          context = cText.slice(0, 180);
          if (cText.length >= 24) break;
        }
        cur = cur.parentElement;
      }

      const key = `d${idx++}`;
      el.setAttribute('data-pd-disc', key);

      items.push({
        key,
        tag,
        type: (el.getAttribute('type') || '').toLowerCase(),
        text,
        ariaLabel,
        title,
        href,
        context,
        id: el.id || '',
        className: typeof el.className === 'string' ? el.className.slice(0, 120) : '',
        dataClick,
        role,
        inModal,
        hasOpenModal,
        inLoginForm,
        inHeader,
        inFooter,
        inMainArticle,
        isOverlayTrigger,
        isTab,
        isActiveTab
      });
      if (items.length >= 1500) break;
    }

    return items;
  });
}

async function evaluatePageStepWithAi(state, candidates, aiSettings, { fetchFn, signal } = {}) {
  if (!aiSettings || aiSettings.enabled === false || !aiSettings.provider || aiSettings.provider === 'builtin') {
    return null;
  }
  const pageUrl = state?.pageUrl || '';
  const pageTitle = String(state?.pageTitle || '').slice(0, 160);
  const pageSummary = String(state?.pageSummary || '').slice(0, 1400);

  const visibleForms = (state?.containers ?? []).slice(0, 12).map((c, idx) => ({
    formIndex: Number.isInteger(c.formIndex) ? c.formIndex : idx,
    inModal: Boolean(c.inModal) || undefined,
    inHeaderOrNav: Boolean(c.inHeaderOrNav) || undefined,
    heading: String(c.heading || '').slice(0, 120) || undefined,
    submitButtons: (c.submitTexts || []).slice(0, 4),
    fields: (c.controls || []).slice(0, 14).map(ctrl => {
      const lbl = ctrl.label || ctrl.placeholder || ctrl.name || ctrl.id || ctrl.type;
      return `${lbl} (${ctrl.type || ctrl.tag})`;
    }),
    excerpt: String(c.bodyText || '').slice(0, 200)
  }));

  const filtered = candidates.filter(c => {
    const lbl = normalizeText([c.text, c.ariaLabel, c.title].filter(Boolean).join(' '));
    if (!lbl && !c.href) return false;
    if (c.isActiveTab) return false;
    if (!isSameSiteHref(c.href, pageUrl)) return false;
    if (EXCLUDED_TRIGGER_PATTERN.test(lbl)) return false;
    return true;
  });

  const priorityOf = c => {
    const sig = normalizeText([c.text, c.ariaLabel, c.title, c.href, c.context].filter(Boolean).join(' '));
    let p = 0;
    if (c.inModal) p += 60;
    if (/(register|sign[\s-]*up|create\s*(an?\s*)?account|free\s*(account|membership)|basic|join|log[\s-]*in|sign[\s-]*in|e-?mail|agree|continue|proceed|account|member)/i.test(sig)) p += 45;
    if (c.inHeader) p += 18;
    if (c.tag === 'button' || c.type === 'submit' || c.role === 'button') p += 10;
    if (c.inFooter || c.inMainArticle) p -= 20;
    return p;
  };

  const shortlist = [...filtered]
    .sort((a, b) => priorityOf(b) - priorityOf(a))
    .slice(0, 60)
    .map((c, i) => ({
      i,
      key: c.key,
      text: c.text || c.ariaLabel || c.title,
      href: c.href ? c.href.slice(0, 110) : '',
      context: c.context ? c.context.slice(0, 180) : undefined,
      inModal: c.inModal || undefined,
      inHeader: c.inHeader || undefined,
      isTab: c.isTab || undefined
    }));

  const prompt = [
    'You are an intelligent web automation controller navigating ANY website to register a brand-new FREE account using email.',
    'Analyze the ENTIRE current page (URL, title, visible text, ALL visible forms, and ALL clickable items) and decide the SINGLE right action right now.',
    '',
    'Possible actions (return EXACTLY ONE):',
    '- {"action": "fill_form", "formIndex": <number>, "reason": "<short reason>"}: ONLY when visibleForms[formIndex] is a REAL NEW USER REGISTRATION form ready to be filled (e.g. asking for new account details like Username + Email + Password, or Email + Username + Terms, or Email-first account signup). NEVER choose fill_form for a newsletter box ("Receive the Latest News" / "Subscribe"), a "Forum Jump" navigation dropdown with "Go", a site search bar, a Login form, a pricing table, or an email OTP code screen!',
    '- {"action": "click", "index": <number>, "reason": "<short reason>"}: Click clickableItems[index] to move closer to the FREE email registration form. NEVER click "Forum Jump", "Go", "User Control Panel", or unrelated forum links!',
    '- {"action": "awaiting_email_code", "reason": "<short reason>"}: The page is actively asking the user to type a real-time one-time code (OTP) sent to their email.',
    '- {"action": "blocked", "reason": "<short reason>"}: The website blocked, denied, banned, or flagged access OR registration on this IP/ASN/proxy/screening filter, OR the browser failed to connect/load the site on this route (e.g. Cloudflare Error 1005/1006/1007/1009/1020/520-526, "Access denied", "has banned the autonomous system number (ASN)", "Your registration has been flagged by our third-party screening partner", "Registration denied", "policy against spammers", "Sorry, you have been blocked", "403 Forbidden", "Problem loading page", "The connection has timed out", "Unable to connect", "The connection was reset", "The proxy server is refusing connections", "502/503/504"). Returning "blocked" triggers automatic proxy rotation! NEVER return "blocked" if a working registration form or Register/Sign up/Agree button is present on the page (even if forum rules warn about spammers or proxies), and NEVER return "blocked" for temporary Cloudflare "Just a moment..." loading checks (return "wait" for those)!',
    '- {"action": "evaluate_outcome", "reason": "<short reason>"}: The page shows a post-registration confirmation/status message (e.g. "Thank you for registering", "check your email to activate", "awaiting administrator/moderator approval") with no registration form left to fill.',
    '- {"action": "wait", "reason": "<short reason>"}: ONLY for temporary loading/verification checks ("Just a moment...", "Checking your browser") that resolve by themselves.',
    '- {"action": "stop", "reason": "<short reason>"}: No registration form and no clickable path to registration exists on this page.',
    '',
    'CRITICAL RULES:',
    '1. NEVER confuse a newsletter signup box (e.g. "Receive the Latest News", "Subscribe", "Newsletter" with just an Email field) or a Login form or a Search form with a user registration form! If you are on a homepage that has a newsletter box AND a "REGISTER" / "Sign Up" / "Log in" link in the header, ALWAYS return "click" on "REGISTER" (never "fill_form" on the newsletter)!',
    '2. READ EACH CLICKABLE ITEM\'S "context" CAREFULLY! On account-type / membership pricing pages with multiple "Sign Up" buttons (e.g. Basic/Free vs Silver $25/yr, Gold $50/yr, Lifetime, Paid, VIP, Premium), ALWAYS click the FREE / Basic option (or "free account" link) — NEVER a paid plan!',
    '3. On auth method pickers (Google, Facebook, Apple, Email, Phone), ALWAYS click the EMAIL registration option (e.g. "Sign up using email" / "Continue with email") — NEVER Google, Facebook, Apple, or Phone/SMS!',
    '4. On a Login modal/page ("Log in", "Sign in", "Let\'s get you signed in"), ALWAYS click the link/tab that switches to Registration ("Sign up", "Don\'t have an account?", "Create an account", "Register"). NEVER click "Log in" or "Log in using email" while on a Login screen!',
    '5. On a Forum Rules / Terms / COPPA age gate before the registration fields, click the Agree / Continue / Over-13 button.',
    '6. On a homepage where registration is hidden behind "Log in" / "Sign in" / "Account" / "Join", click that to uncover Register.',
    '',
    'Respond ONLY with a valid JSON object matching one of the actions above.',
    '',
    `Current URL: ${pageUrl}`,
    pageTitle ? `Page title: ${pageTitle}` : '',
    pageSummary ? `Visible page excerpt: ${pageSummary}` : '',
    `Visible forms (${visibleForms.length}):`,
    JSON.stringify(visibleForms),
    `Clickable items (${shortlist.length}):`,
    JSON.stringify(shortlist.map(({ i, text, href, context, inModal, inHeader, isTab }) => ({
      i,
      text,
      ...(href ? { href } : {}),
      ...(context ? { context } : {}),
      ...(inModal ? { inModal: true } : {}),
      ...(inHeader ? { inHeader: true } : {}),
      ...(isTab ? { isTab: true } : {})
    })))
  ].filter(Boolean).join('\n');

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) return null;
    try {
      const parsed = await callLlmProvider(aiSettings, prompt, fetchFn, signal, { timeoutMs: 25000 });
      const action = String(parsed?.action || '').trim().toLowerCase();
      const reason = String(parsed?.reason || '').trim().slice(0, 120);

      if (action === 'fill_form') {
        const formIdx = Number(parsed?.formIndex);
        const validForm = visibleForms.find(f => f.formIndex === formIdx) ?? (visibleForms.length === 1 ? visibleForms[0] : null);
        if (validForm) {
          return { action: 'fill_form', formIndex: validForm.formIndex, inModal: Boolean(validForm.inModal), reason };
        }
        if (visibleForms.length > 0) {
          return { action: 'fill_form', formIndex: visibleForms[0].formIndex, inModal: Boolean(visibleForms[0].inModal), reason };
        }
      }
      if (action === 'click') {
        const chosenIndex = Number(parsed?.index);
        if (Number.isInteger(chosenIndex) && chosenIndex >= 0 && chosenIndex < shortlist.length) {
          const pickedKey = shortlist[chosenIndex].key;
          const cand = candidates.find(c => c.key === pickedKey) || null;
          if (cand) {
            return { action: 'click', cand, reason };
          }
        }
      }
      if (action === 'awaiting_email_code' || action === 'blocked' || action === 'evaluate_outcome' || action === 'wait' || action === 'stop') {
        return { action, reason };
      }
      lastError = Error(`Unexpected AI decision: ${JSON.stringify(parsed).slice(0, 100)}`);
      break;
    } catch (err) {
      if (signal?.aborted) return null;
      lastError = err;
      const transient = /(429|500|502|503|504|timeout|aborted|fetch failed|network|ECONNRESET|ETIMEDOUT)/i.test(String(err?.message || ''));
      if (attempt === 0 && transient) {
        await new Promise(resolve => setTimeout(resolve, 850));
        continue;
      }
      break;
    }
  }
  return lastError ? { action: 'error', error: String(lastError.message || 'AI request failed').slice(0, 160) } : null;
}

async function markAiSelectedRegForm(page, formIndex) {
  try {
    await page.evaluate(idx => {
      document.querySelectorAll('[data-pd-ai-reg-form]').forEach(el => el.removeAttribute('data-pd-ai-reg-form'));
      if (idx === null || idx === undefined) return;
      const target = document.querySelector(`[data-pd-form-idx="${idx}"]`);
      if (target) target.setAttribute('data-pd-ai-reg-form', '1');
    }, formIndex);
  } catch {
    // Ignore on mock pages
  }
}

async function waitForPageOrDomUpdate(page, prevUrl, signal, { navPromise = null, expectNav = false } = {}) {
  const start = Date.now();
  const maxWaitMs = expectNav ? 7500 : 3200;

  if (navPromise) {
    const navRaceMs = expectNav ? 5500 : 1200;
    const navRes = await Promise.race([
      navPromise,
      typeof page.waitForTimeout === 'function' ? page.waitForTimeout(navRaceMs).then(() => 'timeout') : Promise.resolve('timeout')
    ]);
    if (navRes === true) {
      if (typeof page.waitForLoadState === 'function') {
        await page.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
      }
      if (typeof page.waitForTimeout === 'function') {
        await page.waitForTimeout(450).catch(() => {});
      }
      return;
    }
  }

  while (Date.now() - start < maxWaitMs) {
    if (signal?.aborted) return;
    const nowUrl = typeof page.url === 'function' ? String(page.url() || '') : '';
    if (nowUrl && prevUrl && nowUrl !== prevUrl) {
      if (typeof page.waitForLoadState === 'function') {
        await page.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
      }
      if (typeof page.waitForTimeout === 'function') {
        await page.waitForTimeout(450).catch(() => {});
      }
      return;
    }
    const state = await inspectPageRegistrationState(page).catch(() => null);
    if (state && (state.kind === 'registration' || state.kind === 'login' || state.kind === 'pre_registration_gate')) {
      if (typeof page.waitForTimeout === 'function') {
        await page.waitForTimeout(250).catch(() => {});
      }
      return;
    }
    if (typeof page.waitForTimeout === 'function') {
      await page.waitForTimeout(250).catch(() => {});
    } else {
      break;
    }
  }
}

async function checkPreRegCheckboxesIfNeeded(page) {
  await page.evaluate(() => {
    const boxes = Array.from(document.querySelectorAll('input[type="checkbox"]'));
    for (const box of boxes) {
      if (box.disabled || box.checked) continue;
      const style = getComputedStyle(box);
      const rect = box.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || (rect.width === 0 && rect.height === 0)) continue;
      const lbl = box.closest('label')?.textContent || document.querySelector(`label[for="${CSS.escape(box.id || '')}"]`)?.textContent || '';
      const sig = [box.name, box.id, lbl].join(' ').toLowerCase();
      if (/(agree|terms|rules|accept|coppa|13|18|age|confirm|consent)/i.test(sig)) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
        if (setter) setter.call(box, true);
        else box.checked = true;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }).catch(() => {});
}

/**
 * Automatically locate and open the registration form/popup starting from ANY URL
 * (direct /register URL, forum base URL, popup-only Register like XenForo, or hidden behind Login/Join).
 */
async function discoverRegistrationForm(page, { aiSettings = null, onProgress, fetchFn, signal = null, maxSteps = 5 } = {}) {
  const steps = [];
  const clickedSignatures = new Set();
  const hasAiProvider = Boolean(aiSettings && aiSettings.enabled !== false && aiSettings.provider && aiSettings.provider !== 'builtin');

  await markAiSelectedRegForm(page, null);

  for (let step = 0; step <= maxSteps; step++) {
    if (signal?.aborted) {
      return { found: false, aborted: true, kind: 'aborted', inModal: false, steps };
    }

    let state = null;
    for (let inspectTry = 0; inspectTry < 3; inspectTry++) {
      try {
        state = await inspectPageRegistrationState(page);
        break;
      } catch (inspectErr) {
        if (signal?.aborted) {
          return { found: false, aborted: true, kind: 'aborted', inModal: false, steps };
        }
        const isNavRace = /(execution context|navigat|detached|target closed)/i.test(String(inspectErr?.message || ''));
        if (isNavRace && inspectTry < 2) {
          if (typeof page.waitForLoadState === 'function') {
            await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
          }
          if (typeof page.waitForTimeout === 'function') {
            await page.waitForTimeout(500).catch(() => {});
          }
          continue;
        }
        return { found: false, kind: 'error', inModal: false, reason: inspectErr?.message || 'Could not inspect page', steps };
      }
    }
    if (!state) {
      return { found: false, kind: 'error', inModal: false, steps };
    }

    // Browser network/timeout error pages (e.g. "Problem loading page" / "The connection has timed out")
    // have no real website content at all — immediately rotate route without wasting an AI call!
    if (state.kind === 'blocked' && (/^about:neterror/i.test(state.pageUrl || '') || /(problem\s+loading\s+page|the\s+connection\s+has\s+timed\s+out|taking\s+too\s+long\s+to\s+respond|unable\s+to\s+connect|the\s+connection\s+was\s+reset|the\s+proxy\s+server\s+is\s+refusing\s+connections)/i.test(`${state.pageTitle || ''} ${state.reason || ''}`))) {
      return { found: false, kind: 'blocked', inModal: false, reason: state.reason || 'Connection timed out / problem loading page', steps };
    }

    if (state.kind === 'blocked' && !hasAiProvider) {
      return { found: false, kind: 'blocked', inModal: false, reason: state.reason || 'Access denied / IP or ASN banned', steps };
    }

    if (state.kind === 'challenge') {
      return { found: false, kind: 'challenge', inModal: false, steps };
    }

    // Collect clickables up-front so AI evaluates EVERY single page holistically (forms + clickables)
    let candidates = [];
    try {
      candidates = await collectClickableCandidates(page);
    } catch {
      candidates = [];
    }

    const currentUrl = state.pageUrl || (typeof page.url === 'function' ? String(page.url() || '') : '');
    const sigOf = c => `${normalizeText(c.text || c.ariaLabel || c.title)}|${(c.href || '').toLowerCase()}|${normalizeText(c.context || '').slice(0, 40)}|${c.inModal ? 'm' : 'p'}`;
    const unclicked = candidates.filter(c => !clickedSignatures.has(sigOf(c)));

    let chosen = null;
    let viaAi = false;
    let aiReason = '';
    let aiError = '';

    // AI-EVALUATES-EVERY-PAGE: whenever an AI provider (e.g. Gemini) is configured,
    // ask AI on EVERY page whether to fill a specific registration form, click a button/link,
    // wait for OTP/Cloudflare, or stop (NEVER blindly fills newsletter/search/login forms!).
    if (hasAiProvider) {
      onProgress?.('AI is evaluating page to decide next step…');
      const decision = await evaluatePageStepWithAi({ ...state, pageUrl: currentUrl }, unclicked, aiSettings, { fetchFn, signal });
      if (signal?.aborted) {
        return { found: false, aborted: true, kind: 'aborted', inModal: false, steps };
      }
      if (decision?.action === 'error') {
        aiError = decision.error || 'AI evaluation failed';
        onProgress?.(`AI warning (${aiError}) — checking safe navigation fallback…`);
      } else if (decision) {
        if (decision.action === 'fill_form') {
          await markAiSelectedRegForm(page, decision.formIndex);
          onProgress?.(`AI found registration form${decision.reason ? ` (${decision.reason})` : ''}…`);
          return { found: true, kind: 'registration', inModal: decision.inModal, formIndex: decision.formIndex, reason: decision.reason, viaAi: true, steps };
        }
        if (decision.action === 'awaiting_email_code') {
          return { found: false, kind: 'awaiting_email_code', inModal: state.inModal, reason: decision.reason, viaAi: true, steps };
        }
        if (decision.action === 'blocked') {
          return { found: false, kind: 'blocked', inModal: false, reason: decision.reason || 'Access denied / IP or ASN banned', viaAi: true, steps };
        }
        if (decision.action === 'evaluate_outcome') {
          return { found: false, kind: 'evaluate_outcome', inModal: false, reason: decision.reason || '', viaAi: true, steps };
        }
        if (decision.action === 'wait') {
          return { found: false, kind: 'challenge', inModal: false, reason: decision.reason, viaAi: true, steps };
        }
        if (decision.action === 'stop') {
          return { found: false, kind: state.kind === 'login' ? 'login' : 'none', inModal: state.inModal, reason: decision.reason, viaAi: true, steps };
        }
        if (decision.action === 'click' && decision.cand) {
          if (step === maxSteps) {
            return { found: false, kind: state.kind, inModal: state.inModal, reason: decision.reason, steps };
          }
          chosen = decision.cand;
          aiReason = decision.reason || '';
          viaAi = true;
        }
      }
    }

    // Offline fallback ONLY when no AI provider is configured (builtin) or AI call errored
    if (!chosen) {
      if (state.kind === 'blocked') {
        return { found: false, kind: 'blocked', inModal: false, reason: state.reason || 'Access denied / IP or ASN banned', steps };
      }
      // If AI is configured and errored, NEVER blindly fill a questionable form — only allow
      // a confirmed registration form or an unambiguous Tier-1 navigation click (REGISTER / Sign up),
      // otherwise surface the exact AI error cleanly!
      if (state.kind === 'registration') {
        const regIdx = state.best?.formIndex;
        if (Number.isInteger(regIdx)) await markAiSelectedRegForm(page, regIdx);
        return { found: true, kind: 'registration', inModal: state.inModal, aiWarning: aiError || undefined, steps };
      }
      if (step === maxSteps) {
        return { found: false, kind: state.kind, inModal: state.inModal, reason: aiError ? `AI error: ${aiError}` : undefined, steps };
      }
      const mode = state.kind === 'login'
        ? 'from_login'
        : (state.kind === 'pre_registration_gate' ? 'pre_reg_gate' : 'homepage');

      if (mode === 'pre_reg_gate') {
        await checkPreRegCheckboxesIfNeeded(page);
      }

      const scored = [];
      for (const cand of unclicked) {
        const { score, tier } = scoreDiscoveryCandidate(cand, { mode, currentUrl });
        if (score > 0 && (!aiError || tier === 1 || score >= 80)) {
          scored.push({ cand, score, tier });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      chosen = scored[0]?.cand ?? null;
      if (!chosen && aiError) {
        return { found: false, kind: 'error', inModal: state.inModal, reason: `AI error: ${aiError}`, steps };
      }
    }

    if (signal?.aborted) {
      return { found: false, aborted: true, kind: 'aborted', inModal: false, steps };
    }

    if (!chosen) {
      return { found: false, kind: state.kind, inModal: state.inModal, steps };
    }

    if (state.kind === 'pre_registration_gate') {
      await checkPreRegCheckboxesIfNeeded(page);
    }

    const mode = state.kind === 'login'
      ? 'from_login'
      : (state.kind === 'pre_registration_gate' ? 'pre_reg_gate' : 'homepage');

    clickedSignatures.add(sigOf(chosen));
    const chosenLabel = (chosen.text || chosen.ariaLabel || chosen.title || chosen.href || 'Register').trim().slice(0, 60);
    const stepNote = viaAi
      ? `AI clicking "${chosenLabel}"${aiReason ? ` (${aiReason})` : ''}…`
      : mode === 'from_login'
        ? `Login form detected — clicking "${chosenLabel}" to switch to Register…`
        : mode === 'pre_reg_gate'
          ? `Passing registration agreement ("${chosenLabel}")…`
          : `Looking for registration form — clicking "${chosenLabel}"…`;
    onProgress?.(stepNote);
    steps.push({ mode, label: chosenLabel, href: chosen.href || '', viaAi, reason: aiReason });

    const prevUrl = currentUrl;
    const hrefVal = String(chosen.href || '').trim();
    const expectNav = Boolean(chosen.tag === 'a' && hrefVal && !hrefVal.startsWith('#') && !/^javascript:/i.test(hrefVal) && !chosen.isOverlayTrigger);
    const navPromise = typeof page.waitForEvent === 'function'
      ? page.waitForEvent('domcontentloaded', { timeout: expectNav ? 10000 : 3000 }).then(() => true).catch(() => false)
      : null;

    let clicked = false;
    try {
      const locator = page.locator(`[data-pd-disc="${chosen.key}"]`).first();
      await locator.click({ timeout: 3500 });
      clicked = true;
    } catch {
      // Fallback: force click or direct JS click (covers sticky headers / minor overlays / cookie banners)
      try {
        await page.locator(`[data-pd-disc="${chosen.key}"]`).first().click({ force: true, timeout: 2000 });
        clicked = true;
      } catch {
        clicked = await page.evaluate(key => {
          const el = document.querySelector(`[data-pd-disc="${key}"]`);
          if (!el) return false;
          el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
          el.click?.();
          return true;
        }, chosen.key).catch(() => false);
      }
    }

    if (!clicked) continue;
    await waitForPageOrDomUpdate(page, prevUrl, signal, { navPromise, expectNav });
  }

  return { found: false, kind: 'none', inModal: false, steps };
}

module.exports = {
  normalizeText,
  DIRECT_REGISTER_PATTERNS,
  AMBIGUOUS_JOIN_PATTERNS,
  LOGIN_ENTRY_PATTERNS,
  LOGIN_URL_PATTERN,
  LOGIN_HEADING_OR_SUBMIT_PATTERN,
  EXCLUDED_TRIGGER_PATTERN,
  isSameSiteHref,
  classifyFormCandidate,
  scoreDiscoveryCandidate,
  collectClickableCandidates,
  waitForPageOrDomUpdate,
  inspectPageRegistrationState,
  discoverRegistrationForm
};
