const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { randomUUID, randomInt } = require('node:crypto');

const MAX_PRIORITY_CONNECTIONS = 5;
const MAX_FALLBACK_EMAILS = 50;
const MAX_HTML_LENGTH = 2_000_000;
const MAX_OPTIONS_PER_SELECT = 100;
const MAX_BULK_IMPORT = 500;
const AUTOMATION_STATUSES = ['not_started', 'finished', 'waiting_for_verification', 'to_be_approved', 'on_hold', 'rejected_account', 'blocked'];
const REGISTERED_STATUSES = ['finished', 'waiting_for_verification', 'to_be_approved'];
const FALLBACK_ROUTE_MODES = ['direct', 'all', 'custom'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_PATTERN = /^[^\x00-\x1f\x7f]{1,128}$/;
const US_PERSONAS_PATH = path.join(__dirname, 'us-personas.json');
let cachedUsPersonas = null;

function loadUsPersonas() {
  if (!cachedUsPersonas) {
    const raw = JSON.parse(fsSync.readFileSync(US_PERSONAS_PATH, 'utf8'));
    cachedUsPersonas = Array.isArray(raw) ? raw : [];
  }
  return cachedUsPersonas;
}

function pickRandomUsPersona(now = new Date()) {
  const list = loadUsPersonas();
  if (!list.length) {
    return {
      location: 'Austin, Texas',
      timezone: 'America/Chicago',
      dob: { day: 14, month: 3, year: now.getFullYear() - 38 }
    };
  }
  const chosen = list[randomInt(0, list.length)];
  const dob = {
    day: Number(chosen.dob?.day) || 15,
    month: Number(chosen.dob?.month) || 6,
    year: Number(chosen.dob?.year) || (now.getFullYear() - 38)
  };
  // Keep age strictly within 30..59 even across future calendar years
  let age = now.getFullYear() - dob.year;
  const m = now.getMonth() + 1;
  const d = now.getDate();
  if (m < dob.month || (m === dob.month && d < dob.day)) age--;
  if (age < 30) dob.year -= (30 - age);
  if (age >= 60) dob.year += (age - 59);
  return {
    location: String(chosen.location || 'Austin, Texas'),
    timezone: String(chosen.timezone || 'America/Chicago'),
    dob
  };
}

function extractBaseOriginUrl(rawUrl) {
  const parsed = URL.parse(String(rawUrl || '').trim());
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    throw Error('Enter a valid HTTP or HTTPS URL.');
  }
  return `${parsed.origin}/`;
}

function normalizeImportedUrl(raw) {
  let token = String(raw || '').trim().replace(/^[`<"']+|[`>"']+$/g, '').replace(/[,;)]+$/, '');
  if (!token) return '';
  if (!/^https?:\/\//i.test(token)) {
    // Must look like a valid hostname (optional path)
    if (!/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:\/[^\s]*)?$/.test(token)) return '';
    token = 'https://' + token;
  }
  const parsed = URL.parse(token);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || !parsed.hostname.includes('.')) {
    return '';
  }
  return parsed.href;
}

function parseBulkAccountLine(rawLine, lineNumber) {
  const line = String(rawLine || '').trim();
  if (!line) return null;
  // Skip markdown table divider or header lines
  if (/^\|?[\s:-]+\|[\s|:-]*$/.test(line)) return null;

  // 1. Extract all email:password pairs (1st = primary, 2nd = secondary)
  const credPairs = [];
  const credRegex = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}):(\S+)/g;
  let credMatch;
  while ((credMatch = credRegex.exec(line))) {
    credPairs.push({ email: credMatch[1].trim(), password: credMatch[2].trim() });
  }

  // 2. Extract secondary username & primary username
  const secUserMatch = /\b(?:sec[\s_-]*username|secondary[\s_-]*username)\s*:\s*(\S+)/i.exec(line);
  const secondaryUsername = secUserMatch ? secUserMatch[1].trim() : '';
  const lineWithoutSec = secUserMatch
    ? line.slice(0, secUserMatch.index) + ' ' + line.slice(secUserMatch.index + secUserMatch[0].length)
    : line;
  const userMatch = /\busername\s*:\s*(\S+)/i.exec(lineWithoutSec);
  const username = userMatch ? userMatch[1].trim() : '';

  // 3. Extract site name and URL/domain (supporting markdown pipe tables and tab-separated URL rows)
  let name = '';
  let targetUrl = '';
  const firstCredIndex = line.search(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}:/);
  const prefixBeforeCreds = firstCredIndex > 0 ? line.slice(0, firstCredIndex) : line;
  const isPipeTable = prefixBeforeCreds.includes('|');
  if (isPipeTable) {
    const pipeParts = line.split('|').map(p => p.trim());
    // Typical table row: | 44 | Site Name | `domain.com` | notes | <tab>creds...
    const nonEmptyCells = pipeParts.filter(Boolean);
    // Find backticked URL/domain inside any table cell first (most authoritative!)
    for (let i = 0; i < nonEmptyCells.length; i++) {
      const cell = nonEmptyCells[i];
      const tickMatch = /`([^`\s]+)`/.exec(cell);
      if (tickMatch) {
        const candidate = normalizeImportedUrl(tickMatch[1]);
        if (candidate) {
          targetUrl = candidate;
          // Preceding non-numeric cell is usually the forum/site name
          if (i > 0 && !/^\d+$/.test(nonEmptyCells[i - 1])) {
            name = nonEmptyCells[i - 1].replace(/^`|`$/g, '').trim().slice(0, 100);
          }
          break;
        }
      }
    }
    // If no backticked domain, check cells before the credentials tail for a clean URL/domain
    if (!targetUrl) {
      for (let i = 0; i < nonEmptyCells.length; i++) {
        const cell = nonEmptyCells[i];
        if (cell.includes('@')) continue;
        const urlMatch = /(https?:\/\/[^\s|]+)/i.exec(cell);
        if (urlMatch) {
          const candidate = normalizeImportedUrl(urlMatch[1]);
          if (candidate) {
            targetUrl = candidate;
            if (i > 0 && !/^\d+$/.test(nonEmptyCells[i - 1]) && !name) {
              name = nonEmptyCells[i - 1].trim().slice(0, 100);
            }
            break;
          }
        }
        if (/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:\/[^\s]*)?$/.test(cell)) {
          const candidate = normalizeImportedUrl(cell);
          if (candidate) {
            targetUrl = candidate;
            if (i > 0 && !/^\d+$/.test(nonEmptyCells[i - 1]) && !name) {
              name = nonEmptyCells[i - 1].trim().slice(0, 100);
            }
            break;
          }
        }
      }
    }
  } else if (line.includes('\t')) {
    // Tab-separated row: <url>\t<email:pass>\tusername: <user>\t<email2:pass2>\tsecusername: <user2>
    // (or with an optional site name column before the URL)
    const tabCells = line.split('\t').map(c => c.trim()).filter(Boolean);
    for (let i = 0; i < tabCells.length; i++) {
      const cell = tabCells[i];
      if (cell.includes('@') || /^(?:sec[\s_-]*username|secondary[\s_-]*username|username)\s*:/i.test(cell)) continue;
      let candidate = normalizeImportedUrl(cell);
      if (!candidate) {
        const urlMatch = /(https?:\/\/[^\s`]+)/i.exec(cell);
        if (urlMatch) candidate = normalizeImportedUrl(urlMatch[1]);
      }
      if (candidate) {
        targetUrl = candidate;
        if (i > 0 && !name) {
          const prev = tabCells[i - 1];
          if (
            !/^\d+$/.test(prev)
            && !prev.includes('@')
            && !/^(?:sec[\s_-]*username|secondary[\s_-]*username|username)\s*:/i.test(prev)
            && !normalizeImportedUrl(prev)
          ) {
            name = prev.replace(/^`|`$/g, '').trim().slice(0, 100);
          }
        }
        break;
      }
    }
  }

  // Fallback for non-table lines: full http(s):// URL, backticked domain, or first bare domain token
  if (!targetUrl) {
    const tickMatch = /`([^`\s]+)`/.exec(line);
    if (tickMatch) targetUrl = normalizeImportedUrl(tickMatch[1]);
  }
  if (!targetUrl) {
    const httpMatch = /(https?:\/\/[^\s|`]+)/i.exec(line);
    if (httpMatch) targetUrl = normalizeImportedUrl(httpMatch[1]);
  }
  if (!targetUrl) {
    const tokens = line.split(/\s+/);
    for (const tok of tokens) {
      if (tok.includes('@') || tok.includes(':')) continue;
      const candidate = normalizeImportedUrl(tok);
      if (candidate) {
        targetUrl = candidate;
        break;
      }
    }
  }

  const primary = credPairs[0] ?? null;
  const secondary = credPairs[1] ?? null;

  const errors = [];
  if (!targetUrl) errors.push('Chýba platná URL/doména');
  if (!primary?.email || !EMAIL_PATTERN.test(primary.email)) errors.push('Chýba primárny email:heslo');
  if (!username) errors.push('Chýba username');

  if (!name && targetUrl) {
    const host = URL.parse(targetUrl)?.hostname || targetUrl;
    name = host.replace(/^www\./i, '').slice(0, 100);
  }

  return {
    lineNumber,
    valid: errors.length === 0,
    error: errors.join(', '),
    name,
    targetUrl,
    primaryEmail: primary?.email || '',
    password: primary?.password || '',
    username,
    secondaryEmail: secondary?.email || '',
    secondaryPassword: secondary?.password || '',
    secondaryUsername
  };
}

function parseBulkAccountsText(rawText) {
  const lines = String(rawText || '').replace(/\r\n?/g, '\n').split('\n');
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseBulkAccountLine(lines[i], i + 1);
    if (!parsed) continue;
    entries.push(parsed);
    if (entries.length >= MAX_BULK_IMPORT) break;
  }
  const valid = entries.filter(e => e.valid).length;
  return {
    entries,
    summary: {
      total: entries.length,
      valid,
      invalid: entries.length - valid
    }
  };
}

const CHALLENGE_HTML_PATTERN = /<title>\s*(just a moment|attention required|access denied|ddos-guard|checking your browser)/i;

async function fetchPageViewSource(targetUrl, { fetchFn = globalThis.fetch, timeoutMs = 12000 } = {}) {
  if (typeof fetchFn !== 'function') {
    return { ok: false, status: 0, rawHtml: '', error: 'Nepodarilo sa načítať view-source (fetch nedostupný).' };
  }
  try {
    const response = await fetchFn(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });
    const status = Number(response.status) || 0;
    if (status === 202) {
      return { ok: false, status, rawHtml: '', error: 'Nepodarilo sa načítať view-source (HTTP 202 · anti-bot challenge).' };
    }
    if (!response.ok) {
      return { ok: false, status, rawHtml: '', error: `Nepodarilo sa načítať view-source (HTTP ${status}).` };
    }
    const html = String(await response.text() || '');
    if (html.trim().length < 80) {
      return { ok: false, status, rawHtml: '', error: 'Nepodarilo sa načítať view-source (prázdna odpoveď).' };
    }
    if (CHALLENGE_HTML_PATTERN.test(html) || (/cf-challenge|challenges\.cloudflare\.com\/cdn-cgi\/challenge/i.test(html) && html.length < 25000)) {
      return { ok: false, status, rawHtml: '', error: 'Nepodarilo sa načítať view-source (Cloudflare / anti-bot blokácia).' };
    }
    return {
      ok: true,
      status,
      finalUrl: response.url || targetUrl,
      rawHtml: html.slice(0, MAX_HTML_LENGTH),
      error: ''
    };
  } catch (error) {
    const msg = error?.name === 'TimeoutError' ? 'timeout' : (error?.message || 'sieťová chyba');
    return { ok: false, status: 0, rawHtml: '', error: `Nepodarilo sa načítať view-source (${msg}).` };
  }
}

function decodeEntities(text) {
  if (!text) return '';
  return String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLabelText(html) {
  return stripTags(String(html || '').replace(/<(select|textarea|button)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
}

function parseAttributes(rawAttrs) {
  const attrs = Object.create(null);
  if (!rawAttrs) return attrs;
  const regex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = regex.exec(rawAttrs))) {
    const key = match[1].toLowerCase();
    const rawValue = match[2] ?? match[3] ?? match[4];
    attrs[key] = rawValue === undefined ? '' : decodeEntities(rawValue).trim();
  }
  return attrs;
}

function cssAttrValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildSelector(tag, attrs) {
  if (attrs.id && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(attrs.id)) {
    return '#' + attrs.id;
  }
  if (attrs.id) {
    return `${tag}[id="${cssAttrValue(attrs.id)}"]`;
  }
  if (attrs.name) {
    const typePart = tag === 'input' && ['radio', 'checkbox'].includes((attrs.type || '').toLowerCase())
      ? `[type="${cssAttrValue(attrs.type.toLowerCase())}"]`
      : '';
    return `${tag}${typePart}[name="${cssAttrValue(attrs.name)}"]`;
  }
  if (attrs.autocomplete && attrs.autocomplete !== 'off' && attrs.autocomplete !== 'on') {
    return `${tag}[autocomplete="${cssAttrValue(attrs.autocomplete)}"]`;
  }
  if (attrs.placeholder) {
    return `${tag}[placeholder="${cssAttrValue(attrs.placeholder)}"]`;
  }
  if (attrs['aria-label']) {
    return `${tag}[aria-label="${cssAttrValue(attrs['aria-label'])}"]`;
  }
  if (tag === 'input' && attrs.type) {
    return `input[type="${cssAttrValue(attrs.type.toLowerCase())}"]`;
  }
  return tag;
}

function detectCaptchaHints(rawHtml) {
  const hints = [];
  const checks = [
    ['reCAPTCHA', /g-recaptcha|recaptcha\/api\.js|g-recaptcha-response/i],
    ['hCaptcha', /h-captcha|hcaptcha\.com|h-captcha-response/i],
    ['Cloudflare Turnstile', /cf-turnstile|challenges\.cloudflare\.com\/turnstile/i],
    ['Arkose / FunCaptcha', /arkoselabs|funcaptcha/i],
    ['GeeTest', /geetest/i]
  ];
  for (const [label, pattern] of checks) {
    if (pattern.test(rawHtml)) hints.push(label);
  }
  return hints;
}

function looksLikeMonthOptions(options) {
  if (options.length < 12 || options.length > 14) return false;
  const labels = options.map(opt => opt.label.toLowerCase()).join(' ');
  return /(january|jan|february|feb|march|mar|april|apr|may|june|july|august|september|october|november|december|január|február|marec|apríl|máj|jún|júl|august|september|október|november|december)/i.test(labels);
}

function looksLikeDayOptions(options) {
  const numeric = options.map(opt => Number(opt.value || opt.label)).filter(n => Number.isInteger(n) && n >= 1 && n <= 31);
  return numeric.length >= 28 && numeric.length <= 31;
}

function looksLikeYearOptions(options) {
  const years = options.map(opt => Number(opt.value || opt.label)).filter(n => Number.isInteger(n) && n >= 1900 && n <= 2030);
  return years.length >= 20;
}

function inferFieldRole(field) {
  const tag = field.tag;
  const type = field.type;
  const ac = (field.autocomplete || '').toLowerCase();
  const signal = [field.name, field.id, field.label, field.placeholder, ac].filter(Boolean).join(' ').toLowerCase();

  if (tag === 'button' || type === 'submit') {
    return 'submit';
  }
  if (/g-recaptcha-response|h-captcha-response|cf-turnstile-response|captcha/i.test(signal)) {
    return 'captcha';
  }
  if (type === 'hidden') {
    if (/(csrf|xsrf|token|nonce|authenticity)/i.test(signal)) return 'csrf_token';
    return 'hidden';
  }

  // Consent checkboxes / radios (check before password/email/location so e.g. options[showemail] or show_password checkboxes aren't treated as text inputs)
  if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
    if (type === 'checkbox') {
      // Check marketing/newsletter/receive-emails BEFORE tos_consent because newsletter opt-in checkboxes
      // frequently say "I agree to receive emails from the site. I can unsubscribe anytime... Privacy Policy".
      if (/(newsletter|marketing|promo|offers|updates|subscribe|unsubscribe|mailing[\s_-]*list|novink|showemail|receive[\s_-]+(?:the[\s_-]+)?(?:latest[\s_-]+)?(?:news|emails?|updates|offers|messages)|admin[\s_-]*email|withdraw\s+(?:my|your)\s+consent)/i.test(signal)) {
        return 'marketing_consent';
      }
      if (/(terms|tos|privacy|policy|agree|consent|rules|accept|podmienk|s[uú]hlas|18\+|age)/i.test(signal)) {
        return 'tos_consent';
      }
    }
    return 'other';
  }

  // Password fields
  if (
    type === 'password' ||
    ac.includes('password') ||
    (tag !== 'select' && /(^|[\s_-])(password|passwd|passcode|pass1|pass2|pwd1?|repassword|cpassword|heslo|passwort)([\s_-]|$)|password\d|passwd\d|passwordconfirm|confirmpass(word)?/i.test(signal))
  ) {
    if (/(confirm|repeat|retype|verify|again|match|password2|passwd2|pass2|pwd2|repassword|cpassword|confirm_pass|pass_confirm|passwordconfirm|zopak)/i.test(signal)) {
      return 'confirm_password';
    }
    return 'password';
  }

  // Email fields
  if (type === 'email' || ac === 'email' || (tag !== 'select' && /(^|[\s_-])(e-?mail|mail_address|emailaddress|emailconfirm|confirmemail)([\s_-]|$)/i.test(signal))) {
    if (/(confirm|repeat|retype|verify|again|email2|emailconfirm|confirmemail)/i.test(signal)) {
      return 'confirm_email';
    }
    return 'email';
  }

  // Date of birth fields
  const hasBirthHint = /(birth|dob|bday|narod)/i.test(signal);
  if (ac === 'bday-day' || (hasBirthHint && /(^|[\s_-])(day|dd|de[nň]|d)([\s_-]|$)/i.test(signal) && !/(month|year)/i.test(signal))) {
    return 'dob_day';
  }
  if (ac === 'bday-month' || (hasBirthHint && /(^|[\s_-])(month|mm|mesiac|m)([\s_-]|$)/i.test(signal) && !/(^|[\s_-])(day|year)([\s_-]|$)/i.test(signal))) {
    return 'dob_month';
  }
  if (ac === 'bday-year' || (hasBirthHint && /(^|[\s_-])(year|yyyy|rok|y)([\s_-]|$)/i.test(signal))) {
    return 'dob_year';
  }
  if (tag !== 'select' && (ac === 'bday' || type === 'date' || /(birthday|birth_?date|date_?of_?birth|dob|datum_?narod)/i.test(signal))) {
    return 'dob_full';
  }
  if (tag === 'select' && field.options.length) {
    if (/(^|[\s_-])(day|dd|de[nň])([\s_-]|$)/i.test(signal) || looksLikeDayOptions(field.options)) return 'dob_day';
    if (/(^|[\s_-])(month|mm|mesiac)([\s_-]|$)/i.test(signal) || looksLikeMonthOptions(field.options)) return 'dob_month';
    if (/(^|[\s_-])(year|yyyy|rok)([\s_-]|$)/i.test(signal) || looksLikeYearOptions(field.options)) return 'dob_year';
  }

  // Username / handle
  if (ac === 'username' || /(username|user[\s_-]?name|login|handle|nickname|nick|screen[\s_-]?name|user[\s_-]?id|account[\s_-]?name|pou[zž][ií]vate[lľ])/i.test(signal)) {
    return 'username';
  }

  // Timezone / Location
  if (/(time_?zone|timezone|\btz\b|casov)/i.test(signal)) {
    return 'timezone';
  }
  if (ac === 'country' || ac === 'country-name' || ac === 'address-level1' || ac === 'address-level2' || ac === 'postal-code' ||
      /(country|location|region|locale|city|state|province|postal|zip_?code|krajin|mesto|lokalit)/i.test(signal)) {
    return 'location';
  }

  // Phone
  if (type === 'tel' || ac.startsWith('tel') || /(phone|mobile|cellphone|telephone|tel_?num)/i.test(signal)) {
    return 'phone';
  }

  // Names
  if (ac === 'given-name' || /(first_?name|fname|given_?name|forename|meno)/i.test(signal)) return 'first_name';
  if (ac === 'family-name' || /(last_?name|lname|surname|family_?name|priezvisko)/i.test(signal)) return 'last_name';
  if (ac === 'name' || /(full_?name|display_?name|your_?name)/i.test(signal)) return 'full_name';

  // Standalone day/month/year inputs with obvious labels/placeholders
  if (/(^|[\s_-])(day|dd)([\s_-]|$)/i.test(signal)) return 'dob_day';
  if (/(^|[\s_-])(month|mm)([\s_-]|$)/i.test(signal)) return 'dob_month';
  if (/(^|[\s_-])(year|yyyy)([\s_-]|$)/i.test(signal)) return 'dob_year';

  return 'other';
}

function parseRegistrationHtml(rawHtml) {
  const source = typeof rawHtml === 'string' ? rawHtml : '';
  if (!source.trim()) {
    return {
      formsCount: 0,
      fields: [],
      captchaHints: [],
      summary: { total: 0, visible: 0, hidden: 0, required: 0, roles: [] }
    };
  }

  const captchaHints = detectCaptchaHints(source);

  // Remove script, style, template, noscript, and comments to avoid false matches
  const cleaned = source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Map element IDs to text content for aria-labelledby resolution
  const textById = new Map();
  const idTextRegex = /<[a-zA-Z0-9-]+\b[^>]*\bid\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))[^>]*>([\s\S]*?)<\/[a-zA-Z0-9-]+>/gi;
  let idMatch;
  while ((idMatch = idTextRegex.exec(cleaned))) {
    const elId = decodeEntities(idMatch[1] ?? idMatch[2] ?? idMatch[3] ?? '').trim();
    const elText = stripTags(idMatch[4]);
    if (elId && elText && !textById.has(elId)) {
      textById.set(elId, elText.slice(0, 140));
    }
  }

  // Map <label for="id">text</label>
  const labelFor = new Map();
  const labelRegex = /<label\b([^>]*)>([\s\S]*?)<\/label>/gi;
  let labelMatch;
  while ((labelMatch = labelRegex.exec(cleaned))) {
    const lAttrs = parseAttributes(labelMatch[1]);
    const text = stripLabelText(labelMatch[2]);
    if (lAttrs.for && text) {
      labelFor.set(lAttrs.for, text.slice(0, 140));
    }
  }

  // Tokenize relevant tags in document order so we know form index & wrapping labels
  const tokenRegex = /<(\/?)(form|label|input|select|textarea|button)\b([^>]*)>/gi;
  let formDepth = 0;
  let currentFormIndex = null;
  let formsCount = 0;
  const labelStack = [];
  const fields = [];
  let token;

  while ((token = tokenRegex.exec(cleaned))) {
    const isClosing = token[1] === '/';
    const tag = token[2].toLowerCase();
    const rawAttrs = token[3] || '';
    const matchEnd = tokenRegex.lastIndex;

    if (tag === 'form') {
      if (!isClosing) {
        if (formDepth === 0) currentFormIndex = formsCount++;
        formDepth++;
      } else if (formDepth > 0) {
        formDepth--;
        if (formDepth === 0) currentFormIndex = null;
      }
      continue;
    }

    if (tag === 'label') {
      if (!isClosing) {
        // Grab label text up to closing </label> for implicit wrapping label support
        const closePos = cleaned.toLowerCase().indexOf('</label>', matchEnd);
        const inner = closePos >= 0 ? cleaned.slice(matchEnd, closePos) : '';
        labelStack.push(stripLabelText(inner).slice(0, 140));
      } else {
        labelStack.pop();
      }
      continue;
    }

    if (isClosing) continue;

    const attrs = parseAttributes(rawAttrs);
    const id = attrs.id || '';
    const name = attrs.name || '';
    const placeholder = attrs.placeholder || '';
    const autocomplete = attrs.autocomplete || '';
    const required = Object.hasOwn(attrs, 'required') || attrs['aria-required'] === 'true';
    const disabled = Object.hasOwn(attrs, 'disabled') || attrs['aria-disabled'] === 'true';

    let label = '';
    if (id && labelFor.has(id)) {
      label = labelFor.get(id);
    } else if (attrs['aria-label']) {
      label = attrs['aria-label'];
    } else if (attrs['aria-labelledby']) {
      const resolved = attrs['aria-labelledby']
        .split(/\s+/)
        .map(ref => textById.get(ref))
        .filter(Boolean)
        .join(' ');
      if (resolved) label = resolved;
    } else if (labelStack.length && labelStack[labelStack.length - 1]) {
      label = labelStack[labelStack.length - 1];
    }

    let type = tag;
    let options = [];
    let optionCount = 0;

    if (tag === 'input') {
      type = (attrs.type || 'text').toLowerCase();
      if (type === 'reset' || type === 'image') continue;
      if (type === 'button' && !/(submit|register|sign\s*up|create|continue|next)/i.test([attrs.value, attrs.name, attrs.id, label].join(' '))) {
        continue;
      }
      if (!label && (type === 'submit' || type === 'button') && attrs.value) {
        label = attrs.value;
      }
    } else if (tag === 'select') {
      type = Object.hasOwn(attrs, 'multiple') ? 'select-multiple' : 'select';
      const closePos = cleaned.toLowerCase().indexOf('</select>', matchEnd);
      if (closePos >= 0) {
        const selectInner = cleaned.slice(matchEnd, closePos);
        const optRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
        let optMatch;
        while ((optMatch = optRegex.exec(selectInner))) {
          optionCount++;
          if (options.length < MAX_OPTIONS_PER_SELECT) {
            const optAttrs = parseAttributes(optMatch[1]);
            const optLabel = stripTags(optMatch[2]);
            const optValue = Object.hasOwn(optAttrs, 'value') ? optAttrs.value : optLabel;
            options.push({ value: optValue, label: optLabel || optValue });
          }
        }
        tokenRegex.lastIndex = closePos + '</select>'.length;
      }
    } else if (tag === 'textarea') {
      type = 'textarea';
      const closePos = cleaned.toLowerCase().indexOf('</textarea>', matchEnd);
      if (closePos >= 0) {
        tokenRegex.lastIndex = closePos + '</textarea>'.length;
      }
    } else if (tag === 'button') {
      const btnType = (attrs.type || (currentFormIndex !== null ? 'submit' : 'button')).toLowerCase();
      const closePos = cleaned.toLowerCase().indexOf('</button>', matchEnd);
      const btnText = closePos >= 0 ? stripTags(cleaned.slice(matchEnd, closePos)) : '';
      if (closePos >= 0) tokenRegex.lastIndex = closePos + '</button>'.length;
      const isSubmitLike = btnType === 'submit' ||
        /(register|sign\s*up|create\s*account|submit|continue|join|next|registrova)/i.test([btnText, name, id, attrs['aria-label']].join(' '));
      if (!isSubmitLike) continue;
      type = 'submit';
      if (!label && btnText) label = btnText.slice(0, 120);
    }

    const field = {
      index: fields.length,
      formIndex: currentFormIndex,
      tag,
      type,
      name,
      id,
      label: (label || '').slice(0, 140),
      placeholder: placeholder.slice(0, 140),
      autocomplete: autocomplete.slice(0, 80),
      required,
      disabled,
      selector: buildSelector(tag, attrs),
      role: 'other',
      optionCount,
      options
    };
    field.role = inferFieldRole(field);
    fields.push(field);
  }

  const hidden = fields.filter(f => f.type === 'hidden').length;
  const visible = fields.length - hidden;
  const requiredCount = fields.filter(f => f.required).length;
  const roles = [...new Set(fields.map(f => f.role).filter(r => r !== 'other' && r !== 'hidden'))];

  return {
    formsCount,
    fields,
    captchaHints,
    summary: {
      total: fields.length,
      visible,
      hidden,
      required: requiredCount,
      roles
    }
  };
}

function defaultConnectionPriority(profiles = []) {
  if (!Array.isArray(profiles) || !profiles.length) return [];
  const chosen = [];
  const seen = new Set();
  const pick = predicate => {
    const match = profiles.find(profile => profile && !seen.has(profile.id) && predicate(profile));
    if (match && chosen.length < MAX_PRIORITY_CONNECTIONS) {
      seen.add(match.id);
      chosen.push({ profileId: match.id, profileName: match.name });
    }
  };
  // Default priority order: GATEWAY -> VPS -> DIRECT
  pick(p => /\bgateway\b/i.test(p.name || '') || /\bgateway\b/i.test(p.notes || ''));
  pick(p => /\bvps\b/i.test(p.name || '') || /\bvps\b/i.test(p.notes || ''));
  pick(p => p.scheme === 'direct' || /\bdirect\b/i.test(p.name || ''));
  return chosen;
}

function validateDob(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const parsePart = value => {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    const num = Number(value);
    return Number.isInteger(num) ? num : NaN;
  };
  const day = parsePart(raw.day);
  const month = parsePart(raw.month);
  const year = parsePart(raw.year);

  if (day === null && month === null && year === null) {
    return { day: null, month: null, year: null };
  }
  if (day === null || month === null || year === null) {
    throw Error('Enter day, month and year for date of birth, or leave all three blank.');
  }
  const maxYear = new Date().getFullYear();
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw Error('Date of birth day must be between 1 and 31.');
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw Error('Date of birth month must be between 1 and 12.');
  }
  if (!Number.isInteger(year) || year < 1900 || year > maxYear) {
    throw Error(`Date of birth year must be between 1900 and ${maxYear}.`);
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw Error('Enter a valid calendar date for date of birth.');
  }
  return { day, month, year };
}

function validateConnectionPriority(input, profiles = null) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw Error('Connection priority order must be a list of up to 5 profiles.');
  }
  if (input.length > MAX_PRIORITY_CONNECTIONS) {
    throw Error(`Choose up to ${MAX_PRIORITY_CONNECTIONS} profiles in connection priority order.`);
  }
  const byId = Array.isArray(profiles) ? new Map(profiles.map(p => [p.id, p])) : null;
  const seen = new Set();
  const normalized = [];
  for (const item of input) {
    const profileId = typeof item === 'string' ? item.trim() : typeof item?.profileId === 'string' ? item.profileId.trim() : '';
    if (!profileId) continue;
    if (seen.has(profileId)) {
      throw Error('Each profile can appear only once in the connection priority order.');
    }
    seen.add(profileId);
    const liveProfile = byId?.get(profileId);
    const fallbackName = typeof item?.profileName === 'string' ? item.profileName.trim().slice(0, 100) : '';
    if (byId && !liveProfile && !fallbackName) {
      throw Error('Selected connection profile was not found.');
    }
    normalized.push({
      profileId,
      profileName: liveProfile?.name || fallbackName || profileId
    });
  }
  return normalized;
}

function validateStatus(value, fallback = 'not_started') {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (!AUTOMATION_STATUSES.includes(normalized)) {
    throw Error('Choose a valid config status.');
  }
  return normalized;
}

function validateFallbackRouteMode(value, fallback = 'direct') {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (!FALLBACK_ROUTE_MODES.includes(normalized)) {
    throw Error('Choose a valid fallback email routing mode.');
  }
  return normalized;
}

function validateFallbackEmails(input, profiles = null, { requireEmail = false } = {}) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw Error('Fallback emails must be a list.');
  }
  if (input.length > MAX_FALLBACK_EMAILS) {
    throw Error(`Add up to ${MAX_FALLBACK_EMAILS} fallback emails.`);
  }
  const normalized = [];
  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    if (!item || typeof item !== 'object') continue;
    const email = typeof item.email === 'string' ? item.email.trim() : '';
    const username = typeof item.username === 'string' ? item.username.trim() : '';
    const password = typeof item.password === 'string' ? item.password : '';
    const clearPassword = Boolean(item.clearPassword);
    const hasSavedSecret = Boolean(item.hasPassword || item.secret);
    if (!email && !username && !password && !hasSavedSecret) continue;

    const labelNum = normalized.length + 2;
    if (requireEmail && !email) {
      throw Error(`Enter an email address for fallback Email #${labelNum}.`);
    }
    if (email && (email.length > 320 || !EMAIL_PATTERN.test(email))) {
      throw Error(`Enter a valid email address for fallback Email #${labelNum}.`);
    }
    if (username && !USERNAME_PATTERN.test(username)) {
      throw Error(`Enter a valid username (1–128 characters) for fallback Email #${labelNum} or leave it blank.`);
    }
    if (password.length > 2048) {
      throw Error(`Password for fallback Email #${labelNum} can contain up to 2048 characters.`);
    }
    const routeMode = validateFallbackRouteMode(item.routeMode, 'direct');
    const connectionPriority = routeMode === 'custom'
      ? validateConnectionPriority(item.connectionPriority, profiles)
      : [];
    if (routeMode === 'custom' && !connectionPriority.length) {
      throw Error(`Select at least 1 connection route for fallback Email #${labelNum} custom proxy order.`);
    }
    const id = typeof item.id === 'string' && item.id.trim()
      ? item.id.trim().slice(0, 80)
      : randomUUID();
    normalized.push({
      id,
      email,
      username,
      password,
      clearPassword,
      routeMode,
      connectionPriority
    });
  }
  return normalized;
}

function normalizeStoredFallbackEmails(entry) {
  if (Array.isArray(entry?.fallbackEmails)) {
    return entry.fallbackEmails
      .filter(item => item && typeof item === 'object')
      .map(item => ({
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : randomUUID(),
        email: typeof item.email === 'string' ? item.email.trim() : '',
        username: typeof item.username === 'string' ? item.username.trim() : '',
        routeMode: FALLBACK_ROUTE_MODES.includes(item.routeMode) ? item.routeMode : 'direct',
        connectionPriority: Array.isArray(item.connectionPriority) ? item.connectionPriority : [],
        secret: item.secret
      }))
      .filter(item => item.email || item.username || item.secret);
  }
  if (entry?.secondaryEmail || entry?.secondaryUsername || entry?.secondarySecret) {
    return [{
      id: 'secondary',
      email: typeof entry.secondaryEmail === 'string' ? entry.secondaryEmail.trim() : '',
      username: typeof entry.secondaryUsername === 'string' ? entry.secondaryUsername.trim() : '',
      routeMode: 'direct',
      connectionPriority: [],
      secret: entry.secondarySecret
    }];
  }
  return [];
}

function validateAutomationConfig(input = {}, profiles = null) {
  const primaryEmail = typeof input.primaryEmail === 'string' ? input.primaryEmail.trim() : '';
  if (!primaryEmail || primaryEmail.length > 320 || !EMAIL_PATTERN.test(primaryEmail)) {
    throw Error('Enter a valid primary email address.');
  }

  const secondaryEmail = typeof input.secondaryEmail === 'string' ? input.secondaryEmail.trim() : '';
  if (secondaryEmail && (secondaryEmail.length > 320 || !EMAIL_PATTERN.test(secondaryEmail))) {
    throw Error('Enter a valid secondary fallback email address or leave it blank.');
  }

  const username = typeof input.username === 'string' ? input.username.trim() : '';
  if (!username || !USERNAME_PATTERN.test(username)) {
    throw Error('Enter a username between 1 and 128 characters.');
  }

  const secondaryUsername = typeof input.secondaryUsername === 'string' ? input.secondaryUsername.trim() : '';
  if (secondaryUsername && !USERNAME_PATTERN.test(secondaryUsername)) {
    throw Error('Enter a valid secondary username (1–128 characters) or leave it blank.');
  }

  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length > 2048) {
    throw Error('Password can contain up to 2048 characters.');
  }

  const secondaryPassword = typeof input.secondaryPassword === 'string' ? input.secondaryPassword : '';
  if (secondaryPassword.length > 2048) {
    throw Error('Secondary password can contain up to 2048 characters.');
  }

  const hasExplicitFallbackEmails = Array.isArray(input.fallbackEmails);
  const fallbackEmails = hasExplicitFallbackEmails
    ? validateFallbackEmails(input.fallbackEmails, profiles)
    : null;

  const targetUrlRaw = typeof input.targetUrl === 'string' ? input.targetUrl.trim() : '';
  const parsedUrl = targetUrlRaw ? URL.parse(targetUrlRaw) : null;
  if (!targetUrlRaw || !parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password || parsedUrl.href.length > 2048) {
    throw Error('Enter a valid HTTP or HTTPS target registration URL without embedded credentials.');
  }
  const targetUrl = parsedUrl.href;

  const rawHtml = typeof input.rawHtml === 'string' ? input.rawHtml : '';
  if (rawHtml.length > MAX_HTML_LENGTH) {
    throw Error('Raw HTML source can contain up to 2,000,000 characters.');
  }
  const parsedHtml = parseRegistrationHtml(rawHtml);

  const dob = validateDob(input.dob ?? { day: input.dobDay, month: input.dobMonth, year: input.dobYear });

  const location = typeof input.location === 'string' ? input.location.trim() : '';
  if (location.length > 160) {
    throw Error('Location can contain up to 160 characters.');
  }

  const timezone = typeof input.timezone === 'string' ? input.timezone.trim() : '';
  if (timezone) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone });
    } catch {
      throw Error('Enter a valid IANA time zone such as Europe/Bratislava or America/New_York.');
    }
    if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/.test(timezone)) {
      throw Error('Enter a valid IANA time zone name.');
    }
  }

  const connectionPriority = validateConnectionPriority(input.connectionPriority, profiles);
  const status = validateStatus(input.status, 'not_started');

  const customReport = typeof input.customReport === 'string' ? input.customReport.trim() : '';
  if (customReport.length > 1000) {
    throw Error('Custom report can contain up to 1000 characters.');
  }

  let name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    name = `${parsedUrl.hostname} · ${username}`.slice(0, 100);
  }
  if (name.length > 100) {
    throw Error('Config name can contain up to 100 characters.');
  }

  const firstFallback = hasExplicitFallbackEmails ? (fallbackEmails[0] ?? null) : null;

  return {
    name,
    status,
    primaryEmail,
    secondaryEmail: hasExplicitFallbackEmails ? (firstFallback?.email || '') : secondaryEmail,
    username,
    secondaryUsername: hasExplicitFallbackEmails ? (firstFallback?.username || '') : secondaryUsername,
    password,
    clearPassword: Boolean(input.clearPassword),
    secondaryPassword: hasExplicitFallbackEmails ? (firstFallback?.password || '') : secondaryPassword,
    clearSecondaryPassword: hasExplicitFallbackEmails ? Boolean(firstFallback?.clearPassword) : Boolean(input.clearSecondaryPassword),
    hasExplicitFallbackEmails,
    fallbackEmails,
    targetUrl,
    rawHtml,
    parsedHtml,
    htmlFetchError: rawHtml ? '' : (typeof input.htmlFetchError === 'string' ? input.htmlFetchError.trim().slice(0, 240) : ''),
    dob,
    location,
    timezone,
    connectionPriority,
    customReport
  };
}

function publicConfig(entry, sequenceNumber = 1) {
  const { secret, secondarySecret, fallbackEmails: _rawFb, ...rest } = entry;
  const storedFallbacks = normalizeStoredFallbackEmails(entry);
  const publicFallbacks = storedFallbacks.map(({ secret: fbSecret, ...fb }) => ({
    ...fb,
    hasPassword: Boolean(fbSecret)
  }));
  const firstFallback = storedFallbacks[0] ?? null;
  const hasSecondaryPassword = firstFallback ? Boolean(firstFallback.secret) : Boolean(secondarySecret);
  const normalizedStatus = AUTOMATION_STATUSES.includes(rest.status) ? rest.status : 'not_started';
  const registeredAt = typeof rest.registeredAt === 'string' && rest.registeredAt
    ? rest.registeredAt
    : (REGISTERED_STATUSES.includes(normalizedStatus) ? (rest.lastResult?.at || rest.updatedAt || null) : null);
  return {
    name: '',
    status: 'not_started',
    primaryEmail: '',
    secondaryEmail: '',
    username: '',
    secondaryUsername: '',
    targetUrl: '',
    rawHtml: '',
    parsedHtml: parseRegistrationHtml(rest.rawHtml || ''),
    htmlFetchError: '',
    dob: { day: null, month: null, year: null },
    location: '',
    timezone: '',
    connectionPriority: [],
    customReport: '',
    lastResult: null,
    ...rest,
    secondaryEmail: firstFallback ? firstFallback.email : (rest.secondaryEmail || ''),
    secondaryUsername: firstFallback ? firstFallback.username : (rest.secondaryUsername || ''),
    fallbackEmails: publicFallbacks,
    status: normalizedStatus,
    registeredAt,
    sequenceNumber,
    hasPassword: Boolean(secret),
    hasSecondaryPassword
  };
}

function findNextRunnableConfig(configs = []) {
  const ordered = [...configs].sort((a, b) => (a.sequenceNumber ?? 0) - (b.sequenceNumber ?? 0));
  return ordered.find(config => (config.status || 'not_started') === 'not_started') ?? null;
}

function parseRouteTagString(rawRoute) {
  const text = String(rawRoute || '').trim();
  if (!text) return null;
  // Format produced by formatRouteTag: "Gateway Proxy (SOCKS5 · 1.2.3.4)" or "Direct (Direct)"
  const match = /^(.+?)\s*\(([^)]+)\)\s*$/.exec(text);
  const name = (match ? match[1] : text).trim();
  const detail = match ? match[2].trim() : '';
  const detailParts = detail.split('·').map(p => p.trim()).filter(Boolean);
  const schemeRaw = (detailParts[0] || '').toLowerCase();
  const scheme = ['direct', 'tor', 'socks5', 'http', 'https'].includes(schemeRaw)
    ? schemeRaw
    : (/\bdirect\b/i.test(text) ? 'direct' : (/\btor\b/i.test(text) ? 'tor' : ''));
  const ip = detailParts[1] || '';
  return { name, scheme, ip };
}

function resolveRegisteredRoute(config, profiles = []) {
  const lr = config?.lastResult;
  if (!lr || typeof lr !== 'object') return null;

  const list = Array.isArray(profiles) ? profiles : [];
  const parsed = parseRouteTagString(lr.route);
  const rawName = String(lr.routeName || parsed?.name || '').trim();
  const rawScheme = String(lr.routeScheme || parsed?.scheme || '').trim().toLowerCase();
  const rawIp = String(lr.routeIp || parsed?.ip || '').trim();
  const rawProfileId = typeof lr.routeProfileId === 'string' && lr.routeProfileId.trim() ? lr.routeProfileId.trim() : '';

  if (!rawProfileId && !rawName && !rawScheme) return null;

  // 1. Exact profile ID match
  if (rawProfileId) {
    const byId = list.find(p => p.id === rawProfileId);
    if (byId) {
      return {
        profileId: byId.id,
        name: byId.name,
        scheme: byId.scheme || rawScheme,
        ip: rawIp,
        rawRoute: lr.route || `${byId.name} (${byId.scheme || ''})`,
        matched: true
      };
    }
  }

  // 2. Exact profile name match (case-insensitive)
  if (rawName) {
    const low = rawName.toLowerCase();
    const byName = list.find(p => String(p.name || '').trim().toLowerCase() === low);
    if (byName) {
      return {
        profileId: byName.id,
        name: byName.name,
        scheme: byName.scheme || rawScheme,
        ip: rawIp,
        rawRoute: lr.route || byName.name,
        matched: true
      };
    }
  }

  // 3. Direct scheme match (or synthetic __direct__)
  if (rawScheme === 'direct' || /^direct$/i.test(rawName)) {
    const directProfile = list.find(p => p.scheme === 'direct');
    return {
      profileId: directProfile ? directProfile.id : '__direct__',
      name: directProfile ? directProfile.name : (rawName || 'Direct'),
      scheme: 'direct',
      ip: rawIp,
      rawRoute: lr.route || 'Direct',
      matched: true
    };
  }

  // 4. Keyword match for renamed Gateway / VPS / Tor profiles
  if (rawName) {
    const low = rawName.toLowerCase();
    if (low.includes('gateway')) {
      const gw = list.find(p => p.scheme !== 'direct' && String(p.name || '').toLowerCase().includes('gateway'));
      if (gw) return { profileId: gw.id, name: gw.name, scheme: gw.scheme, ip: rawIp, rawRoute: lr.route || gw.name, matched: true };
    }
    if (low.includes('vps')) {
      const vps = list.find(p => p.scheme !== 'direct' && String(p.name || '').toLowerCase().includes('vps'));
      if (vps) return { profileId: vps.id, name: vps.name, scheme: vps.scheme, ip: rawIp, rawRoute: lr.route || vps.name, matched: true };
    }
    if (rawScheme === 'tor' || low.includes('tor')) {
      const tor = list.find(p => p.scheme === 'tor');
      if (tor) return { profileId: tor.id, name: tor.name, scheme: 'tor', ip: rawIp, rawRoute: lr.route || tor.name, matched: true };
    }
  }

  // Fallback: still report the recorded route info even if profile was deleted
  return {
    profileId: rawProfileId || (rawScheme === 'direct' ? '__direct__' : ''),
    name: rawName || (rawScheme ? rawScheme.toUpperCase() : 'Direct'),
    scheme: rawScheme || '',
    ip: rawIp,
    rawRoute: lr.route || rawName,
    matched: false
  };
}

function resolveRegisteredCredentials(config, requestedMode = 'auto') {
  const fallbacks = Array.isArray(config?.fallbackEmails) ? config.fallbackEmails : [];
  const usedCredMode = config?.lastResult?.credentialMode
    || (/secondary credentials/i.test(config?.lastResult?.reason || '') ? 'secondary' : (config?.lastResult ? 'primary' : ''));

  const parseFbIdx = m => {
    if (m === 'secondary') return 0;
    if (typeof m === 'string' && m.startsWith('fallback:')) {
      const n = Number.parseInt(m.slice('fallback:'.length), 10);
      return Number.isInteger(n) && n >= 0 ? n : -1;
    }
    return -1;
  };

  let mode = requestedMode === 'auto' ? (usedCredMode || 'primary') : String(requestedMode || 'primary');
  const fbIdx = parseFbIdx(mode);
  if (fbIdx >= 0) {
    const fb = fallbacks[fbIdx] ?? (fbIdx === 0
      ? {
          email: config?.secondaryEmail || '',
          username: config?.secondaryUsername || '',
          password: config?.secondaryPassword || '',
          hasPassword: Boolean(config?.hasSecondaryPassword || config?.secondaryPassword)
        }
      : null);
    const email = fb?.email || (fbIdx === 0 ? config?.secondaryEmail : '') || config?.primaryEmail || '';
    const username = fb?.username || config?.secondaryUsername || config?.username || '';
    const password = fb?.password || config?.password || '';
    return {
      mode: fbIdx === 0 ? 'secondary' : `fallback:${fbIdx}`,
      label: fbIdx === 0 ? 'Secondary' : `Email #${fbIdx + 2}`,
      email,
      username,
      password,
      hasPassword: Boolean(password || fb?.hasPassword || config?.hasPassword)
    };
  }

  mode = 'primary';
  const email = (usedCredMode === 'primary' && config?.lastResult?.registeredEmail)
    ? config.lastResult.registeredEmail
    : (config?.primaryEmail || '');
  const username = (usedCredMode === 'primary' && config?.lastResult?.registeredUsername)
    ? config.lastResult.registeredUsername
    : (config?.username || '');
  const password = config?.password || '';
  return {
    mode,
    label: 'Primary',
    email,
    username,
    password,
    hasPassword: Boolean(password || config?.hasPassword)
  };
}

class AutomationStore {
  constructor(root, crypto) {
    this.file = path.join(root, 'automation-configs.json');
    this.crypto = crypto;
    this.writes = Promise.resolve();
  }

  async read() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async list() {
    await this.writes;
    return (await this.read()).map((row, index) => publicConfig(row, index + 1));
  }

  async get(id) {
    await this.writes;
    const rows = await this.read();
    const index = rows.findIndex(item => item.id === id);
    if (index === -1) throw Error('Automation config not found.');
    const row = rows[index];
    const password = row.secret ? await this.crypto.decrypt(Buffer.from(row.secret, 'base64')) : '';
    const storedFallbacks = normalizeStoredFallbackEmails(row);
    const decryptedFallbacks = [];
    for (const fb of storedFallbacks) {
      const fbPassword = fb.secret ? await this.crypto.decrypt(Buffer.from(fb.secret, 'base64')) : '';
      decryptedFallbacks.push({
        id: fb.id,
        email: fb.email,
        username: fb.username,
        routeMode: fb.routeMode,
        connectionPriority: fb.connectionPriority,
        hasPassword: Boolean(fb.secret),
        password: fbPassword
      });
    }
    const secondaryPassword = decryptedFallbacks[0]?.password
      ?? (row.secondarySecret ? await this.crypto.decrypt(Buffer.from(row.secondarySecret, 'base64')) : '');
    return {
      ...publicConfig(row, index + 1),
      password,
      secondaryPassword,
      fallbackEmails: decryptedFallbacks
    };
  }

  save(input, profiles = null) {
    return this.change(async rows => {
      const {
        password,
        clearPassword,
        secondaryPassword,
        clearSecondaryPassword,
        hasExplicitFallbackEmails,
        fallbackEmails,
        ...data
      } = validateAutomationConfig(input, profiles);
      const index = input?.id ? rows.findIndex(item => item.id === input.id) : -1;
      if (input?.id && index === -1) throw Error('Automation config not found.');
      const previous = index >= 0 ? rows[index] : null;
      const swapSaved = Boolean(input?.swapSavedPasswords);
      const prevFallbacks = previous ? normalizeStoredFallbackEmails(previous) : [];
      const prevFallbackById = new Map(prevFallbacks.map(fb => [fb.id, fb]));
      const basePrimarySecret = swapSaved
        ? (prevFallbacks[0]?.secret ?? previous?.secondarySecret)
        : previous?.secret;
      const baseSecondarySecret = swapSaved
        ? previous?.secret
        : (prevFallbacks[0]?.secret ?? previous?.secondarySecret);
      const secret = password
        ? (await this.crypto.encrypt(password)).toString('base64')
        : (clearPassword ? undefined : basePrimarySecret);

      let storedFallbacks;
      if (hasExplicitFallbackEmails) {
        storedFallbacks = [];
        for (let i = 0; i < fallbackEmails.length; i++) {
          const fb = fallbackEmails[i];
          const prevFb = prevFallbackById.get(fb.id) ?? (i === 0 ? prevFallbacks[0] : null);
          const prevSecret = i === 0 ? baseSecondarySecret : prevFb?.secret;
          const fbSecret = fb.password
            ? (await this.crypto.encrypt(fb.password)).toString('base64')
            : (fb.clearPassword ? undefined : prevSecret);
          if (!fb.email && !fb.username && !fbSecret) continue;
          storedFallbacks.push({
            id: fb.id,
            email: fb.email,
            username: fb.username,
            routeMode: fb.routeMode,
            connectionPriority: fb.connectionPriority,
            secret: fbSecret
          });
        }
      } else {
        const legacySecSecret = secondaryPassword
          ? (await this.crypto.encrypt(secondaryPassword)).toString('base64')
          : (clearSecondaryPassword ? undefined : baseSecondarySecret);
        const extraFallbacks = prevFallbacks.slice(1);
        if (data.secondaryEmail || data.secondaryUsername || legacySecSecret) {
          storedFallbacks = [
            {
              id: prevFallbacks[0]?.id || randomUUID(),
              email: data.secondaryEmail,
              username: data.secondaryUsername,
              routeMode: prevFallbacks[0]?.routeMode || 'direct',
              connectionPriority: prevFallbacks[0]?.connectionPriority || [],
              secret: legacySecSecret
            },
            ...extraFallbacks
          ];
        } else {
          storedFallbacks = extraFallbacks;
        }
      }

      const firstFallback = storedFallbacks[0] ?? null;
      const secondarySecret = firstFallback?.secret;
      const now = new Date().toISOString();
      const status = input?.status !== undefined ? data.status : (previous?.status ?? 'not_started');
      const registeredAt = status === 'not_started'
        ? null
        : (REGISTERED_STATUSES.includes(status)
            ? (previous?.registeredAt || previous?.lastResult?.at || now)
            : (previous?.registeredAt ?? null));
      const record = {
        ...data,
        secondaryEmail: firstFallback?.email || '',
        secondaryUsername: firstFallback?.username || '',
        fallbackEmails: storedFallbacks,
        registeredAt,
        htmlFetchError: data.rawHtml ? '' : (input?.htmlFetchError !== undefined ? data.htmlFetchError : (previous?.htmlFetchError || '')),
        status,
        customReport: input?.customReport !== undefined ? data.customReport : (previous?.customReport || ''),
        lastResult: previous?.lastResult ?? null,
        id: previous?.id ?? randomUUID(),
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
        secret,
        secondarySecret
      };
      let seqIndex;
      if (previous) {
        rows[index] = record;
        seqIndex = index;
      } else {
        rows.push(record);
        seqIndex = rows.length - 1;
      }
      return publicConfig(record, seqIndex + 1);
    });
  }

  async bulkReplaceEmails(options = {}, profiles = null) {
    const rawStatuses = Array.isArray(options.statuses) ? options.statuses : [];
    const targetStatuses = [...new Set(rawStatuses.map(s => validateStatus(s)))];
    if (!targetStatuses.length) {
      throw Error('Select at least one config status to update.');
    }
    const statusSet = new Set(targetStatuses);

    const replacePrimary = options.replacePrimary !== false;
    const primaryEmail = replacePrimary && typeof options.primaryEmail === 'string' ? options.primaryEmail.trim() : '';
    if (primaryEmail && (primaryEmail.length > 320 || !EMAIL_PATTERN.test(primaryEmail))) {
      throw Error('Enter a valid primary email address or leave it blank.');
    }
    const primaryPassword = replacePrimary && typeof options.primaryPassword === 'string' ? options.primaryPassword : '';
    if (primaryPassword.length > 2048) {
      throw Error('Primary password can contain up to 2048 characters.');
    }

    const replaceFallbacks = Boolean(options.replaceFallbacks);
    const clearFallbacks = Boolean(options.clearFallbacks);
    const validatedFallbacks = replaceFallbacks
      ? validateFallbackEmails(options.fallbackEmails ?? [], profiles, { requireEmail: true })
      : [];

    const hasPrimaryChange = Boolean(primaryEmail || primaryPassword);
    const hasFallbackChange = replaceFallbacks && (validatedFallbacks.length > 0 || clearFallbacks);
    if (!hasPrimaryChange && !hasFallbackChange) {
      throw Error('Enter at least one email or password change to apply.');
    }

    const encryptedPrimary = primaryPassword
      ? (await this.crypto.encrypt(primaryPassword)).toString('base64')
      : undefined;
    const encryptedFallbackSecrets = [];
    for (const fb of validatedFallbacks) {
      encryptedFallbackSecrets.push(
        fb.password ? (await this.crypto.encrypt(fb.password)).toString('base64') : undefined
      );
    }

    return this.change(rows => {
      const now = new Date().toISOString();
      let updatedCount = 0;
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const rowStatus = AUTOMATION_STATUSES.includes(row.status) ? row.status : 'not_started';
        if (!statusSet.has(rowStatus)) continue;

        const next = { ...row, updatedAt: now };
        if (primaryEmail) next.primaryEmail = primaryEmail;
        if (encryptedPrimary !== undefined) next.secret = encryptedPrimary;

        if (hasFallbackChange) {
          const prevFallbacks = normalizeStoredFallbackEmails(row);
          const nextFallbacks = validatedFallbacks.map((fb, idx) => {
            const prevFb = prevFallbacks[idx] ?? null;
            const preservedUsername = fb.username || prevFb?.username || (idx === 0 ? (row.secondaryUsername || '') : '');
            const secret = encryptedFallbackSecrets[idx] !== undefined
              ? encryptedFallbackSecrets[idx]
              : (prevFb?.secret ?? (idx === 0 ? row.secondarySecret : undefined));
            return {
              id: randomUUID(),
              email: fb.email,
              username: preservedUsername,
              routeMode: fb.routeMode,
              connectionPriority: fb.connectionPriority.map(c => ({ ...c })),
              secret
            };
          });
          next.fallbackEmails = nextFallbacks;
          next.secondaryEmail = nextFallbacks[0]?.email || '';
          next.secondaryUsername = nextFallbacks[0]?.username || '';
          next.secondarySecret = nextFallbacks[0]?.secret;
        }

        rows[r] = next;
        updatedCount++;
      }
      return {
        updatedCount,
        totalConfigs: rows.length,
        statuses: targetStatuses
      };
    });
  }

  setStatus(id, status, lastResult = undefined) {
    return this.change(rows => {
      const validated = validateStatus(status);
      const index = rows.findIndex(item => item.id === id);
      if (index === -1) throw Error('Automation config not found.');
      const now = new Date().toISOString();
      const prev = rows[index];
      const nextResult = lastResult !== undefined ? lastResult : prev.lastResult;
      let registeredAt = prev.registeredAt ?? null;
      if (validated === 'not_started') {
        registeredAt = null;
      } else if (REGISTERED_STATUSES.includes(validated)) {
        registeredAt = nextResult?.at || prev.registeredAt || prev.lastResult?.at || now;
      }
      rows[index] = {
        ...prev,
        status: validated,
        registeredAt,
        ...(lastResult !== undefined ? { lastResult } : {}),
        updatedAt: now
      };
      return publicConfig(rows[index], index + 1);
    });
  }

  setCustomReport(id, report) {
    return this.change(rows => {
      const text = typeof report === 'string' ? report.trim() : '';
      if (text.length > 1000) {
        throw Error('Custom report can contain up to 1000 characters.');
      }
      const index = rows.findIndex(item => item.id === id);
      if (index === -1) throw Error('Automation config not found.');
      rows[index] = {
        ...rows[index],
        customReport: text,
        updatedAt: new Date().toISOString()
      };
      return publicConfig(rows[index], index + 1);
    });
  }

  clearLastResult(id) {
    return this.change(rows => {
      const index = rows.findIndex(item => item.id === id);
      if (index === -1) throw Error('Automation config not found.');
      rows[index] = {
        ...rows[index],
        lastResult: null,
        updatedAt: new Date().toISOString()
      };
      return publicConfig(rows[index], index + 1);
    });
  }

  async importBulk(rawText, profiles = [], { skipDuplicates = true, fetchSource = false, fetchFn = globalThis.fetch } = {}) {
    const parsed = parseBulkAccountsText(rawText);
    const validEntries = parsed.entries.filter(e => e.valid);
    if (!validEntries.length) {
      throw Error('Nenašli sa žiadne platné účty na import.');
    }

    // Check existing keys before fetching sources so we don't waste requests on skipped duplicates
    await this.writes;
    const existingRows = await this.read();
    const existingKeys = new Set(existingRows.map(r => `${String(r.targetUrl || '').toLowerCase()}|${String(r.username || '').toLowerCase()}`));
    const seenBatchKeys = new Set();

    const toProcess = [];
    const results = [];
    let skippedDuplicates = 0;

    for (const entry of parsed.entries) {
      if (!entry.valid) {
        results.push({
          lineNumber: entry.lineNumber,
          name: entry.name || `Line ${entry.lineNumber}`,
          targetUrl: entry.targetUrl,
          username: entry.username,
          imported: false,
          skipped: false,
          sourceOk: false,
          error: entry.error
        });
        continue;
      }
      const dupKey = `${entry.targetUrl.toLowerCase()}|${entry.username.toLowerCase()}`;
      if (skipDuplicates && (existingKeys.has(dupKey) || seenBatchKeys.has(dupKey))) {
        skippedDuplicates++;
        results.push({
          lineNumber: entry.lineNumber,
          name: entry.name,
          targetUrl: entry.targetUrl,
          username: entry.username,
          imported: false,
          skipped: true,
          sourceOk: false,
          error: 'Duplikát (preskočené)'
        });
        continue;
      }
      seenBatchKeys.add(dupKey);
      toProcess.push(entry);
    }

    // Fetch full view-source HTML concurrently (5 at a time)
    const fetchedByLine = new Map();
    if (fetchSource && toProcess.length) {
      const CONCURRENCY = 5;
      let cursor = 0;
      const worker = async () => {
        while (cursor < toProcess.length) {
          const idx = cursor++;
          const item = toProcess[idx];
          const res = await fetchPageViewSource(item.targetUrl, { fetchFn });
          fetchedByLine.set(item.lineNumber, res);
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toProcess.length) }, () => worker()));
    }

    const defaultPriority = defaultConnectionPriority(profiles);
    let sourceOkCount = 0;
    let sourceFailedCount = 0;

    const imported = await this.change(async rows => {
      const created = [];
      for (const item of toProcess) {
        const persona = pickRandomUsPersona();
        const fetchRes = fetchSource ? (fetchedByLine.get(item.lineNumber) ?? { ok: false, rawHtml: '', error: 'Nepodarilo sa načítať view-source.' }) : { ok: false, rawHtml: '', error: '' };
        if (fetchSource) {
          if (fetchRes.ok) sourceOkCount++;
          else sourceFailedCount++;
        }
        const validated = validateAutomationConfig({
          name: item.name,
          status: 'not_started',
          primaryEmail: item.primaryEmail,
          secondaryEmail: item.secondaryEmail,
          username: item.username,
          secondaryUsername: item.secondaryUsername,
          password: item.password,
          secondaryPassword: item.secondaryPassword,
          targetUrl: item.targetUrl,
          rawHtml: fetchRes.ok ? fetchRes.rawHtml : '',
          htmlFetchError: fetchRes.ok ? '' : fetchRes.error,
          dob: persona.dob,
          location: persona.location,
          timezone: persona.timezone,
          connectionPriority: defaultPriority
        }, profiles);

        const {
          password,
          clearPassword: _cp,
          secondaryPassword,
          clearSecondaryPassword: _csp,
          hasExplicitFallbackEmails: _hef,
          fallbackEmails: _fb,
          ...data
        } = validated;
        const secret = password ? (await this.crypto.encrypt(password)).toString('base64') : undefined;
        const secondarySecret = secondaryPassword ? (await this.crypto.encrypt(secondaryPassword)).toString('base64') : undefined;
        const fallbackEmails = (data.secondaryEmail || data.secondaryUsername || secondarySecret)
          ? [{
              id: randomUUID(),
              email: data.secondaryEmail,
              username: data.secondaryUsername,
              routeMode: 'direct',
              connectionPriority: [],
              secret: secondarySecret
            }]
          : [];
        const now = new Date().toISOString();
        const record = {
          ...data,
          fallbackEmails,
          lastResult: null,
          id: randomUUID(),
          createdAt: now,
          updatedAt: now,
          secret,
          secondarySecret
        };
        rows.push(record);
        const pub = publicConfig(record, rows.length);
        created.push(pub);
        results.push({
          lineNumber: item.lineNumber,
          id: pub.id,
          name: pub.name,
          targetUrl: pub.targetUrl,
          username: pub.username,
          location: pub.location,
          timezone: pub.timezone,
          imported: true,
          skipped: false,
          sourceOk: fetchRes.ok,
          htmlBytes: fetchRes.ok ? fetchRes.rawHtml.length : 0,
          parsedFields: pub.parsedHtml?.summary?.total ?? 0,
          error: fetchRes.ok ? '' : fetchRes.error
        });
      }
      return created;
    });

    results.sort((a, b) => a.lineNumber - b.lineNumber);
    return {
      importedCount: imported.length,
      skippedDuplicates,
      invalidCount: parsed.summary.invalid,
      sourceOkCount,
      sourceFailedCount,
      results
    };
  }

  remove(id) {
    return this.change(rows => {
      const index = rows.findIndex(item => item.id === id);
      if (index === -1) throw Error('Automation config not found.');
      rows.splice(index, 1);
      return true;
    });
  }

  change(update) {
    const task = this.writes.then(async () => {
      const rows = await this.read();
      const result = await update(rows);
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temporary = this.file + '.tmp';
      await fs.writeFile(temporary, JSON.stringify(rows, null, 2), { mode: 0o600 });
      await fs.rename(temporary, this.file);
      return result;
    });
    this.writes = task.catch(() => {});
    return task;
  }
}

module.exports = {
  MAX_PRIORITY_CONNECTIONS,
  MAX_FALLBACK_EMAILS,
  MAX_HTML_LENGTH,
  MAX_BULK_IMPORT,
  AUTOMATION_STATUSES,
  FALLBACK_ROUTE_MODES,
  loadUsPersonas,
  pickRandomUsPersona,
  extractBaseOriginUrl,
  parseBulkAccountsText,
  fetchPageViewSource,
  inferFieldRole,
  parseRegistrationHtml,
  defaultConnectionPriority,
  validateStatus,
  validateFallbackRouteMode,
  validateFallbackEmails,
  normalizeStoredFallbackEmails,
  validateAutomationConfig,
  findNextRunnableConfig,
  resolveRegisteredRoute,
  resolveRegisteredCredentials,
  AutomationStore
};
