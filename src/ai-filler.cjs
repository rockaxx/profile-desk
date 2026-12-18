const fs = require('node:fs/promises');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { inferFieldRole } = require('./automation.cjs');

const AI_PROVIDERS = ['builtin', 'ollama', 'lmstudio', 'openai', 'gemini'];

const PROVIDER_DEFAULTS = {
  builtin: { baseUrl: '', model: 'local-smart-v1' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' },
  lmstudio: { baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' }
};

function validateAiSettings(input = {}) {
  const provider = typeof input.provider === 'string' ? input.provider.trim().toLowerCase() : 'builtin';
  if (!AI_PROVIDERS.includes(provider)) {
    throw Error('Choose a supported AI provider.');
  }
  const defaults = PROVIDER_DEFAULTS[provider];
  const baseUrlRaw = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const baseUrl = provider === 'builtin' ? '' : (baseUrlRaw || defaults.baseUrl);
  if (baseUrl) {
    const parsed = URL.parse(baseUrl);
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || baseUrl.length > 512) {
      throw Error('Enter a valid HTTP or HTTPS API endpoint URL.');
    }
  }
  const modelRaw = typeof input.model === 'string' ? input.model.trim() : '';
  const model = (modelRaw || defaults.model).slice(0, 128);
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (apiKey.length > 2048) {
    throw Error('API key is too long.');
  }
  return {
    enabled: input.enabled !== false,
    provider,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    model,
    apiKey,
    clearApiKey: Boolean(input.clearApiKey)
  };
}

function publicAiSettings(saved = {}) {
  const provider = AI_PROVIDERS.includes(saved.provider) ? saved.provider : 'builtin';
  const defaults = PROVIDER_DEFAULTS[provider];
  return {
    enabled: saved.enabled !== false,
    provider,
    baseUrl: typeof saved.baseUrl === 'string' && saved.baseUrl ? saved.baseUrl : defaults.baseUrl,
    model: typeof saved.model === 'string' && saved.model ? saved.model : defaults.model,
    hasApiKey: Boolean(saved.secret),
    updatedAt: saved.updatedAt ?? null
  };
}

class AiSettingsStore {
  constructor(root, crypto) {
    this.file = path.join(root, 'automation-ai.json');
    this.crypto = crypto;
    this.writes = Promise.resolve();
  }

  async readRaw() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  async getPublic() {
    await this.writes;
    return publicAiSettings(await this.readRaw());
  }

  async getRuntime(overrides = null) {
    await this.writes;
    const saved = await this.readRaw();
    if (overrides) {
      const validated = validateAiSettings(overrides);
      let apiKey = validated.apiKey;
      if (!apiKey && !validated.clearApiKey && saved.secret) {
        apiKey = await this.crypto.decrypt(Buffer.from(saved.secret, 'base64'));
      }
      return {
        enabled: validated.enabled,
        provider: validated.provider,
        baseUrl: validated.baseUrl,
        model: validated.model,
        apiKey: apiKey || ''
      };
    }
    const pub = publicAiSettings(saved);
    const apiKey = saved.secret ? await this.crypto.decrypt(Buffer.from(saved.secret, 'base64')) : '';
    return {
      enabled: pub.enabled,
      provider: pub.provider,
      baseUrl: pub.baseUrl,
      model: pub.model,
      apiKey: apiKey || ''
    };
  }

  save(input) {
    const task = this.writes.then(async () => {
      const saved = await this.readRaw();
      const validated = validateAiSettings(input);
      const secret = validated.apiKey
        ? (await this.crypto.encrypt(validated.apiKey)).toString('base64')
        : (validated.clearApiKey ? undefined : saved.secret);
      const next = {
        enabled: validated.enabled,
        provider: validated.provider,
        baseUrl: validated.baseUrl,
        model: validated.model,
        secret,
        updatedAt: new Date().toISOString()
      };
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      await fs.writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
      await fs.rename(tmp, this.file);
      return publicAiSettings(next);
    });
    this.writes = task.catch(() => {});
    return task;
  }
}

// --- Built-in geographically coherent smart field generator ---

const GEO_PROFILES = [
  {
    match: /new\s*york|\bnyc\b|america\/new_york/i,
    city: 'New York', state: 'New York', stateCode: 'NY', zip: '10001', country: 'United States', countryCode: 'US',
    street: '350 5th Ave, Apt 4B', phone: '+12125550148'
  },
  {
    match: /los\s*angeles|\bla\b|california|america\/los_angeles/i,
    city: 'Los Angeles', state: 'California', stateCode: 'CA', zip: '90012', country: 'United States', countryCode: 'US',
    street: '412 S Spring St, Suite 210', phone: '+12135550192'
  },
  {
    match: /chicago|illinois|america\/chicago/i,
    city: 'Chicago', state: 'Illinois', stateCode: 'IL', zip: '60601', country: 'United States', countryCode: 'US',
    street: '200 E Randolph St, Apt 12', phone: '+13125550164'
  },
  {
    match: /denver|colorado|america\/denver/i,
    city: 'Denver', state: 'Colorado', stateCode: 'CO', zip: '80202', country: 'United States', countryCode: 'US',
    street: '1600 Blake St, Unit 304', phone: '+13035550135'
  },
  {
    match: /toronto|canada|america\/toronto/i,
    city: 'Toronto', state: 'Ontario', stateCode: 'ON', zip: 'M5V 2T6', country: 'Canada', countryCode: 'CA',
    street: '290 Bremner Blvd, Apt 8', phone: '+14165550173'
  },
  {
    match: /bratislava|slovak|europe\/bratislava|\bsk\b/i,
    city: 'Bratislava', state: 'Bratislavsky kraj', stateCode: 'BL', zip: '811 01', country: 'Slovakia', countryCode: 'SK',
    street: 'Obchodna 42', phone: '+421905551234'
  },
  {
    match: /prague|praha|czech|europe\/prague|\bcz\b/i,
    city: 'Prague', state: 'Prague', stateCode: 'PR', zip: '110 00', country: 'Czech Republic', countryCode: 'CZ',
    street: 'Vodickova 28', phone: '+420602551234'
  },
  {
    match: /vienna|wien|austria|europe\/vienna|\bat\b/i,
    city: 'Vienna', state: 'Vienna', stateCode: 'W', zip: '1010', country: 'Austria', countryCode: 'AT',
    street: 'Karntner Strasse 19', phone: '+436605512345'
  },
  {
    match: /berlin|germany|deutsch|europe\/berlin|\bde\b/i,
    city: 'Berlin', state: 'Berlin', stateCode: 'BE', zip: '10115', country: 'Germany', countryCode: 'DE',
    street: 'Torstrasse 114', phone: '+491515551234'
  },
  {
    match: /warsaw|warszawa|poland|europe\/warsaw|\bpl\b/i,
    city: 'Warsaw', state: 'Masovia', stateCode: 'MZ', zip: '00-001', country: 'Poland', countryCode: 'PL',
    street: 'Marszalkowska 84', phone: '+48501551234'
  },
  {
    match: /london|\buk\b|united\s*kingdom|britain|europe\/london|\bgb\b/i,
    city: 'London', state: 'Greater London', stateCode: 'LDN', zip: 'SW1A 1AA', country: 'United Kingdom', countryCode: 'GB',
    street: '24 Baker Street, Flat 3', phone: '+447700900412'
  },
  {
    match: /paris|france|europe\/paris|\bfr\b/i,
    city: 'Paris', state: 'Ile-de-France', stateCode: 'IDF', zip: '75001', country: 'France', countryCode: 'FR',
    street: '18 Rue de Rivoli', phone: '+33612345678'
  },
  {
    match: /amsterdam|netherlands|europe\/amsterdam|\bnl\b/i,
    city: 'Amsterdam', state: 'North Holland', stateCode: 'NH', zip: '1012 JS', country: 'Netherlands', countryCode: 'NL',
    street: 'Damrak 45', phone: '+31612345678'
  },
  {
    match: /madrid|spain|europe\/madrid|\bes\b/i,
    city: 'Madrid', state: 'Madrid', stateCode: 'MD', zip: '28001', country: 'Spain', countryCode: 'ES',
    street: 'Calle de Serrano 32', phone: '+34612345678'
  },
  {
    match: /rome|roma|italy|europe\/rome|\bit\b/i,
    city: 'Rome', state: 'Lazio', stateCode: 'RM', zip: '00184', country: 'Italy', countryCode: 'IT',
    street: 'Via Nazionale 54', phone: '+393471234567'
  },
  {
    match: /zurich|switzerland|europe\/zurich|\bch\b/i,
    city: 'Zurich', state: 'Zurich', stateCode: 'ZH', zip: '8001', country: 'Switzerland', countryCode: 'CH',
    street: 'Bahnhofstrasse 41', phone: '+41791234567'
  },
  {
    match: /tokyo|japan|asia\/tokyo|\bjp\b/i,
    city: 'Tokyo', state: 'Tokyo', stateCode: '13', zip: '100-0001', country: 'Japan', countryCode: 'JP',
    street: '1-1 Chiyoda', phone: '+819012345678'
  },
  {
    match: /sydney|australia|australia\/sydney|\bau\b/i,
    city: 'Sydney', state: 'New South Wales', stateCode: 'NSW', zip: '2000', country: 'Australia', countryCode: 'AU',
    street: '120 George St', phone: '+61412345678'
  }
];

const DEFAULT_GEO = GEO_PROFILES[0];

const FIRST_NAMES = ['Alex', 'Daniel', 'Lucas', 'Martin', 'Oliver', 'Hannah', 'Claire', 'Nora', 'Liam', 'Emma'];
const LAST_NAMES = ['Miller', 'Novak', 'Carter', 'Brooks', 'Keller', 'Varga', 'Parker', 'Reed', 'Bennett', 'Hayes'];

function stableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function inferGeoProfile(config) {
  const hint = [config.location, config.timezone].filter(Boolean).join(' ');
  const found = GEO_PROFILES.find(profile => profile.match.test(hint));
  if (found) return { ...found };

  // If user typed a custom city like "Austin, TX" or "Kosice, Slovakia", extract city cleanly
  const customParts = String(config.location || '').split(',').map(s => s.trim()).filter(Boolean);
  if (customParts.length) {
    return {
      ...DEFAULT_GEO,
      city: customParts[0],
      state: customParts[1] || DEFAULT_GEO.state,
      country: customParts[customParts.length - 1] || DEFAULT_GEO.country
    };
  }
  return { ...DEFAULT_GEO };
}

function inferNameParts(config) {
  const seed = stableHash((config.username || config.primaryEmail || 'user').toLowerCase());
  const rawTokens = String(config.username || '')
    .replace(/[0-9]+/g, ' ')
    .split(/[^a-zA-Z]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 3 && t.length <= 16);

  const cap = s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  const first = rawTokens[0] ? cap(rawTokens[0]) : FIRST_NAMES[seed % FIRST_NAMES.length];
  const last = rawTokens[1] ? cap(rawTokens[1]) : LAST_NAMES[(seed >> 3) % LAST_NAMES.length];
  return { first, last, full: `${first} ${last}` };
}

const MONTH_NAMES = [
  ['january', 'jan', 'januar'],
  ['february', 'feb', 'februar'],
  ['march', 'mar', 'marec'],
  ['april', 'apr', 'april'],
  ['may', 'maj'],
  ['june', 'jun'],
  ['july', 'jul'],
  ['august', 'aug'],
  ['september', 'sep', 'sept'],
  ['october', 'oct', 'oktober', 'okt'],
  ['november', 'nov'],
  ['december', 'dec']
];

function matchSelectOption(options, candidates) {
  if (!Array.isArray(options) || !options.length) return null;
  const usable = options.filter(opt => !opt.disabled && (opt.value !== '' || opt.label !== ''));
  const normalizedCandidates = candidates
    .filter(v => v !== null && v !== undefined && String(v).trim() !== '')
    .map(v => String(v).trim().toLowerCase());

  for (const cand of normalizedCandidates) {
    const exactVal = usable.find(opt => String(opt.value ?? '').trim().toLowerCase() === cand);
    if (exactVal) return exactVal.value;
    const exactLabel = usable.find(opt => String(opt.label ?? '').trim().toLowerCase() === cand);
    if (exactLabel) return exactLabel.value;
  }
  for (const cand of normalizedCandidates) {
    if (cand.length < 2) continue;
    const partial = usable.find(opt =>
      String(opt.label ?? '').toLowerCase().includes(cand) ||
      String(opt.value ?? '').toLowerCase().includes(cand)
    );
    if (partial) return partial.value;
  }
  return null;
}

function isCaptchaLike(field) {
  const signal = [field.name, field.id, field.label, field.description, field.placeholder, field.autocomplete].filter(Boolean).join(' ').toLowerCase();
  return false;
}


function classifyDetailedSubRole(field) {
  const signal = [field.name, field.id, field.label, field.description, field.placeholder, field.autocomplete].filter(Boolean).join(' ').toLowerCase();
  if (isCaptchaLike(field)) return 'captcha';
  if (/(zip|postal|postcode|psc|plz)/i.test(signal)) return 'zip';
  if (/(street|address[\s_-]?1|addr1|address[\s_-]?line|ulic|street[\s_-]?address|mailing\s*address)/i.test(signal)) return 'street';
  if (/(address[\s_-]?2|addr2|\bapt\b|\bapartment\b|\bsuite\b|\bunit\b|building\s*(name|num|no|#))/i.test(signal)) return 'address2';
  if (/(city|town|mesto|locality|address-level2)/i.test(signal)) return 'city';
  if (/(state|province|region|county|address-level1|kraj)/i.test(signal)) return 'state';
  if (/(country|nation|krajin)/i.test(signal)) return 'country';
  if (/(where\s*(do\s*)?you\s*live|your\s*location|hometown|residence)/i.test(signal)) return 'location';
  if (/(company|organization|org|employer|business\s*name|firma)/i.test(signal)) return 'company';
  if (/(occupation|job|profession|trade|career|what\s*do\s*you\s*do|zamestn)/i.test(signal)) return 'occupation';
  if (/(website|homepage|home[\s_-]?page|portfolio|blog)/i.test(signal)) return 'website';
  if (/(how\s*did\s*you\s*(hear|find)|where\s*did\s*you\s*(hear|find)|referred\s*by|referral|referrer)/i.test(signal)) return 'referral_source';
  if (/(experience|skill\s*level|years\s*in|background|how\s*long)/i.test(signal)) return 'experience';
  if (/(why\s*(are\s*you|do\s*you|join)|reason\s*for\s*join|what\s*brings\s*you|goals)/i.test(signal)) return 'reason';
  if (/(hobb|interest|favorite|model|aircraft|plane|car|sport|topic|equipment|tools|gear|projects|specialt)/i.test(signal)) return 'interests';
  if (/(bio|about\s*(me|you|yourself)|tell\s*us\s*about|description|intro|signature|profile\s*text)/i.test(signal)) return 'bio';
  if (/(real\s*name|full\s*name|your\s*name|display\s*name)/i.test(signal)) return 'full_name';
  if (/(gender|sex|pohlav)/i.test(signal)) return 'gender';
  if (/(^|[\s_-])age([\s_-]|$)|how\s*old/i.test(signal)) return 'age';
  if (/(language|lang|jazyk)/i.test(signal)) return 'language';
  if (/(security\s*answer|secret\s*answer|hint\s*answer|maiden\s*name|pet\s*name|favorite\s*color|first\s*school)/i.test(signal)) return 'security_answer';
  if (/(invite\s*code|promo\s*code|coupon|voucher)/i.test(signal)) return 'skip_optional';
  return field.role || inferFieldRole(field);
}

function fitTextLength(text, minLength = 0, maxLength = 0, fallbackPadding = ' member') {
  let out = String(text ?? '');
  if (minLength > 0 && out.length < minLength) {
    while (out.length < minLength) out += fallbackPadding;
  }
  if (maxLength > 0 && out.length > maxLength) {
    out = out.slice(0, maxLength).trimEnd();
  }
  return out;
}

function computeAgeFromDob(dob) {
  if (!dob?.year) return 28;
  const now = new Date();
  let age = now.getFullYear() - Number(dob.year);
  if (dob.month && (now.getMonth() + 1) < Number(dob.month)) age--;
  return Math.max(18, Math.min(85, age));
}

function generateBuiltinValue(field, config) {
  const geo = inferGeoProfile(config);
  const names = inferNameParts(config);
  const subRole = classifyDetailedSubRole(field);
  const shouldInvent = Boolean(field.required || field.inRequiredSection);

  if (subRole === 'captcha') return null;
  if (subRole === 'skip_optional' && !shouldInvent) return null;

  if (field.tag === 'select') {
    const options = field.options ?? [];
    if (subRole === 'country') {
      return matchSelectOption(options, [geo.countryCode, geo.country]) ?? pickFirstRealOption(options);
    }
    if (subRole === 'state') {
      return matchSelectOption(options, [geo.stateCode, geo.state]) ?? pickFirstRealOption(options);
    }
    if (subRole === 'timezone' && config.timezone) {
      return matchSelectOption(options, timezoneSelectCandidates(config.timezone)) ?? pickFirstRealOption(options);
    }
    if (subRole === 'gender') {
      return matchSelectOption(options, ['prefer not to say', 'other', 'male', 'm']) ?? pickFirstRealOption(options);
    }
    if (subRole === 'language') {
      return matchSelectOption(options, ['english', 'en', 'en-us']) ?? pickFirstRealOption(options);
    }
    if (shouldInvent || field.hasEmptySelection !== false) {
      return pickFirstRealOption(options);
    }
    return null;
  }

  if (field.type === 'radio') {
    return true;
  }

  if (field.type === 'checkbox') {
    if (field.role === 'tos_consent' || shouldInvent) return true;
    return null;
  }

  if (field.type === 'number') {
    const min = Number.isFinite(Number(field.min)) && field.min !== '' && field.min !== null ? Number(field.min) : null;
    const max = Number.isFinite(Number(field.max)) && field.max !== '' && field.max !== null ? Number(field.max) : null;
    let num = subRole === 'age' ? computeAgeFromDob(config.dob) : (subRole === 'zip' ? Number(String(geo.zip).replace(/\D/g, '')) || 10001 : 25);
    if (min !== null && num < min) num = min;
    if (max !== null && num > max) num = max;
    return String(Math.round(num));
  }

  if (field.type === 'url') {
    return 'https://example.com';
  }

  if (field.type === 'date') {
    if (config.dob?.year && config.dob?.month && config.dob?.day) {
      return `${config.dob.year}-${String(config.dob.month).padStart(2, '0')}-${String(config.dob.day).padStart(2, '0')}`;
    }
    return '1996-06-14';
  }

  if (field.type === 'email') {
    return config.secondaryEmail || config.primaryEmail || null;
  }

  if (field.type === 'tel') {
    return fitTextLength(geo.phone, field.minLength, field.maxLength, '0');
  }

  const signal = [field.name, field.id, field.label, field.description, field.placeholder].filter(Boolean).join(' ').toLowerCase();
  const minLen = field.minLength || 0;
  const maxLen = field.maxLength || 0;

  let value = null;
  switch (subRole) {
    case 'zip': value = geo.zip; break;
    case 'city': value = geo.city; break;
    case 'state': value = geo.state; break;
    case 'country': value = geo.country; break;
    case 'street': value = geo.street; break;
    case 'address2': value = 'Apt 4B'; break;
    case 'location': value = config.location || `${geo.city}, ${geo.country}`; break;
    case 'timezone': value = config.timezone || 'UTC'; break;
    case 'first_name': value = names.first; break;
    case 'last_name': value = names.last; break;
    case 'full_name': value = names.full; break;
    case 'phone': value = geo.phone; break;
    case 'company': value = 'Independent'; break;
    case 'occupation': value = 'Specialist'; break;
    case 'website': value = 'https://example.com'; break;
    case 'referral_source': value = 'Google search'; break;
    case 'experience': value = 'A few years of hands-on experience'; break;
    case 'reason': value = 'Joining discussions and learning from the community'; break;
    case 'interests': value = 'General topics and learning new skills'; break;
    case 'bio': value = 'Glad to join the community and learn from other members.'; break;
    case 'gender': value = 'Other'; break;
    case 'age': value = String(computeAgeFromDob(config.dob)); break;
    case 'dob_year': value = String(config.dob?.year || 1994); break;
    case 'dob_month': value = String(config.dob?.month || 6).padStart(2, '0'); break;
    case 'dob_day': value = String(config.dob?.day || 15).padStart(2, '0'); break;
    case 'dob_full': value = '06/15/1994'; break;
    case 'language': value = 'English'; break;
    case 'security_answer': {
      if (/color/i.test(signal)) value = 'Blue';
      else if (/pet/i.test(signal)) value = 'Max';
      else if (/school/i.test(signal)) value = 'Central High';
      else if (/city|born/i.test(signal)) value = geo.city;
      else value = 'BlueRiver';
      break;
    }
    default: {
      // Fill ALL empty visible fields (both required and optional!) with a logical, context-aware answer
      if (/(how\s*many|number\s*of|count|quantity|\byears\b)/i.test(signal)) {
        value = '3';
      } else if (/(yes\s*or\s*no|^\s*(do\s*you|have\s*you|are\s*you))/i.test(signal)) {
        value = 'Yes';
      } else if (/(when|year|since)/i.test(signal)) {
        value = '2021';
      } else if (/(where|from|area|district|neighborhood)/i.test(signal)) {
        value = config.location || geo.city;
      } else if (/(name|call\s*you|nick)/i.test(signal)) {
        value = names.first;
      } else if (/(code|pin|id\b)/i.test(signal)) {
        value = '1042';
      } else if (/(size|scale|level)/i.test(signal)) {
        value = 'Medium';
      } else if (field.tag === 'textarea' || minLen >= 12 || /(why|what|describe|explain|tell|comment|detail)/i.test(signal)) {
        value = 'Joining discussions and learning from the community';
      } else {
        value = 'General interest';
      }
      break;
    }
  }

  if (value === null || value === '') return null;
  return fitTextLength(value, minLen, maxLen);
}

function pickFirstRealOption(options) {
  const usable = (options ?? []).filter(opt =>
    !opt.disabled &&
    String(opt.value ?? '').trim() !== '' &&
    !/^(-+\s*|select\b|choose\b|please\b|vyber|\(select|\(none\))/i.test(String(opt.label ?? '').trim())
  );
  return usable[0]?.value ?? null;
}

function timezoneSelectCandidates(ianaTimezone) {
  if (!ianaTimezone) return [];
  const candidates = [ianaTimezone];
  const cityPart = ianaTimezone.split('/').pop()?.replace(/_/g, ' ');
  if (cityPart) candidates.push(cityPart);

  // Add region aliases (e.g. America/Los_Angeles -> Pacific Time)
  const regionAliases = {
    'America/New_York': ['Eastern Time', 'US & Canada'],
    'America/Chicago': ['Central Time'],
    'America/Denver': ['Mountain Time'],
    'America/Los_Angeles': ['Pacific Time'],
    'America/Toronto': ['Eastern Time'],
    'Europe/London': ['Western Europe Time', 'London', 'GMT'],
    'Europe/Bratislava': ['Brussels, Copenhagen, Madrid, Paris', 'Central European'],
    'Europe/Prague': ['Brussels, Copenhagen, Madrid, Paris', 'Central European'],
    'Europe/Berlin': ['Brussels, Copenhagen, Madrid, Paris', 'Central European'],
    'Europe/Warsaw': ['Brussels, Copenhagen, Madrid, Paris', 'Central European'],
    'Europe/Vienna': ['Brussels, Copenhagen, Madrid, Paris', 'Central European'],
    'Europe/Paris': ['Brussels, Copenhagen, Madrid, Paris', 'Central European']
  };
  if (regionAliases[ianaTimezone]) {
    candidates.push(...regionAliases[ianaTimezone]);
  }

  // Compute standard (Jan 1) and current GMT offsets for vBulletin-style "(GMT -8:00) ..." options
  const addOffset = date => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: ianaTimezone, timeZoneName: 'shortOffset' }).formatToParts(date);
      const tzPart = parts.find(p => p.type === 'timeZoneName')?.value || '';
      const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(tzPart);
      if (m) {
        const sign = m[1];
        const hours = Number(m[2]);
        const mins = m[3] || '00';
        const hStr = String(hours);
        const hPad = hStr.padStart(2, '0');
        candidates.push(
          `GMT ${sign}${hStr}:${mins}`,
          `GMT${sign}${hStr}:${mins}`,
          `GMT ${sign}${hPad}:${mins}`,
          `GMT${sign}${hPad}:${mins}`,
          `UTC ${sign}${hStr}:${mins}`,
          `${sign}${hStr}:${mins}`,
          `${sign}${hStr}`
        );
      } else if (tzPart === 'GMT' || tzPart === 'UTC') {
        candidates.push('GMT', 'UTC', '0:00');
      }
    } catch {
      // ignore invalid timezone
    }
  };
  // Prefer standard (non-DST) offset first because forums like vBulletin list standard GMT offsets
  addOffset(new Date(Date.UTC(2026, 0, 15)));
  addOffset(new Date());
  return [...new Set(candidates)];
}

const US_COUNTRY_CANDIDATES = ['United States', 'United States of America', 'United States (US)', 'USA', 'US', 'U.S.A.', 'U.S.'];

const COUNTRY_CODE_ALIASES = {
  US: US_COUNTRY_CANDIDATES,
  GB: ['United Kingdom', 'UK', 'Great Britain', 'England', 'GB'],
  UK: ['United Kingdom', 'UK', 'Great Britain', 'GB'],
  CZ: ['Czechia', 'Czech Republic', 'CZ'],
  SK: ['Slovakia', 'Slovak Republic', 'SK'],
  NL: ['Netherlands', 'The Netherlands', 'Holland', 'NL'],
  KR: ['South Korea', 'Korea, Republic of', 'Republic of Korea', 'KR'],
  AE: ['United Arab Emirates', 'UAE', 'AE'],
  RU: ['Russia', 'Russian Federation', 'RU'],
  TW: ['Taiwan', 'Taiwan, Province of China', 'TW']
};

function resolveCountryNameFromCode(countryCode) {
  const code = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(code)) return '';
  try {
    const display = new Intl.DisplayNames(['en'], { type: 'region' });
    return String(display.of(code) || '').trim();
  } catch {
    return '';
  }
}

function countryCandidatesForCode(countryCode) {
  const code = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(code)) return [];
  const name = resolveCountryNameFromCode(code);
  const aliases = COUNTRY_CODE_ALIASES[code] ?? [];
  return [...new Set([name, ...aliases, code].filter(Boolean))];
}

function looksLikeCountrySelect(field) {
  if (!field || field.tag !== 'select') return false;
  const sig = [field.name, field.id, field.label, field.description, field.rowContext, field.placeholder, field.autocomplete].filter(Boolean).join(' ').toLowerCase();
  if (/\b(country|nation|jurisdiction|residence|citizenship|krajin|stat)\b/i.test(sig)) return true;
  const opts = field.options ?? [];
  if (opts.length >= 20) {
    const labels = opts.map(o => String(o.label || '').trim().toLowerCase());
    const hasUs = labels.some(l => l === 'united states' || l === 'united states of america' || l === 'usa');
    const hasOthers = labels.some(l => l === 'canada' || l === 'united kingdom' || l === 'germany' || l === 'afghanistan' || l === 'algeria');
    if (hasUs && hasOthers) return true;
  }
  return false;
}

function mapKnownFieldFromConfig(field, config, { routeCountryCode = '' } = {}) {
  const role = field.role || inferFieldRole(field);
  const subRole = classifyDetailedSubRole(field);

  // Never touch captcha or hidden/submit/file fields
  if (['captcha', 'csrf_token', 'hidden', 'submit'].includes(role) || subRole === 'captcha') {
    return { skip: true };
  }

  // Country / legal-residence selectors pick the active IP's country first, falling back to United States (US) if absent!
  if (field.tag === 'select' && (subRole === 'country' || looksLikeCountrySelect(field))) {
    const ipCandidates = countryCandidatesForCode(routeCountryCode);
    if (ipCandidates.length) {
      const ipMatch = matchSelectOption(field.options, ipCandidates);
      if (ipMatch !== null) return { value: ipMatch, source: 'config' };
    }
    const usMatch = matchSelectOption(field.options, US_COUNTRY_CANDIDATES);
    if (usMatch !== null) return { value: usMatch, source: 'config' };
  }

  if (role === 'email' || role === 'confirm_email') {
    return config.primaryEmail ? { value: config.primaryEmail, source: 'config' } : null;
  }
  if (role === 'username') {
    return config.username ? { value: config.username, source: 'config' } : null;
  }
  if (role === 'password' || role === 'confirm_password') {
    return config.password ? { value: config.password, source: 'config' } : null;
  }
  if (role === 'dob_day' && config.dob?.day) {
    const dayStr = String(config.dob.day);
    const padded = dayStr.padStart(2, '0');
    if (field.tag === 'select') {
      const matched = matchSelectOption(field.options, [dayStr, padded]);
      return matched !== null ? { value: matched, source: 'config' } : null;
    }
    return { value: padded, source: 'config' };
  }
  if (role === 'dob_month' && config.dob?.month) {
    const m = Number(config.dob.month);
    const mStr = String(m);
    const padded = mStr.padStart(2, '0');
    if (field.tag === 'select') {
      const names = MONTH_NAMES[m - 1] ?? [];
      const matched = matchSelectOption(field.options, [mStr, padded, ...names]);
      return matched !== null ? { value: matched, source: 'config' } : null;
    }
    return { value: padded, source: 'config' };
  }
  if (role === 'dob_year' && config.dob?.year) {
    const yStr = String(config.dob.year);
    if (field.tag === 'select') {
      const matched = matchSelectOption(field.options, [yStr]);
      return matched !== null ? { value: matched, source: 'config' } : null;
    }
    return { value: yStr, source: 'config' };
  }
  if (role === 'dob_full' && field.tag !== 'select' && config.dob?.day && config.dob?.month && config.dob?.year) {
    const y = String(config.dob.year);
    const m = String(config.dob.month).padStart(2, '0');
    const d = String(config.dob.day).padStart(2, '0');
    const formatted = field.type === 'date' ? `${y}-${m}-${d}` : `${m}/${d}/${y}`;
    return { value: formatted, source: 'config' };
  }
  if (role === 'timezone' && config.timezone) {
    if (field.tag === 'select') {
      const matched = matchSelectOption(field.options, timezoneSelectCandidates(config.timezone));
      return matched !== null ? { value: matched, source: 'config' } : null;
    }
    return { value: config.timezone, source: 'config' };
  }
  // If a generic location input exists (not zip/street/state/country), fill config.location directly
  if (role === 'location' && subRole === 'location' && config.location && field.tag !== 'select') {
    return { value: config.location, source: 'config' };
  }
  if (role === 'tos_consent' && field.type === 'checkbox') {
    return { value: true, source: 'config' };
  }
  if (role === 'marketing_consent' && field.type === 'checkbox') {
    return { skip: true };
  }

  return null;
}

// --- External LLM / Local LM caller (Ollama, LM Studio, OpenAI, Gemini) ---

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw Error('AI model did not return a JSON object.');
  return JSON.parse(candidate.slice(start, end + 1));
}

function buildLlmPrompt(unknownFields, config, pageTitle = '', { routeCountryCode = '' } = {}) {
  const ipCode = typeof routeCountryCode === 'string' && /^[A-Z]{2}$/i.test(routeCountryCode.trim())
    ? routeCountryCode.trim().toUpperCase()
    : '';
  const ipCountryName = ipCode ? (resolveCountryNameFromCode(ipCode) || ipCode) : '';
  const preferredCountryLabel = ipCountryName ? `${ipCountryName} (${ipCode})` : 'United States (US)';
  const ipCandidatesLower = countryCandidatesForCode(ipCode).map(s => s.toLowerCase());

  // Never include password in LLM prompts!
  const safeProfile = {
    username: config.username || '',
    primaryEmailDomain: config.primaryEmail?.includes('@') ? config.primaryEmail.split('@')[1] : '',
    dob: config.dob?.year ? `${config.dob.year}-${String(config.dob.month).padStart(2, '0')}-${String(config.dob.day).padStart(2, '0')}` : '',
    location: config.location || '',
    timezone: config.timezone || '',
    activeIpCountry: preferredCountryLabel,
    targetUrl: config.targetUrl || '',
    pageTitle: pageTitle || ''
  };
  const selectOptionsForPrompt = f => {
    if (f.tag !== 'select') return undefined;
    const all = (f.options ?? []).map(o => ({ value: o.value, label: o.label }));
    if (all.length <= 80) return all;
    // Never truncate the active IP's country OR United States / US out of large dropdowns!
    const prioritized = [];
    const seen = new Set();
    const push = opt => {
      const k = `${opt.value}|${opt.label}`;
      if (seen.has(k)) return;
      seen.add(k);
      prioritized.push(opt);
    };
    for (const opt of all) {
      const low = `${opt.value} ${opt.label}`.toLowerCase();
      if (ipCandidatesLower.some(cand => cand && (low.includes(cand) || opt.value.toLowerCase() === cand))) {
        push(opt);
      }
    }
    for (const opt of all) {
      if (/(united states|\busa\b|^us$|america\/)/i.test(`${opt.value} ${opt.label}`)) push(opt);
    }
    for (const opt of all) {
      push(opt);
      if (prioritized.length >= 100) break;
    }
    return prioritized;
  };

  const fieldDescriptors = unknownFields.map(f => ({
    key: f.key,
    tag: f.tag,
    type: f.type,
    name: f.name,
    id: f.id,
    label: f.label,
    description: f.description || undefined,
    section: f.sectionTitle || undefined,
    context: f.rowContext || undefined,
    placeholder: f.placeholder || undefined,
    required: f.required,
    minLength: f.minLength || undefined,
    maxLength: f.maxLength || undefined,
    min: f.min || undefined,
    max: f.max || undefined,
    options: selectOptionsForPrompt(f)
  }));

  return [
    'You are a form-filling assistant for any website or forum. Generate a realistic, specific, coherent value for EVERY field listed below based on the page title, URL, user geography, and each field label/description/context.',
    'Rules:',
    '1. You MUST include EVERY single field "key" in the output JSON with a non-empty, tailored answer — do NOT omit any key and do NOT return null or empty strings.',
    '2. Match the geography of the user config location/timezone and the exact topic/context of the page and field.',
    `3. For ANY country, region, jurisdiction, or legal/privacy/GDPR country question (dropdown, radio, checkbox, or text — e.g. "Choose your country for law reasons"), ALWAYS choose the active IP country: "${preferredCountryLabel}". If "${preferredCountryLabel}" is NOT available among the options, ALWAYS fall back to "United States" / "US" / "USA" (NEVER pick random countries like Algeria, Bermuda, Afghanistan, etc.).`,
    '4. Respect minLength, maxLength, min, and max constraints on each field.',
    '5. For <select> fields, return ONLY an exact "value" string from the provided options array.',
    `6. For checkbox or radio fields, return a boolean (true/false). Leave marketing/promo checkboxes false; for country/region radio groups, return true ONLY for "${preferredCountryLabel}" (or "United States" if not present).`,
    '7. Respond ONLY with a valid JSON object of the form {"fields": {"<exact key>": "<value>"}} and nothing else.',
    '',
    'User context (non-secret): ' + JSON.stringify(safeProfile),
    'Extra fields to fill: ' + JSON.stringify(fieldDescriptors)
  ].join('\n');
}

function combineAbortSignals(timeoutMs, externalSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeout;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeout, externalSignal]);
  }
  return externalSignal;
}

async function callLlmProvider(aiSettings, prompt, fetchFn = globalThis.fetch, externalSignal = null, { timeoutMs = 15000 } = {}) {
  if (typeof fetchFn !== 'function') throw Error('Fetch API is unavailable.');
  if (externalSignal?.aborted) throw Error('Aborted');
  const { provider, baseUrl, model, apiKey } = aiSettings;
  const signal = combineAbortSignals(timeoutMs, externalSignal);

  if (provider === 'gemini') {
    if (!apiKey) throw Error('Enter a Gemini API key in AI Model settings.');
    const endpoint = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
      })
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw Error(`Gemini API returned HTTP ${response.status}${text ? ': ' + text.slice(0, 160) : ''}`);
    }
    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') ?? '';
    return extractJsonObject(text);
  }

  // OpenAI-compatible: covers Ollama (/v1/chat/completions), LM Studio, OpenAI, OpenRouter, Groq
  if (provider === 'openai' && !apiKey) {
    throw Error('Enter an API key in AI Model settings (or choose Ollama / LM Studio / Built-in).');
  }
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const endpoint = `${baseUrl}/chat/completions`;
  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model,
      temperature: 0.3,
      messages: [
        { role: 'system', content: 'Respond only with a valid JSON object matching {"fields": {...}}.' },
        { role: 'user', content: prompt }
      ]
    })
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw Error(`AI endpoint returned HTTP ${response.status}${text ? ': ' + text.slice(0, 160) : ''}`);
  }
  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content ?? '';
  return extractJsonObject(content);
}

async function testAiConnection(aiSettings, fetchFn = globalThis.fetch) {
  const started = Date.now();
  if (aiSettings.provider === 'builtin') {
    return {
      ok: true,
      provider: 'builtin',
      model: aiSettings.model,
      sample: { city: 'New York', zip: '10001' },
      duration: Date.now() - started
    };
  }
  const sampleField = [
    { key: 'city', tag: 'input', type: 'text', name: 'city', id: 'city', label: 'City', placeholder: 'City', required: true },
    { key: 'zip', tag: 'input', type: 'text', name: 'zip', id: 'zip', label: 'ZIP Code', placeholder: 'ZIP', required: true }
  ];
  const prompt = buildLlmPrompt(sampleField, { location: 'New York', timezone: 'America/New_York', username: 'test_user' });
  const result = await callLlmProvider(aiSettings, prompt, fetchFn);
  const fields = result?.fields && typeof result.fields === 'object' ? result.fields : result;
  return {
    ok: true,
    provider: aiSettings.provider,
    model: aiSettings.model,
    sample: fields,
    duration: Date.now() - started
  };
}

function parseFallbackCredentialIndex(credentialMode) {
  if (credentialMode === 'secondary') return 0;
  if (typeof credentialMode === 'string' && credentialMode.startsWith('fallback:')) {
    const idx = Number.parseInt(credentialMode.slice('fallback:'.length), 10);
    if (Number.isInteger(idx) && idx >= 0) return idx;
  }
  return -1;
}

function resolveCredentialsForMode(config, credentialMode = 'primary') {
  if (!config || credentialMode === 'primary') return config;
  const idx = parseFallbackCredentialIndex(credentialMode);
  if (idx < 0) return config;
  const fallbacks = Array.isArray(config.fallbackEmails) ? config.fallbackEmails : [];
  const entry = fallbacks[idx] ?? (idx === 0
    ? {
        email: config.secondaryEmail,
        username: config.secondaryUsername,
        password: config.secondaryPassword
      }
    : null);
  if (!entry) return config;
  return {
    ...config,
    primaryEmail: entry.email || config.primaryEmail,
    username: entry.username || config.secondaryUsername || config.username,
    password: entry.password || config.password
  };
}

function normalizeLlmFieldsObject(response) {
  if (!response || typeof response !== 'object') return null;
  const raw = response.fields ?? response;
  if (Array.isArray(raw)) {
    const mapped = Object.create(null);
    for (const item of raw) {
      if (item && typeof item === 'object' && item.key !== undefined && item.value !== undefined) {
        mapped[String(item.key)] = item.value;
      }
    }
    return mapped;
  }
  return raw && typeof raw === 'object' ? raw : null;
}

function lookupLlmFieldValue(llmValues, field) {
  if (!llmValues || typeof llmValues !== 'object') return { found: false, value: undefined };
  const unwrap = v => (v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, 'value') ? v.value : v);
  const candidates = [field.key, field.name, field.id].filter(Boolean);
  for (const cand of candidates) {
    if (Object.hasOwn(llmValues, cand)) {
      return { found: true, value: unwrap(llmValues[cand]) };
    }
  }
  const lowerMap = new Map(Object.entries(llmValues).map(([k, v]) => [k.toLowerCase(), v]));
  for (const cand of candidates) {
    const low = cand.toLowerCase();
    if (lowerMap.has(low)) {
      return { found: true, value: unwrap(lowerMap.get(low)) };
    }
  }
  return { found: false, value: undefined };
}

async function buildFieldFillPlan(liveFields, config, aiSettings = null, { fetchFn, pageTitle = '', passwordsOnly = false, credentialMode = 'primary', routeCountryCode = '', signal = null } = {}) {
  const activeConfig = resolveCredentialsForMode(config, credentialMode);
  const plan = [];
  const unknownFields = [];
  let missingPasswordCount = 0;

  const handledRadioGroups = new Set();
  for (const rawField of liveFields) {
    const field = { ...rawField, role: rawField.role || inferFieldRole(rawField) };
    const isPasswordField = field.type === 'password' || field.role === 'password' || field.role === 'confirm_password';
    if (passwordsOnly && !isPasswordField) continue;

    if (field.type === 'radio') {
      const groupKey = field.name || field.key;
      if (handledRadioGroups.has(groupKey)) continue;
      if (!isCaptchaLike(field)) {
        handledRadioGroups.add(groupKey);
        unknownFields.push(field);
      }
      continue;
    }
    const mapped = mapKnownFieldFromConfig(field, activeConfig, { routeCountryCode });
    if (mapped?.skip) continue;
    if (mapped && mapped.value !== null && mapped.value !== undefined && mapped.value !== '') {
      plan.push({ key: field.key, field, value: mapped.value, source: 'config' });
    } else if (isPasswordField) {
      missingPasswordCount++;
    } else {
      // Never ask AI to invent passwords — only unknown non-password fields (city, zip, address, name, etc.)
      unknownFields.push(field);
    }
  }

  let aiProviderUsed = 'builtin';
  let aiWarning = missingPasswordCount > 0 ? 'Password field skipped (no password saved in config)' : '';
  const aiEnabled = !passwordsOnly && (aiSettings ? aiSettings.enabled !== false : true);

  if (unknownFields.length && aiEnabled) {
    let llmValues = null;
    if (aiSettings && aiSettings.provider && aiSettings.provider !== 'builtin') {
      try {
        const prompt = buildLlmPrompt(unknownFields, activeConfig, pageTitle, { routeCountryCode });
        const response = await callLlmProvider(aiSettings, prompt, fetchFn, signal);
        const obj = normalizeLlmFieldsObject(response);
        if (obj) {
          llmValues = obj;
          aiProviderUsed = `${aiSettings.provider}:${aiSettings.model}`;
        }
      } catch (error) {
        if (signal?.aborted) {
          return { plan: [], aiProviderUsed, aiWarning: '', aborted: true };
        }
        aiWarning = `AI (${aiSettings.provider}) fallback to built-in: ${error.message}`;
      }
    }
    if (signal?.aborted) {
      return { plan: [], aiProviderUsed, aiWarning: '', aborted: true };
    }

    for (const field of unknownFields) {
      const hit = lookupLlmFieldValue(llmValues, field);
      let value = hit.found ? hit.value : undefined;
      let fromLlm = hit.found;
      if (field.tag === 'select' && value !== undefined && value !== null) {
        const validMatch = matchSelectOption(field.options, [String(value)]);
        value = validMatch;
      }
      if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
        fromLlm = false;
        value = generateBuiltinValue(field, activeConfig);
      }
      if (value !== undefined && value !== null && (typeof value !== 'string' || value.trim() !== '')) {
        const trimmed = typeof value === 'string' && field.maxLength > 0 ? value.slice(0, field.maxLength) : value;
        plan.push({
          key: field.key,
          field,
          value: trimmed,
          source: fromLlm ? 'ai-llm' : 'ai-local'
        });
      }
    }
  }

  return { plan, aiProviderUsed, aiWarning };
}

async function inspectFrameFields(frame, keyPrefix = 'f') {
  return frame.evaluate(prefix => {
    // Clear stale fill keys from any earlier pass so selectors never collide in Playwright strict mode
    document.querySelectorAll('[data-pd-fill-key]').forEach(node => node.removeAttribute('data-pd-fill-key'));

    const isVisible = el => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && (rect.width > 0 || rect.height > 0);
    };

    const isFillableControl = el => {
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;
      if (['hidden', 'submit', 'button', 'reset', 'image', 'file', 'search'].includes(type)) return false;
      if (el.disabled || el.readOnly) return false;
      return isVisible(el);
    };

    // Prefer the active registration modal/form instead of header quick-login, site search, cookie banners, or newsletter boxes
    const MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .overlay-container .overlay, .overlay.is-active, .modal.show, .modal.in, .modal.is-active, .modal.open, .modal-dialog, .xf-overlay, .ipsDialog, .d-modal, .ModalManager .Modal, .popup.open, .popup.active';
    const isCookieBanner = node => {
      if (!node) return false;
      const sig = [node.id, typeof node.className === 'string' ? node.className : '', node.getAttribute?.('aria-label')].filter(Boolean).join(' ').toLowerCase();
      if (/(onetrust|ot-sdk|cookie-?banner|cookie-?consent|cookie-?notice|cookie-?policy|qc-cmp|fc-consent|didomi|cookiebot|your choice on cookies)/i.test(sig)) return true;
      const txt = (node.innerText || '').slice(0, 260).toLowerCase();
      return /(your choice on cookies|we and our \d+ partners|we use cookies|this website uses cookies|manage cookie)/i.test(txt);
    };
    const isNewsletterBlock = node => {
      if (!node) return false;
      const meta = [node.getAttribute?.('action'), node.id, node.getAttribute?.('name'), typeof node.className === 'string' ? node.className : ''].filter(Boolean).join(' ').toLowerCase();
      const txt = (node.innerText || '').slice(0, 320).toLowerCase();
      const hasPassword = Boolean(node.querySelector?.('input[type="password"]'));
      const hasUsername = Array.from(node.querySelectorAll?.('input, textarea') || []).some(c =>
        /\b(username|user_?name|display_?name|nickname|handle)\b/i.test([c.name, c.id, c.placeholder, c.autocomplete].join(' '))
      );
      if (hasPassword || hasUsername) return false;
      return /(newsletter|mailing\s*list|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?|updates)|unsubscribe\s+anytime|withdraw\s+(?:my|your)\s+consent|\bsubscribe\b)/i.test(`${meta} ${txt}`);
    };
    const isInsideModal = node => {
      if (!node) return false;
      const m = node.closest?.(MODAL_SELECTOR);
      return Boolean(m && isVisible(m) && !isCookieBanner(m));
    };
    const scoreAuthContainer = container => {
      if (isCookieBanner(container)) return { score: -100, controls: [] };
      const controls = Array.from(container.querySelectorAll('input, select, textarea')).filter(isFillableControl);
      if (!controls.length) return { score: -Infinity, controls };
      const meta = [container.getAttribute?.('action'), container.id, container.getAttribute?.('name'), typeof container.className === 'string' ? container.className : ''].filter(Boolean).join(' ').toLowerCase();
      const modalRoot = container.closest?.(MODAL_SELECTOR) || (container.matches?.(MODAL_SELECTOR) ? container : null);
      const inModal = Boolean(modalRoot && isVisible(modalRoot) && !isCookieBanner(modalRoot));
      const heading = Array.from((inModal ? modalRoot : container).querySelectorAll('h1, h2, h3, h4, .overlay-title, .modal-title, .p-title-value, .blockhead, legend'))
        .filter(isVisible).slice(0, 2).map(n => (n.innerText || '').trim()).join(' ').toLowerCase();
      const submitTxt = Array.from(container.querySelectorAll('button, input[type="submit"], input[type="button"]'))
        .filter(b => !b.disabled && isVisible(b))
        .map(b => (b.innerText || b.value || '').trim()).join(' ').toLowerCase();
      const containerText = ((inModal ? modalRoot : container).innerText || '').toLowerCase();

      const pwCount = controls.filter(c => (c.type || '').toLowerCase() === 'password').length;
      const hasEmail = controls.some(c => (c.type || '').toLowerCase() === 'email' || (/\b(e-?mail|emailaddress)\b/i.test([c.name, c.id, c.placeholder].join(' ')) && !/or\s+e-?mail|e-?mail\s+or/i.test([c.name, c.id, c.placeholder].join(' '))));
      const hasUser = controls.some(c => /\b(username|user_?name|display_?name|nickname|handle)\b/i.test([c.name, c.id, c.placeholder, c.autocomplete].join(' ')) && !/or\s+e-?mail|e-?mail\s+or/i.test([c.name, c.id, c.placeholder].join(' ')));
      const hasDob = controls.some(c => /(bday|birth|dob)/i.test([c.name, c.id, c.autocomplete].join(' ')));
      const hasDobOrTerms = hasDob || controls.some(c => {
        const sig = [c.name, c.id, c.autocomplete, c.closest?.('label')?.textContent || ''].join(' ').toLowerCase();
        if (/(newsletter|unsubscribe|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?)|marketing|withdraw\s+(?:my|your)\s+consent)/i.test(sig)) return false;
        return /(terms|agree|accept|privacy|rules)/i.test(sig);
      });
      const hasNewPw = controls.some(c => (c.getAttribute('autocomplete') || '').toLowerCase() === 'new-password');
      const hasRemember = controls.some(c => c.type === 'checkbox' && /(remember|stay.?logged|keep.?me)/i.test([c.name, c.id, c.closest('label')?.textContent || ''].join(' ')));
      const hasForgot = /forgot\s*(your\s*)?password|reset\s*(your\s*)?password|lost\s*(your\s*)?password/i.test(containerText);

      // Unconditionally reject newsletter / mailing-list / subscribe boxes (even if their class contains "signup" or checkbox mentions "Privacy Policy"!)
      const isNewsletterForm = pwCount === 0 && !hasUser && !hasDob &&
        (/(newsletter|mailing\s*list|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?|updates)|unsubscribe\s+anytime|withdraw\s+(?:my|your)\s+consent)/i.test(`${meta} ${heading} ${submitTxt} ${containerText.slice(0, 300)}`) ||
          /\bsubscribe\b/i.test(submitTxt));
      if (isNewsletterForm) return { score: -100, controls };

      const looksRegister = /(register|sign[\s-]*up|create\s*(an?\s*)?account|new\s*account|newuser|regform)/i.test(`${meta} ${heading} ${submitTxt}`);
      const looksLogin = /(log[\s-]*in|sign[\s-]*in)/i.test(`${meta} ${heading} ${submitTxt}`) && !looksRegister;
      const isBareLogin = pwCount === 1 && !hasDobOrTerms && !hasNewPw && !(hasEmail && hasUser) && (looksLogin || hasRemember || hasForgot);

      const isNavOrJumpForm = /(forumjump|forum\s*jump|forumdisplay|quick\s*nav|jump\s*to|search|newsletter|subscribe|sort\s*by|filter)/i.test(`${meta} ${heading} ${submitTxt} ${containerText.slice(0, 140)}`) && !looksRegister && !(hasEmail && hasUser) && pwCount === 0;
      const isOnlySelectJump = controls.every(c => c.tagName === 'SELECT') && controls.length <= 2 && !hasDobOrTerms && !looksRegister;

      if (isBareLogin || isNavOrJumpForm || isOnlySelectJump) return { score: -100, controls };

      let score = controls.length;
      if (inModal) score += 35;
      if (looksRegister) score += 24;
      if (hasEmail && hasUser) score += 22;
      if (pwCount >= 2 || hasNewPw) score += 20;
      if (hasDobOrTerms) score += 14;
      if (controls.some(c => /(email|confirm|bday|birth|month|year)/i.test([c.name, c.id, c.type].join(' ')))) score += 10;
      if (controls.length >= 4) score += 6;
      if (/(login|signin|sign-in|search|newsletter)/i.test(meta) && !/register|signup/i.test(meta)) score -= 25;
      if (!inModal && container.closest('header, nav, footer, [role="search"], #navbar, .navbar')) score -= 18;
      return { score, controls };
    };

    const candidateContainers = Array.from(document.querySelectorAll('form'));
    for (const modal of document.querySelectorAll(MODAL_SELECTOR)) {
      if (!isVisible(modal) || isCookieBanner(modal)) continue;
      if (!modal.querySelector('form') && modal.querySelector('input, select, textarea')) {
        candidateContainers.push(modal);
      }
    }

    const aiMarkedForm = document.querySelector('[data-pd-ai-reg-form="1"]');
    let bestForm = (aiMarkedForm && isVisible(aiMarkedForm)) ? aiMarkedForm : null;
    let bestScore = bestForm ? 1000 : -Infinity;
    if (!bestForm) {
      for (const container of candidateContainers) {
        const { score } = scoreAuthContainer(container);
        if (score > bestScore) {
          bestScore = score;
          bestForm = container;
        }
      }
    }

    const useRegForm = Boolean(bestForm && bestScore > 0);
    // If all visible forms on the page are rejected login/search/newsletter forms (bestScore <= -50), don't accidentally fill them via document fallback
    if (!useRegForm && candidateContainers.length > 0 && bestScore <= -50) {
      return { pageTitle: document.title || '', fields: [] };
    }
    const root = useRegForm ? bestForm : document;
    const elements = Array.from(root.querySelectorAll('input, select, textarea')).filter(el => {
      if (!isFillableControl(el)) return false;
      if (!useRegForm && !isInsideModal(el) && el.closest('header, nav, footer, [role="search"]')) return false;
      if (!useRegForm) {
        const block = el.closest('form, section, aside, [class*="newsletter"], [id*="newsletter"], [class*="subscribe"], [id*="subscribe"]') || el.parentElement?.parentElement;
        if (isCookieBanner(block) || isNewsletterBlock(block)) return false;
      }
      return true;
    });

    const cleanText = node => {
      if (!node) return '';
      const clone = node.cloneNode(true);
      clone.querySelectorAll('input, select, textarea, button, script, style').forEach(n => n.remove());
      return (clone.textContent || '').replace(/\s+/g, ' ').trim();
    };

    const getLabel = el => {
      if (el.id) {
        const forLbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (forLbl) return cleanText(forLbl);
      }
      const ariaLabel = el.getAttribute('aria-label');
      if (ariaLabel) return ariaLabel.trim();
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy.split(/\s+/).map(id => cleanText(document.getElementById(id))).filter(Boolean).join(' ');
        if (text) return text;
      }
      const wrapping = el.closest('label');
      if (wrapping) {
        const text = cleanText(wrapping);
        if (text) return text;
      }
      const prevEl = el.previousElementSibling;
      if (prevEl && ['LABEL', 'SPAN', 'DIV', 'STRONG', 'B', 'P', 'H4', 'H5'].includes(prevEl.tagName)) {
        const sibText = cleanText(prevEl);
        if (sibText && sibText.length <= 120) return sibText;
      }
      // Check parent's previous sibling (covers .col-4/.col-8, .rightcol, <dt>/<dd>, <td>/<td>!)
      const parentPrev = el.parentElement?.previousElementSibling;
      if (parentPrev && !parentPrev.querySelector('input, select, textarea')) {
        const pText = cleanText(parentPrev);
        if (pText && pText.length <= 140) return pText;
      }
      const dd = el.closest('dd');
      if (dd && dd.previousElementSibling && dd.previousElementSibling.tagName === 'DT') {
        const dtText = cleanText(dd.previousElementSibling);
        if (dtText && dtText.length <= 140) return dtText;
      }
      const cell = el.closest('td, th');
      if (cell && cell.previousElementSibling) {
        const prevText = cleanText(cell.previousElementSibling);
        if (prevText && prevText.length <= 140) return prevText;
      }
      const row = el.closest('.blockrow, .form-group, .field, .formRow, .input-row');
      if (row) {
        const rowLbl = row.querySelector('label, .label, dt');
        if (rowLbl && !rowLbl.contains(el)) {
          const rowText = cleanText(rowLbl);
          if (rowText && rowText.length <= 140) return rowText;
        }
      }
      const fieldset = el.closest('fieldset');
      const legend = fieldset?.querySelector(':scope > legend');
      if (legend) {
        const legText = cleanText(legend);
        if (legText && legText.length <= 120) return legText;
      }
      return '';
    };

    const getDescription = el => {
      const describedBy = el.getAttribute('aria-describedby');
      if (describedBy) {
        const text = describedBy.split(/\s+/).map(id => cleanText(document.getElementById(id))).filter(Boolean).join(' ');
        if (text) return text.slice(0, 180);
      }
      const next = el.nextElementSibling;
      if (next && ['P', 'SMALL', 'SPAN', 'DIV'].includes(next.tagName) && !next.querySelector('input, select, textarea')) {
        const text = cleanText(next);
        if (text && text.length <= 180) return text;
      }
      const row = el.closest('.blockrow, .form-group, .field, .formRow, td, dd');
      const desc = row?.querySelector('.description, .help-block, .form-text, .hint, small');
      if (desc && !desc.contains(el)) {
        const text = cleanText(desc);
        if (text && text.length <= 180) return text;
      }
      return '';
    };

    const getSectionTitle = el => {
      let cur = el.closest('.blockrow, .form-group, .field, tr, dl, fieldset, section') || el.parentElement;
      for (let depth = 0; depth < 5 && cur; depth++) {
        let sib = cur.previousElementSibling;
        for (let back = 0; back < 8 && sib; back++) {
          if (/^H[1-6]$/.test(sib.tagName) || sib.matches('.blockhead, .sectionhead, .formheader, .section-title, legend, thead, .tcat')) {
            const text = cleanText(sib);
            if (text && text.length <= 120) return text;
          }
          const heading = sib.querySelector?.('h1, h2, h3, h4, .blockhead, .sectionhead, .tcat');
          if (heading) {
            const text = cleanText(heading);
            if (text && text.length <= 120) return text;
          }
          sib = sib.previousElementSibling;
        }
        cur = cur.parentElement;
      }
      return '';
    };

    const checkedRadioNames = new Set(
      elements.filter(el => el.tagName === 'INPUT' && el.type === 'radio' && el.checked && el.name).map(el => el.name)
    );
    const results = [];
    let counter = 0;

    for (const el of elements) {
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;

      const currentValue = (tag === 'input' && !['checkbox', 'radio'].includes(type)) || tag === 'textarea'
        ? String(el.value || '').trim()
        : '';
      if (currentValue) continue;
      if ((type === 'checkbox' || type === 'radio') && el.checked) continue;
      if (type === 'radio' && el.name && checkedRadioNames.has(el.name)) continue;

      const key = prefix + (++counter);
      el.setAttribute('data-pd-fill-key', key);

      const options = tag === 'select'
        ? Array.from(el.options).slice(0, 400).map(opt => ({
            value: opt.value,
            label: (opt.textContent || '').trim(),
            disabled: opt.disabled
          }))
        : [];
      const hasEmptySelection = tag === 'select' && (
        !String(el.value || '').trim() ||
        /^(-+\s*|select\b|choose\b|please\b|vyber|\(select|\(none\))/i.test(String(el.selectedOptions?.[0]?.textContent || '').trim())
      );

      const labelText = getLabel(el).slice(0, 140);
      const description = getDescription(el);
      const sectionTitle = getSectionTitle(el);
      const rowContainer = el.closest('.blockrow, .form-group, .field, .formRow, tr, dl, fieldset');
      const rowContext = rowContainer ? cleanText(rowContainer).slice(0, 260) : '';
      const inRequiredSection = /\b(required|mandatory|povinn)/i.test(sectionTitle);
      const hasRequiredStar = /\*|\(required\)|\brequired\b/i.test(labelText + ' ' + description);

      results.push({
        key,
        tag,
        type,
        name: el.getAttribute('name') || '',
        id: el.id || '',
        label: labelText,
        description,
        sectionTitle,
        rowContext,
        inRequiredSection,
        inRegistrationForm: useRegForm,
        hasEmptySelection,
        placeholder: (el.getAttribute('placeholder') || '').slice(0, 140),
        autocomplete: (el.getAttribute('autocomplete') || '').slice(0, 80),
        required: Boolean(el.required || el.getAttribute('aria-required') === 'true' || hasRequiredStar),
        minLength: el.minLength > 0 ? el.minLength : 0,
        maxLength: el.maxLength > 0 ? el.maxLength : 0,
        min: el.getAttribute('min') ?? '',
        max: el.getAttribute('max') ?? '',
        options
      });
    }
    return { pageTitle: document.title || '', fields: results };
  }, keyPrefix);
}

async function fillTextControlResilient(locator, value) {
  const strVal = String(value);
  let filled = false;
  try {
    await locator.fill(strVal, { timeout: 1800 });
    filled = true;
  } catch {
    // Transient layout shift / overlay (e.g. AJAX username check or password strength meter)
  }

  const readCurrentValue = async () => {
    if (typeof locator.evaluate !== 'function') return filled ? strVal : '';
    try {
      return await locator.evaluate(el => String(el.value ?? ''));
    } catch {
      return '';
    }
  };

  if (!filled || (strVal && !(await readCurrentValue()))) {
    try {
      await locator.fill(strVal, { force: true, timeout: 1200 });
      filled = true;
    } catch {
      // Fall through to native DOM setter fallback
    }
  }

  if ((!filled || (strVal && !(await readCurrentValue()))) && typeof locator.evaluate === 'function') {
    const applied = await locator.evaluate((el, v) => {
      try {
        el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        el.focus?.();
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, v);
        else el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
        return String(el.value ?? '') === v;
      } catch {
        return false;
      }
    }, strVal);
    if (!applied) throw Error('Could not set input value');
    return;
  }

  if (!filled) throw Error('Could not fill input');
}

async function selectOptionResilient(locator, value) {
  const strVal = String(value);
  try {
    await locator.selectOption(strVal, { timeout: 1800 });
    return;
  } catch {
    // Fallback to force or native DOM setter
  }
  try {
    await locator.selectOption(strVal, { force: true, timeout: 1200 });
    return;
  } catch {
    // Fall through to DOM fallback
  }
  if (typeof locator.evaluate === 'function') {
    const applied = await locator.evaluate((el, v) => {
      try {
        el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
        return String(el.value ?? '') === v;
      } catch {
        return false;
      }
    }, strVal);
    if (applied) return;
  }
  throw Error('Could not select option');
}

async function checkControlResilient(locator) {
  // First: inspect in DOM whether this checkbox/radio is already checked, custom-styled,
  // or sits next to/inside a label with <a> links (e.g. "Terms and Conditions" / "Privacy Policy").
  // Using coordinate-based locator.check() on those often clicks the <a> link and redirects away!
  if (typeof locator.evaluate === 'function') {
    try {
      const domRes = await locator.evaluate(el => {
        if (!el) return { handled: false, checked: false };
        if (el.checked) return { handled: true, checked: true };

        const labelFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
        const wrapLabel = el.closest('label');
        const row = el.closest('.iconic, .form-check, .checkbox, .field, .formRow, .blockrow, dd, td, p, li, div');
        const hasNearbyLink = Boolean(
          wrapLabel?.querySelector('a[href]') ||
          labelFor?.querySelector('a[href]') ||
          row?.querySelector('a[href]') ||
          el.closest('a[href]')
        );

        let directHitIsSelf = false;
        try {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            directHitIsSelf = hit === el;
          }
        } catch {
          directHitIsSelf = false;
        }

        // If any <a> link is nearby OR the checkbox isn't directly clickable at its center
        // (e.g. custom CSS / XenForo .iconic / Bootstrap checkbox), check the <input> directly
        // without coordinate clicking so an overlapping Terms/Privacy <a> link is NEVER triggered.
        if (hasNearbyLink || !directHitIsSelf) {
          el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
          el.focus?.();
          if (!el.closest('a[href]')) {
            // Calling .click() directly on <input> only dispatches on the input and bubbles to ancestors,
            // NEVER triggering sibling <a href="..."> links inside the label!
            el.click?.();
          }
          if (!el.checked) {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
            if (setter) setter.call(el, true);
            else el.checked = true;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return { handled: true, checked: Boolean(el.checked), avoidCoordinateClick: true };
        }
        return { handled: false, checked: false, avoidCoordinateClick: false };
      });
      if (domRes?.handled && domRes?.checked) return;
      if (domRes?.avoidCoordinateClick) {
        throw Error('Could not check control safely');
      }
    } catch (err) {
      if (err?.message === 'Could not check control safely') throw err;
      // Fall through to Playwright check if evaluate is a mock/unavailable
    }
  }

  try {
    await locator.check({ timeout: 1800 });
    return;
  } catch {
    // Fallback to safe DOM setter (never force-click blindly over potential links)
  }
  if (typeof locator.evaluate === 'function') {
    const applied = await locator.evaluate(el => {
      try {
        if (el.checked) return true;
        el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        el.focus?.();
        if (!el.closest('a[href]')) el.click?.();
        if (!el.checked) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
          if (setter) setter.call(el, true);
          else el.checked = true;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return Boolean(el.checked);
      } catch {
        return false;
      }
    });
    if (applied) return;
  }
  throw Error('Could not check control');
}

async function autofillPage(page, config, aiSettings, deps = {}) {
  const signal = deps.signal ?? null;
  if (signal?.aborted) {
    return { filledCount: 0, configCount: 0, aiCount: 0, aiProviderUsed: '', aiWarning: '', aborted: true };
  }
  if (!deps.skipInitialWait && typeof page.waitForSelector === 'function') {
    await page.waitForSelector('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select, textarea', {
      state: 'visible',
      timeout: 2500
    }).catch(() => {});
  }
  if (signal?.aborted) {
    return { filledCount: 0, configCount: 0, aiCount: 0, aiProviderUsed: '', aiWarning: '', aborted: true };
  }
  if (!deps.skipInitialWait && typeof page.waitForTimeout === 'function') {
    await page.waitForTimeout(350).catch(() => {});
  }

  // Never let AI fill a real-time email one-time verification code (OTP) prompt!
  if (!deps.passwordsOnly && typeof page.evaluate === 'function') {
    const otpCheck = await detectEmailOtpPrompt(page).catch(() => ({ detected: false }));
    if (signal?.aborted) {
      return { filledCount: 0, configCount: 0, aiCount: 0, aiProviderUsed: '', aiWarning: '', aborted: true };
    }
    if (otpCheck?.detected) {
      return {
        filledCount: 0,
        configCount: 0,
        aiCount: 0,
        aiProviderUsed: '',
        aiWarning: '',
        awaitingEmailCode: true,
        otpFilled: Boolean(otpCheck.filled),
        reason: otpCheck.reason || 'Waiting for email one-time verification code (OTP).'
      };
    }
  }

  const hasLiveFrames = typeof page.frames === 'function';
  const maxPasses = !deps.passwordsOnly && hasLiveFrames ? 2 : 1;
  let totalConfigCount = 0;
  let totalAiCount = 0;
  let aiProviderUsed = '';
  let aiWarning = '';

  for (let pass = 0; pass < maxPasses; pass++) {
    if (signal?.aborted) break;
    if (pass > 0 && typeof page.waitForTimeout === 'function') {
      await page.waitForTimeout(200).catch(() => {});
    }

    const frames = hasLiveFrames ? page.frames() : [page];
    let passFilled = 0;

    for (let frameIdx = 0; frameIdx < frames.length; frameIdx++) {
      if (signal?.aborted) break;
      const frame = frames[frameIdx];
      const frameUrl = typeof frame.url === 'function' ? String(frame.url() || '') : '';
      if (/(recaptcha|hcaptcha|turnstile|arkoselabs|funcaptcha)/i.test(frameUrl)) continue;

      let inspected;
      try {
        inspected = await inspectFrameFields(frame, `f${pass}_${frameIdx}_`);
      } catch {
        continue;
      }
      if (signal?.aborted) break;
      const liveFields = Array.isArray(inspected) ? inspected : (inspected?.fields ?? []);
      const pageTitle = Array.isArray(inspected) ? '' : (inspected?.pageTitle ?? '');
      if (!liveFields.length) continue;

      const result = await buildFieldFillPlan(liveFields, config, aiSettings, { ...deps, pageTitle, signal });
      if (result.aborted || signal?.aborted) break;
      if (result.aiProviderUsed) aiProviderUsed = result.aiProviderUsed;
      if (result.aiWarning && !aiWarning) aiWarning = result.aiWarning;

      for (const item of result.plan) {
        if (signal?.aborted) break;
        const selector = `[data-pd-fill-key="${item.key}"]`;
        try {
          const locator = frame.locator(selector);
          if (item.field.tag === 'select') {
            await selectOptionResilient(locator, item.value);
          } else if (item.field.type === 'checkbox' || item.field.type === 'radio') {
            if (item.value) await checkControlResilient(locator);
          } else {
            await fillTextControlResilient(locator, item.value);
          }
          passFilled++;
          if (item.source === 'config') totalConfigCount++;
          else totalAiCount++;
        } catch {
          // Skip individual field if the page hid/detached it dynamically
        }
      }
    }

    if (pass === 0 && passFilled === 0) break;
  }

  return {
    filledCount: totalConfigCount + totalAiCount,
    configCount: totalConfigCount,
    aiCount: totalAiCount,
    aiProviderUsed,
    aiWarning,
    aborted: Boolean(signal?.aborted)
  };
}

const OUTCOME_STATUSES = ['finished', 'waiting_for_verification', 'to_be_approved', 'awaiting_email_code', 'challenge_pending', 'blocked', 'needs_attention'];

const TEMPORARY_CHALLENGE_PATTERN = /(just a moment|checking your browser|performing security verification|verifying you are human|verify you are human|one moment,?\s*please|please wait while|ddos-guard|enable javascript and cookies to continue|checking if the site connection is secure|browser verification)/i;

const EMAIL_OTP_TEXT_PATTERN = /((enter|type|input|paste|provide|submit|confirm|verify)\s+(the\s+|your\s+)?(\d[\s-]*digit\s+)?(one[\s-]*time|verification|confirmation|activation|security|email|sign[\s-]*up|auth(entication)?)\s*(code|pin|passcode|otp|token)|(one[\s-]*time\s*(code|passcode|password|pin)|\botp\b|verification\s*code|confirmation\s*code|activation\s*code|\d[\s-]*digit\s*(code|pin))[\s\S]{0,140}(sent\s*(to|via)|check\s*your\s*(e-?mail|inbox)|e-?mail|inbox|enter\s*(it|the\s*code|below))|(we\s*(have\s*)?(sent|emailed)|sent\s*(you\s*)?a)\s*(a\s*)?(\d[\s-]*digit\s+)?(one[\s-]*time\s*)?(verification|confirmation|activation|security|email)?\s*(code|pin|passcode|otp)|(zadaj(te)?|vlo[zž](te)?)\s*(jednorazov[yý]|overovac[ií]|potvrdzovac[ií]|aktiva[cč]n[yý])?\s*k[oó]d)/i;

async function detectEmailOtpPrompt(page) {
  try {
    const frames = typeof page.frames === 'function' ? page.frames() : [page];
    for (const frame of frames) {
      const frameUrl = typeof frame.url === 'function' ? String(frame.url() || '') : '';
      if (/(recaptcha|hcaptcha|turnstile|arkoselabs|funcaptcha)/i.test(frameUrl)) continue;
      let res;
      try {
        res = await frame.evaluate(() => {
          const isVisible = el => {
            if (!el) return false;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 1 && rect.height > 1;
          };

          const MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .overlay-container .overlay, .overlay.is-active, .modal.show, .modal.in, .modal.is-active, .modal.open, .modal-dialog, .xf-overlay, .ipsDialog, .d-modal, .ModalManager .Modal, .popup.open, .popup.active';
          const activeModal = Array.from(document.querySelectorAll(MODAL_SELECTOR)).find(isVisible) || null;
          const scope = activeModal || document.querySelector('main, #main_content, #content, .p-body-content, .body_wrapper') || document.body;
          if (!scope) return { detected: false, filled: false, inModal: false, reason: '' };

          const visibleInputs = Array.from(scope.querySelectorAll('input'))
            .filter(el => {
              const type = (el.getAttribute('type') || 'text').toLowerCase();
              if (!['text', 'number', 'tel', ''].includes(type)) return false;
              if (el.disabled || el.readOnly) return false;
              if (!activeModal && el.closest('header, nav, footer, [role="search"], #navbar, .navbar')) return false;
              return isVisible(el);
            });

          if (!visibleInputs.length) return { detected: false, filled: false, inModal: Boolean(activeModal), reason: '' };

          const getLabel = el => {
            if (el.id) {
              const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
              if (lbl) return (lbl.textContent || '').replace(/\s+/g, ' ').trim();
            }
            const wrap = el.closest('label');
            if (wrap) return (wrap.textContent || '').replace(/\s+/g, ' ').trim();
            return (el.getAttribute('aria-label') || '').trim();
          };

          // Check for anti-bot / human-verify / CAPTCHA text input so we don't confuse CAPTCHA with email OTP
          const isCaptchaInput = el => {
            const sig = [el.name, el.id, el.placeholder, getLabel(el), el.closest('.blockrow, tr, .form-group, .field, dd, div')?.innerText || ''].join(' ').toLowerCase();
            return /(captcha|recaptcha|hcaptcha|turnstile|human\s*verif|random\s*question|anti-?spam|not\s*a\s*robot|spell.*reverse)/i.test(sig);
          };

          const otpTextRx = /((enter|type|input|paste|provide|submit|confirm|verify)\s+(the\s+|your\s+)?(\d[\s-]*digit\s+)?(one[\s-]*time|verification|confirmation|activation|security|email|sign[\s-]*up|auth(entication)?)?\s*(code|pin|passcode|otp|token)|(one[\s-]*time\s*(code|passcode|password|pin)|\botp\b|verification\s*code|confirmation\s*code|activation\s*code|\d[\s-]*digit\s*(code|pin))[\s\S]{0,140}(sent\s*(to|via)|check\s*your\s*(e-?mail|inbox)|e-?mail|inbox|enter\s*(it|the\s*code|below))|(we\s*(have\s*)?(sent|emailed)|sent\s*(you\s*)?a)\s*(a\s*)?(\d[\s-]*digit\s+)?(one[\s-]*time\s*)?(verification|confirmation|activation|security|email)?\s*(code|pin|passcode|otp)|verify\s+your\s+e-?mail[\s\S]{0,120}\bcode\b|(zadaj(te)?|vlo[zž](te)?)\s*(jednorazov[yý]|overovac[ií]|potvrdzovac[ií]|aktiva[cč]n[yý])?\s*k[oó]d)/i;
          const otpInputRx = /\b(otp|one[\s_-]*time|verif(y|ication)[\s_-]*code|confirm(ation)?[\s_-]*code|activation[\s_-]*code|auth(entication)?[\s_-]*code|security[\s_-]*code|email[\s_-]*code|passcode|pin[\s_-]*code|2fa|mfa|code|token)\b/i;

          const scopeText = (scope.innerText || '').replace(/\s+/g, ' ').trim();
          const hasOtpCopy = otpTextRx.test(scopeText);

          // 1. Explicit autocomplete="one-time-code" inputs
          const acOtpInputs = visibleInputs.filter(el => (el.getAttribute('autocomplete') || '').toLowerCase() === 'one-time-code' && !isCaptchaInput(el));
          if (acOtpInputs.length) {
            const filled = acOtpInputs.every(el => String(el.value || '').trim().length > 0);
            return { detected: true, filled, inModal: Boolean(activeModal), reason: 'Website is asking for a real-time email one-time code (OTP).' };
          }

          // 2. Multi-box digit OTP inputs (e.g. OpenPass / Auth0 4..8 boxes with maxlength="1", inputmode="numeric", or compact square boxes)
          const boxOtpInputs = visibleInputs.filter(el => {
            if (isCaptchaInput(el)) return false;
            const rect = el.getBoundingClientRect();
            const im = (el.getAttribute('inputmode') || '').toLowerCase();
            return el.maxLength === 1 || (rect.width <= 96 && (im === 'numeric' || im === 'decimal' || el.type === 'tel' || el.type === 'number' || rect.width <= 72));
          });
          if (boxOtpInputs.length >= 4 && boxOtpInputs.length <= 8 && (hasOtpCopy || /\b(code|otp|pin|verif)/i.test(scopeText))) {
            const filled = boxOtpInputs.every(el => String(el.value || '').trim().length > 0);
            return { detected: true, filled, inModal: Boolean(activeModal), reason: 'Website is asking for a real-time multi-digit verification code.' };
          }

          // 3. Named OTP/verification code input accompanied by email code copy
          const namedOtpInputs = visibleInputs.filter(el => {
            if (isCaptchaInput(el)) return false;
            const sig = [el.name, el.id, el.placeholder, getLabel(el)].filter(Boolean).join(' ');
            return otpInputRx.test(sig);
          });
          if (namedOtpInputs.length && hasOtpCopy) {
            const filled = namedOtpInputs.some(el => String(el.value || '').trim().length >= 3);
            return { detected: true, filled, inModal: Boolean(activeModal), reason: 'Website is asking for a real-time email verification code (OTP).' };
          }

          // 4. Dedicated code-entry step/modal (1-2 visible text/number inputs, no password/email registration fields, explicit email OTP text)
          const hasPasswordField = Array.from(scope.querySelectorAll('input[type="password"]')).some(isVisible);
          const hasEmailField = Array.from(scope.querySelectorAll('input[type="email"]')).some(isVisible);
          const nonCaptcha = visibleInputs.filter(el => !isCaptchaInput(el));
          if (hasOtpCopy && !hasPasswordField && !hasEmailField && nonCaptcha.length >= 1 && nonCaptcha.length <= 2) {
            const filled = nonCaptcha.some(el => String(el.value || '').trim().length >= 3);
            return { detected: true, filled, inModal: Boolean(activeModal), reason: 'Website is asking for a real-time email verification code (OTP).' };
          }

          return { detected: false, filled: false, inModal: Boolean(activeModal), reason: '' };
        });
      } catch {
        continue;
      }
      if (res?.detected) return res;
    }
    return { detected: false, filled: false, inModal: false, reason: '' };
  } catch {
    return { detected: false, filled: false, inModal: false, reason: '' };
  }
}

async function clickOtpSubmitButton(page) {
  try {
    const label = await page.evaluate(() => {
      document.querySelectorAll('[data-pd-otp-submit]').forEach(el => el.removeAttribute('data-pd-otp-submit'));
      const isVisible = el => {
        if (!el) return false;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 1 && rect.height > 1;
      };
      const MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .overlay-container .overlay, .overlay.is-active, .modal.show, .modal.in, .modal.is-active, .modal.open, .modal-dialog, .xf-overlay, .ipsDialog, .d-modal, .ModalManager .Modal, .popup.open, .popup.active';
      const activeModal = Array.from(document.querySelectorAll(MODAL_SELECTOR)).find(isVisible) || null;
      const scope = activeModal || document.querySelector('main, #main_content, #content, .p-body-content, .body_wrapper') || document.body;
      if (!scope) return '';

      const buttons = Array.from(scope.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]'))
        .filter(el => !el.disabled && isVisible(el) && (!activeModal ? !el.closest('header, nav, footer') : true));

      let best = null;
      let bestScore = -Infinity;
      for (const btn of buttons) {
        const text = (btn.innerText || btn.value || btn.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (/(resend|send\s*again|new\s*code|cancel|close|back|dismiss|change\s*email|edit\s*email)/i.test(text)) continue;
        let s = 0;
        const type = (btn.getAttribute('type') || (btn.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase();
        if (type === 'submit') s += 10;
        if (/\b(verify|confirm|apply|submit|continue|next|activate|complete|validate|check|potvrdi[tť]|overi[tť]|pou[zž]i[tť])\b/i.test(text)) s += 20;
        if (s > bestScore) {
          bestScore = s;
          best = btn;
        }
      }
      if (!best || bestScore <= 0) return '';
      best.setAttribute('data-pd-otp-submit', '1');
      return (best.innerText || best.value || 'Confirm').trim().slice(0, 60);
    });

    if (!label) return { clicked: false, label: '' };

    const navWait = typeof page.waitForEvent === 'function'
      ? page.waitForEvent('load', { timeout: 12000 }).then(() => true).catch(() => false)
      : null;

    await page.locator('[data-pd-otp-submit="1"]').first().click({ timeout: 4000 });

    if (navWait) {
      await Promise.race([
        navWait,
        typeof page.waitForTimeout === 'function' ? page.waitForTimeout(3500).then(() => 'timeout') : Promise.resolve('timeout')
      ]);
    }
    if (typeof page.waitForTimeout === 'function') {
      await page.waitForTimeout(1000).catch(() => {});
    }
    return { clicked: true, label };
  } catch {
    return { clicked: false, label: '' };
  }
}

const BLOCKED_RESPONSE_PATTERN = /(registration\s*(was\s*|has\s*been\s*|is\s*)?(denied|rejected|disabled|refused|blocked|disallowed|prohibited|flagged)|flagged\s+by\s+(?:our\s+|a\s+)?(?:third-?party\s+)?(?:screening|security|spam|anti-?spam|fraud)|not\s*(permitted|allowed)\s*to\s*register|cannot\s*register|unable\s*to\s*register|denied\s*due\s*to|policy\s*against\s*spam|stopforumspam|blacklisted|blacklist|(?:rejected|flagged|detected|identified|marked|blocked)\s*(?:as|for)\s*spam|suspected\s*spam|known\s*spam|spam\s*(?:filter|protection|block|account|registration|database|bot|activity|score|check\s*failed)|\bspammer(s)?\b|ip\s*(address\s*)?(is\s*|has\s*been\s*)?(banned|blocked|blacklisted|flagged)|you\s*have\s*been\s*(banned|blocked)|access\s*(is\s*)?(denied|forbidden|blocked|restricted)|403\s*forbidden|\bforbidden\b|\bblocked\b|too\s*many\s*(attempts|requests)|(proxy|vpn)\s*(is\s*)?(not\s*allowed|detected|blocked)|suspicious\s*activity|security\s*(block|policy|violation)|bot\s*(detected|blocked)|cannot\s*register\s*from\s*this\s*ip|problem\s+loading\s+page|the\s+connection\s+has\s+timed\s+out|taking\s+too\s+long\s+to\s+respond|unable\s+to\s+connect|the\s+connection\s+was\s+reset|the\s+proxy\s+server\s+is\s+refusing\s+connections|secure\s+connection\s+failed|error\s*52[0-6]\b|502\s*bad\s*gateway|504\s*gateway\s*timeout)/i;

const STRICT_ON_FORM_BLOCKED_PATTERN = /(registration\s*(was\s*|has\s*been\s*|is\s*)?(denied|rejected|disabled|refused|blocked|disallowed|prohibited|flagged)|flagged\s+by\s+(?:our\s+|a\s+)?(?:third-?party\s+)?(?:screening|security|spam|anti-?spam|fraud)|cannot\s*register\s*from\s*this\s*ip|your\s*ip\s*(address\s*)?(is\s*|has\s*been\s*)?(banned|blocked|blacklisted)|you\s*have\s*been\s*(banned|blocked)|error\s*10(05|06|07|08|09|10|15|20)\b|problem\s+loading\s+page|the\s+connection\s+has\s+timed\s+out)/i;

const TO_BE_APPROVED_PATTERN = /(awaiting\s*(moderation|approval|administrator|admin|moderator|staff)|administrator(s)?\s*(must|will|needs?\s*to)\s*(approve|review|activate)|moderator(s)?\s*(must|will|needs?\s*to)\s*(approve|review|activate)|account\s*(is\s*|will\s*be\s*)?(currently\s*)?(being\s*)?(reviewed|moderated|approved|checked)\s*(by\s*(a\s*|our\s*)?(moderator|admin|administrator|staff))?|under\s*(manual\s*|moderator\s*|admin\s*)?review|pending\s*(admin|administrator|moderator|manual|staff)?\s*(approval|review|moderation)|manually\s*(approved|reviewed)|review\s*your\s*(account|registration|application)|moderation\s*queue)/i;

function extractMatchingSnippet(snapshot, pattern) {
  const sources = [
    ...(snapshot.dialogs ?? []),
    ...(snapshot.notices ?? []),
    snapshot.title,
    snapshot.bodyText
  ].filter(Boolean);
  for (const src of sources) {
    const text = String(src).replace(/\s+/g, ' ').trim();
    if (pattern.test(text)) {
      if (text.length <= 160) return text;
      const m = pattern.exec(text);
      if (m) {
        const start = Math.max(0, m.index - 40);
        return text.slice(start, start + 160).trim();
      }
    }
  }
  return '';
}

function classifyResponseHeuristic(snapshot) {
  const combined = [
    snapshot.title,
    ...(snapshot.dialogs ?? []),
    ...(snapshot.notices ?? []),
    snapshot.bodyText
  ].filter(Boolean).join('\n').toLowerCase();

  if (snapshot?.hasOtpPrompt) {
    return {
      status: 'awaiting_email_code',
      reason: snapshot.otpReason || 'Website is asking for a real-time one-time verification code (OTP) from email.'
    };
  }
  if (TEMPORARY_CHALLENGE_PATTERN.test(combined) && !/(error\s*10(05|06|07|08|09|10|15|20)\b|has\s+banned|403\s*forbidden|access\s+denied)/i.test(combined)) {
    return {
      status: 'challenge_pending',
      reason: 'Temporary Cloudflare / security check is still loading.'
    };
  }
  if (BLOCKED_RESPONSE_PATTERN.test(combined)) {
    // If the registration form is STILL open on the page (e.g. forum rules/disclaimer text mentioning
    // "spammers" or "proxies may be blocked"), only classify as blocked when a dialog/notice/explicit
    // rejection confirms the registration was actually denied!
    if (snapshot?.stillHasRegForm) {
      const alertText = [
        ...(snapshot.dialogs ?? []),
        ...(snapshot.notices ?? []),
        snapshot.title
      ].filter(Boolean).join('\n').toLowerCase();
      if (!STRICT_ON_FORM_BLOCKED_PATTERN.test(alertText) && !STRICT_ON_FORM_BLOCKED_PATTERN.test(combined)) {
        return { status: 'needs_attention', reason: 'Still on registration form (no rejection confirmed).' };
      }
    }
    const snippet = extractMatchingSnippet(snapshot, snapshot?.stillHasRegForm ? STRICT_ON_FORM_BLOCKED_PATTERN : BLOCKED_RESPONSE_PATTERN);
    return { status: 'blocked', reason: snippet || 'Site blocked or rejected the registration (spam/IP/connection filter).' };
  }
  if (TO_BE_APPROVED_PATTERN.test(combined)) {
    const snippet = extractMatchingSnippet(snapshot, TO_BE_APPROVED_PATTERN);
    return { status: 'to_be_approved', reason: snippet || 'Registration submitted — account is awaiting moderator/admin approval.' };
  }
  if (/(check\s*your\s*email|confirm\s*your\s*email|confirmation\s*(email|link)|activation\s*(email|link|code)|verify\s*your\s*(email|account)|awaiting\s*(email\s*)?(confirmation|activation)|thank\s*you\s*for\s*registering.*email)/i.test(combined)) {
    return { status: 'waiting_for_verification', reason: 'Registration submitted — waiting for email verification.' };
  }
  if (/(thank\s*you\s*for\s*registering|registration\s*(is\s*|has\s*been\s*)?complete(d)?|account\s*(has\s*been\s*)?created|your\s*account\s*is\s*(now\s*)?active|successfully\s*registered|you\s*are\s*now\s*logged\s*in)/i.test(combined)) {
    return { status: 'finished', reason: 'Registration completed successfully.' };
  }
  if (/(already\s*(in\s*use|taken|registered)|do\s*not\s*match|invalid\s*(email|password|captcha|answer)|required\s*field|please\s*(fill|enter|correct|complete)|error\s*occurred|following\s*errors\s*occurred)/i.test(combined)) {
    return { status: 'needs_attention', reason: 'Form returned a validation or verification error.' };
  }
  return { status: 'needs_attention', reason: 'Could not confirm registration outcome from page response.' };
}

async function classifyRegistrationResponse(snapshot, aiSettings = null, { fetchFn, signal = null } = {}) {
  const safeSnapshot = {
    initialUrl: String(snapshot?.initialUrl || ''),
    currentUrl: String(snapshot?.url || ''),
    redirected: Boolean(snapshot?.redirected),
    pageTitle: String(snapshot?.title || '').slice(0, 200),
    popupDialogs: (snapshot?.dialogs ?? []).slice(0, 5).map(d => String(d).slice(0, 300)),
    activePopupModals: (snapshot?.popupModals ?? []).slice(0, 4).map(m => String(m).slice(0, 1200)),
    highlightedNotices: (snapshot?.notices ?? []).slice(0, 15).map(n => String(n).slice(0, 600)),
    stillHasRegistrationForm: Boolean(snapshot?.stillHasRegForm),
    hasRealTimeEmailCodeInput: Boolean(snapshot?.hasOtpPrompt),
    visiblePageText: String(snapshot?.bodyText || '').slice(0, 6000)
  };
  const heuristic = classifyResponseHeuristic({
    title: safeSnapshot.pageTitle,
    dialogs: [...safeSnapshot.popupDialogs, ...safeSnapshot.activePopupModals],
    notices: safeSnapshot.highlightedNotices,
    bodyText: safeSnapshot.visiblePageText,
    redirected: safeSnapshot.redirected,
    stillHasRegForm: safeSnapshot.stillHasRegistrationForm,
    hasOtpPrompt: safeSnapshot.hasRealTimeEmailCodeInput,
    otpReason: snapshot?.otpReason || ''
  });

  if (aiSettings && aiSettings.enabled !== false && aiSettings.provider && aiSettings.provider !== 'builtin') {
    const prompt = [
      'You are analyzing the web page response immediately after submitting a website registration form.',
      'Classify the outcome into EXACTLY ONE of these 7 statuses:',
      '- "finished": ONLY when the page explicitly confirms registration succeeded and the account is active / logged in without needing email verification or moderator/admin approval.',
      '- "awaiting_email_code": the page or modal is actively asking the user to type/paste a real-time one-time verification/confirmation code (OTP) sent to their email RIGHT NOW into a visible code input box on the page (so the browser must stay open and wait for the user).',
      '- "challenge_pending": the page is currently on a TEMPORARY loading / Cloudflare / DDoS-Guard / browser security check ("Just a moment...", "Checking your browser", "Performing security verification", "Verifying you are human", "One moment, please", spinning check) that has NOT finished redirecting to the real registration response yet! NEVER classify a temporary loading/verification screen as "blocked"!',
      '- "waiting_for_verification": registration was accepted, and the user only needs to click an email activation/confirmation link in their inbox later (NO visible OTP code input box waiting right now).',
      '- "to_be_approved": registration was accepted, and the account is waiting to be reviewed or manually approved by moderators, administrators, or staff (e.g. "reviewed by moderators or administrators", "awaiting moderation", "pending admin approval").',
      '- "blocked": registration was PERMANENTLY denied, rejected, flagged, or banned, OR the browser failed to connect/load the site on this route (e.g. Cloudflare Error 1005/1006/1009/1020/520-526 Access denied, ASN banned, "Your registration has been flagged by our third-party screening partner", spam/spammers policy denial, IP/proxy/VPN blacklist, ban, disabled registration, OR browser network errors like "Problem loading page", "The connection has timed out", "Unable to connect", "The connection was reset", "The proxy server is refusing connections").',
      '- "needs_attention": form stayed on registration with a fixable validation error (username taken, password mismatch, missing field, wrong CAPTCHA/question) or the response is ambiguous/incomplete.',
      '',
      'CRITICAL RULES:',
      '1. Judge strictly from the ACTUAL meaning and context of the page — NEVER rely on isolated words out of context.',
      '2. If `activePopupModals` contains a visible popup/dialog message overlaid on top of the page (e.g. a jQuery UI / vBulletin / modal popup saying "Thank you for registering... An email has been dispatched..." or an error/block popup), treat THAT popup message as the PRIMARY registration result — even if the old registration form is still visible behind the popup!',
      '3. NEVER classify a temporary Cloudflare / security loading check ("Just a moment...", "Checking your browser", "Verifying you are human", "Performing security verification") as "blocked"! ALWAYS return "challenge_pending" so the browser stays open and waits for it to finish!',
      '4. NEVER classify as "blocked" for harmless hints like "be sure to check your spam folder" or general forum rules/disclaimers on an open registration form (e.g. "spammers will be banned" or "VPNs are discouraged") when no actual rejection/error occurred!',
      '5. NEVER classify an open or unfilled Sign Up / Create an account / Registration form (with NO confirmation popup on top) as "finished"! That MUST be "needs_attention".',
      '6. NEVER classify as "finished" just because redirected=true or stillHasRegistrationForm=false. Forum block/rejection pages ALSO redirect and hide the form; generic header text like "Welcome to <SiteName>" is NOT registration success.',
      '7. Use "blocked" ONLY when the website is actually denying, rejecting, flagging, or banning the registration/IP permanently, OR when the browser shows a connection timeout / network failure page ("Problem loading page", "The connection has timed out", "Unable to connect").',
      '8. Use "awaiting_email_code" whenever the page/modal is asking the user to enter a one-time code / verification code from their email right now into visible input boxes (e.g. "Verify Your Email Address", "We sent a code to ...", "Enter code", or hasRealTimeEmailCodeInput=true).',
      '9. Use "to_be_approved" (NOT "waiting_for_verification") whenever moderators or administrators must review/approve the account.',
      '',
      'Respond ONLY with a valid JSON object: {"status": "<one of the 7 values>", "reason": "<short clear explanation max 140 chars>"}',
      '',
      'Captured page response:',
      JSON.stringify(safeSnapshot)
    ].join('\n');

    try {
      const parsed = await callLlmProvider(aiSettings, prompt, fetchFn, signal);
      const rawStatus = String(parsed?.status || '').trim().toLowerCase();
      if (OUTCOME_STATUSES.includes(rawStatus)) {
        return {
          status: rawStatus,
          reason: String(parsed?.reason || '').trim().slice(0, 180) || heuristic.reason,
          source: `${aiSettings.provider}:${aiSettings.model}`
        };
      }
    } catch (error) {
      if (signal?.aborted) return null;
      return {
        ...heuristic,
        source: 'heuristic-fallback',
        warning: `AI classification fallback: ${error.message}`
      };
    }
  }

  return {
    ...heuristic,
    source: 'heuristic'
  };
}

async function detectPageAntiBotGate(page) {
  try {
    const frames = typeof page.frames === 'function' ? page.frames() : [page];
    for (const frame of frames) {
      const url = typeof frame.url === 'function' ? String(frame.url() || '') : '';
      if (/(recaptcha|hcaptcha|challenges\.cloudflare\.com\/turnstile|arkoselabs|funcaptcha)/i.test(url)) {
        return { detected: true, reason: 'CAPTCHA widget detected' };
      }
    }
    const check = await page.evaluate(() => {
      const widget = document.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"]');
      if (widget) {
        const rect = widget.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) return { detected: true, reason: 'CAPTCHA widget detected' };
      }
      const inputs = Array.from(document.querySelectorAll('input[type="text"], input[type="number"], input:not([type]), textarea'));
      for (const el of inputs) {
        if (el.disabled || el.readOnly || String(el.value || '').trim()) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const rowText = (el.closest('.blockrow, tr, .form-group, .field, dd, div')?.innerText || '').toLowerCase();
        const sig = [el.name, el.id, el.placeholder, rowText].join(' ').toLowerCase();
        if (/(humanverify|human\s*verif|random\s*question|captcha|anti-?spam|bot\s*check|verification\s*question|spell.*reverse|security\s*code|not\s*a\s*robot)/i.test(sig)) {
          return { detected: true, reason: 'Human verification field requires manual input' };
        }
      }
      return { detected: false, reason: '' };
    });
    return check;
  } catch {
    return { detected: false, reason: '' };
  }
}

async function findUnfilledFormFields(page) {
  try {
    const frames = typeof page.frames === 'function' ? page.frames() : [page];
    const missing = [];
    for (const frame of frames) {
      const frameUrl = typeof frame.url === 'function' ? String(frame.url() || '') : '';
      if (/(recaptcha|hcaptcha|turnstile|arkoselabs|funcaptcha)/i.test(frameUrl)) continue;
      let frameMissing = [];
      try {
        frameMissing = await frame.evaluate(() => {
          const isVisible = el => {
            const style = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && (rect.width > 0 || rect.height > 0);
          };
          const isFillable = el => {
            const tag = el.tagName.toLowerCase();
            const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;
            if (['hidden', 'submit', 'button', 'reset', 'image', 'file', 'search'].includes(type)) return false;
            if (el.disabled || el.readOnly) return false;
            return isVisible(el);
          };

          const MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .overlay-container .overlay, .overlay.is-active, .modal.show, .modal.in, .modal.is-active, .modal.open, .modal-dialog, .xf-overlay, .ipsDialog, .d-modal, .ModalManager .Modal, .popup.open, .popup.active';
          const candidateContainers = Array.from(document.querySelectorAll('form'));
          for (const modal of document.querySelectorAll(MODAL_SELECTOR)) {
            if (!isVisible(modal)) continue;
            if (!modal.querySelector('form') && modal.querySelector('input, select, textarea')) {
              candidateContainers.push(modal);
            }
          }

          const aiMarkedForm = document.querySelector('[data-pd-ai-reg-form="1"]');
          let bestForm = (aiMarkedForm && isVisible(aiMarkedForm)) ? aiMarkedForm : null;
          let bestScore = bestForm ? 1000 : -Infinity;
          if (!bestForm) {
            for (const form of candidateContainers) {
              const controls = Array.from(form.querySelectorAll('input, select, textarea')).filter(isFillable);
              if (!controls.length) continue;
              const modalRoot = form.closest?.(MODAL_SELECTOR) || (form.matches?.(MODAL_SELECTOR) ? form : null);
              const inModal = Boolean(modalRoot && isVisible(modalRoot));
              const meta = [form.getAttribute?.('action'), form.id, form.getAttribute?.('name'), typeof form.className === 'string' ? form.className : ''].filter(Boolean).join(' ').toLowerCase();
              const formText = (form.innerText || '').slice(0, 260).toLowerCase();
              const hasPwOrUser = controls.some(c => (c.type || '').toLowerCase() === 'password' || /\b(username|user_?name|display_?name)\b/i.test([c.name, c.id, c.placeholder].join(' ')));
              if (!hasPwOrUser && /(newsletter|mailing\s*list|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?|updates)|unsubscribe\s+anytime|\bsubscribe\b)/i.test(`${meta} ${formText}`)) continue;
              if (/(forumjump|forum\s*jump|forumdisplay|quick\s*nav|jump\s*to|newsletter|subscribe)/i.test(`${meta} ${formText}`) && !/register|signup/i.test(meta)) continue;
              if (controls.every(c => c.tagName === 'SELECT') && controls.length <= 2 && !/register|signup|birth|dob/i.test(`${meta} ${formText}`)) continue;
              let score = controls.length;
              if (inModal) score += 35;
              if (/(register|signup|sign-up|join|create.?account|newuser|regform)/i.test(meta)) score += 20;
              if (controls.some(c => /(email|confirm|bday|birth|month|year)/i.test([c.name, c.id, c.type].join(' ')))) score += 10;
              if (controls.length >= 4) score += 6;
              if (/(login|signin|sign-in|search|newsletter)/i.test(meta) && !/register|signup/i.test(meta)) score -= 25;
              if (!inModal && form.closest('header, nav, footer, [role="search"], #navbar, .navbar')) score -= 18;
              if (score > bestScore) {
                bestScore = score;
                bestForm = form;
              }
            }
          }

          const useRegForm = Boolean(bestForm && bestScore > 0);
          const root = useRegForm ? bestForm : document;
          const elements = Array.from(root.querySelectorAll('input, select, textarea')).filter(el => {
            if (!isFillable(el)) return false;
            if (!useRegForm && !el.closest(MODAL_SELECTOR) && el.closest('header, nav, footer, [role="search"], #navbar, .navbar')) return false;
            return true;
          });

          const describeEl = el => {
            if (el.id) {
              const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
              const txt = (lbl?.textContent || '').replace(/\s+/g, ' ').trim();
              if (txt) return txt.slice(0, 60);
            }
            const wrap = el.closest('label');
            if (wrap) {
              const txt = (wrap.textContent || '').replace(/\s+/g, ' ').trim();
              if (txt) return txt.slice(0, 60);
            }
            return (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || el.tagName.toLowerCase()).trim().slice(0, 60);
          };

          const checkedRadios = new Set(
            elements.filter(el => el.tagName === 'INPUT' && el.type === 'radio' && el.checked && el.name).map(el => el.name)
          );
          const seenUncheckedRadios = new Set();
          const unfilled = [];

          for (const el of elements) {
            const tag = el.tagName.toLowerCase();
            const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;

            if (tag === 'select') {
              const val = String(el.value || '').trim();
              const selText = String(el.selectedOptions?.[0]?.textContent || '').trim();
              const placeholderSel = !val || /^(-+\s*|select\b|choose\b|please\b|vyber|\(select|\(none\))/i.test(selText);
              const hasRealOption = Array.from(el.options).some(opt =>
                !opt.disabled &&
                String(opt.value ?? '').trim() !== '' &&
                !/^(-+\s*|select\b|choose\b|please\b|vyber|\(select|\(none\))/i.test(String(opt.textContent ?? '').trim())
              );
              if (placeholderSel && hasRealOption) {
                unfilled.push({ tag, type, name: el.name || '', label: describeEl(el) });
              }
              continue;
            }

            if (type === 'checkbox') {
              if (el.checked) continue;
              const sig = [el.name, el.id, describeEl(el)].join(' ').toLowerCase();
              if (/(newsletter|marketing|promo|offers|unsubscribe|mailing\s*list|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?|updates)|withdraw\s+(?:my|your)\s+consent)/i.test(sig)) {
                continue;
              }
              const isRequiredConsent = el.required || el.getAttribute('aria-required') === 'true' ||
                /(terms|tos|privacy|policy|agree|consent|rules|accept|podmienk|s[uú]hlas|18\+)/i.test(sig);
              if (isRequiredConsent) {
                unfilled.push({ tag, type, name: el.name || '', label: describeEl(el) });
              }
              continue;
            }

            if (type === 'radio') {
              const group = el.name || el.id || describeEl(el);
              if (el.checked || (el.name && checkedRadios.has(el.name)) || seenUncheckedRadios.has(group)) continue;
              seenUncheckedRadios.add(group);
              unfilled.push({ tag, type, name: el.name || '', label: describeEl(el) });
              continue;
            }

            // Text, email, password, number, tel, url, date, textarea: NEVER allow empty!
            if (!String(el.value || '').trim()) {
              unfilled.push({ tag, type, name: el.name || '', label: describeEl(el) });
            }
          }
          return unfilled;
        });
      } catch {
        continue;
      }
      if (Array.isArray(frameMissing) && frameMissing.length) {
        missing.push(...frameMissing);
      }
    }
    return missing;
  } catch {
    return [];
  }
}

async function waitWhileTemporaryChallengeLoading(page, signal = null, maxSeconds = 20) {
  if (!page || typeof page.evaluate !== 'function' || typeof page.waitForTimeout !== 'function') return false;
  let waited = false;
  for (let waitIdx = 0; waitIdx < maxSeconds; waitIdx++) {
    if (signal?.aborted) break;
    const isLoadingCheck = await page.evaluate(() => {
      const text = `${document.title || ''} ${(document.body?.innerText || '').slice(0, 600)}`.toLowerCase();
      const looksTemp = /(just a moment|checking your browser|performing security verification|verifying you are human|verify you are human|one moment,?\s*please|please wait while|ddos-guard|enable javascript and cookies to continue|checking if the site connection is secure|browser verification)/i.test(text);
      const looksHardBan = /(error\s*10(05|06|07|08|09|10|15|20)\b|has\s+banned|403\s*forbidden|access\s+denied|problem\s+loading\s+page|the\s+connection\s+has\s+timed\s+out)/i.test(text);
      return looksTemp && !looksHardBan;
    }).catch(() => false);
    if (!isLoadingCheck) break;
    waited = true;
    await page.waitForTimeout(1000).catch(() => {});
  }
  return waited;
}

async function clickRegistrationSubmit(page, { signal = null } = {}) {
  const locateSubmitButton = () => page.evaluate(() => {
    const isVisible = el => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && (rect.width > 0 || rect.height > 0);
    };

    const MODAL_SELECTOR = '[role="dialog"], [aria-modal="true"], dialog[open], .overlay-container .overlay, .overlay.is-active, .modal.show, .modal.in, .modal.is-active, .modal.open, .modal-dialog, .xf-overlay, .ipsDialog, .d-modal, .ModalManager .Modal, .popup.open, .popup.active';
    const candidateContainers = Array.from(document.querySelectorAll('form'));
    for (const modal of document.querySelectorAll(MODAL_SELECTOR)) {
      if (!isVisible(modal)) continue;
      if (!modal.querySelector('form') && modal.querySelector('input, select, textarea')) {
        candidateContainers.push(modal);
      }
    }

    const aiMarkedForm = document.querySelector('[data-pd-ai-reg-form="1"]');
    let bestForm = (aiMarkedForm && isVisible(aiMarkedForm)) ? aiMarkedForm : null;
    let bestScore = bestForm ? 1000 : -Infinity;
    if (!bestForm) {
      for (const form of candidateContainers) {
        const modalRoot = form.closest?.(MODAL_SELECTOR) || (form.matches?.(MODAL_SELECTOR) ? form : null);
        const inModal = Boolean(modalRoot && isVisible(modalRoot));
        const meta = [form.getAttribute?.('action'), form.id, form.getAttribute?.('name'), typeof form.className === 'string' ? form.className : ''].filter(Boolean).join(' ').toLowerCase();
        const formText = (form.innerText || '').slice(0, 260).toLowerCase();
        const inputs = Array.from(form.querySelectorAll('input, select, textarea')).filter(el => isVisible(el) && !['hidden', 'submit', 'button'].includes((el.type || '').toLowerCase()));
        if (!inputs.length) continue;
        // Never pick Forum Jump / Quick Navigation / Search / Newsletter forms as a registration submit target!
        const hasPwOrUser = inputs.some(c => (c.type || '').toLowerCase() === 'password' || /\b(username|user_?name|display_?name)\b/i.test([c.name, c.id, c.placeholder].join(' ')));
        if (!hasPwOrUser && /(newsletter|mailing\s*list|receive\s+(?:the\s+)?(?:latest\s+)?(?:news|emails?|updates)|unsubscribe\s+anytime|\bsubscribe\b)/i.test(`${meta} ${formText}`)) continue;
        if (/(forumjump|forum\s*jump|forumdisplay|quick\s*nav|jump\s*to|newsletter|subscribe)/i.test(`${meta} ${formText}`) && !/register|signup/i.test(meta)) continue;
        const hasAuthInput = inputs.some(c => /(email|confirm|password|user|birth|dob|agree|terms)/i.test([c.name, c.id, c.type, c.placeholder].join(' ')));
        if (!hasAuthInput && !/(register|signup|sign-up|create.?account|newuser|regform)/i.test(meta)) continue;
        let score = inputs.length;
        if (inModal) score += 35;
        if (/(register|signup|sign-up|join|create.?account|newuser|regform)/i.test(meta)) score += 20;
        if (hasAuthInput) score += 12;
        if (/(login|signin|search)/i.test(meta) && !/register|signup/i.test(meta)) score -= 25;
        if (!inModal && form.closest('header, nav, footer')) score -= 18;
        if (score > bestScore) {
          bestScore = score;
          bestForm = form;
        }
      }
    }

    document.querySelectorAll('[data-pd-submit]').forEach(el => el.removeAttribute('data-pd-submit'));

    const BTN_SELECTOR = 'button, input[type="submit"], input[type="button"], input[type="image"], [role="button"], a[class*="btn"], a[class*="button"], a[class*="submit"], div[class*="submit"], span[class*="submit"]';
    const pickBestInScope = (scope, requireExplicitText) => {
      const candidates = Array.from(scope.querySelectorAll(BTN_SELECTOR)).filter(isVisible);
      let bestBtn = null;
      let bestBtnScore = -Infinity;
      for (const btn of candidates) {
        if (scope === document && btn.closest('header, nav, footer, #navbar, .navbar')) continue;
        const tag = btn.tagName.toLowerCase();
        const type = (btn.getAttribute('type') || (tag === 'button' ? 'submit' : '')).toLowerCase();
        const text = (btn.innerText || btn.value || btn.getAttribute('aria-label') || btn.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (/^(go|jump|search|find|filter|sort|subscribe)$/.test(text)) continue;
        if (/(reset|cancel|clear|back|close|dismiss|login|log in|sign in|search|forum\s*jump)/i.test(text) && !/register|sign[\s-]*up|create/i.test(text)) continue;
        const explicitRegText = /(complete\s*(registration|sign[\s-]*up)|finish\s*(registration|sign[\s-]*up)|submit\s*registration|register(\s+now|\s+account)?|sign[\s-]*up|create\s*(an?\s*|my\s*|your\s*)?account|join(\s+now)?|finish|submit|continue)/i.test(text);
        const isNativeBtn = tag === 'button' || (tag === 'input' && ['submit', 'button', 'image'].includes(type));
        // For non-native elements (<a>, <div>, <span>, [role="button"]) or document-wide fallback, require explicit registration text
        if ((!isNativeBtn || requireExplicitText) && !explicitRegText) continue;
        // Never pick a header/nav <a> link that simply navigates to /register when we're already on /register
        if (tag === 'a') {
          const href = (btn.getAttribute('href') || '').trim().toLowerCase();
          if (href && !href.startsWith('#') && !href.startsWith('javascript:') && !/complete\s*(registration|sign[\s-]*up)|submit/i.test(text)) {
            continue;
          }
        }
        let s = 0;
        if (type === 'submit' || type === 'image') s += 12;
        else if (isNativeBtn) s += 6;
        if (/(complete\s*(registration|sign[\s-]*up)|submit\s*registration|create\s*(an?\s*)?account)/i.test(text)) s += 25;
        else if (explicitRegText) s += 15;
        const isDisabled = Boolean(btn.disabled || btn.getAttribute('aria-disabled') === 'true' || /\bdisabled\b/i.test(typeof btn.className === 'string' ? btn.className : ''));
        if (isDisabled) s -= 4; // Prefer enabled button when both exist, but still detect temporarily disabled submit buttons!
        if (s > bestBtnScore) {
          bestBtnScore = s;
          bestBtn = { btn, isDisabled, label: (btn.innerText || btn.value || btn.getAttribute('aria-label') || 'Submit').replace(/\s+/g, ' ').trim().slice(0, 80) };
        }
      }
      return bestBtn && bestBtnScore > 0 ? bestBtn : null;
    };

    let picked = (bestForm && bestScore > 0) ? pickBestInScope(bestForm, false) : null;
    // Fallback: if bestForm didn't contain the submit button (e.g. button uses form="..." or sits in a sibling wrapper), search main document for an explicit registration button!
    if (!picked) {
      picked = pickBestInScope(document, true);
    }
    if (!picked) return null;
    picked.btn.setAttribute('data-pd-submit', '1');
    return { label: picked.label, disabled: picked.isDisabled };
  });

  // Poll briefly (up to ~3s) if the registration submit button is temporarily disabled while async
  // username / email / password validation finishes running!
  let found = null;
  for (let waitTry = 0; waitTry < 10; waitTry++) {
    if (signal?.aborted) return { clicked: false, label: '' };
    found = await locateSubmitButton();
    if (!found || !found.disabled) break;
    if (typeof page.waitForTimeout !== 'function') break;
    await page.waitForTimeout(300).catch(() => {});
  }

  if (!found || found.disabled) return { clicked: false, label: found?.label || '' };

  // Blur any open <select> / input so a native dropdown never intercepts the submit click
  if (typeof page.evaluate === 'function') {
    await page.evaluate(() => {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
    }).catch(() => {});
  }

  const navWait = typeof page.waitForEvent === 'function'
    ? page.waitForEvent('load', { timeout: 15000 }).then(() => true).catch(() => false)
    : null;

  try {
    await page.locator('[data-pd-submit="1"]').first().click({ timeout: 5000 });
  } catch {
    try {
      await page.locator('[data-pd-submit="1"]').first().click({ force: true, timeout: 3000 });
    } catch {
      const jsClicked = await page.evaluate(() => {
        const el = document.querySelector('[data-pd-submit="1"]');
        if (!el) return false;
        el.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        el.click?.();
        return true;
      }).catch(() => false);
      if (!jsClicked) return { clicked: false, label: found.label };
    }
  }

  if (navWait) {
    // Wait for full POST navigation (up to 8s even over slow proxies/servers), or settle once an AJAX popup/dialog appears
    const raced = await Promise.race([
      navWait,
      typeof page.waitForTimeout === 'function' ? page.waitForTimeout(8000).then(() => 'timeout') : Promise.resolve('timeout')
    ]);
    if (raced === 'timeout' && typeof page.waitForLoadState === 'function') {
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    }
  } else if (typeof page.waitForLoadState === 'function') {
    await page.waitForLoadState('domcontentloaded', { timeout: 12000 }).catch(() => {});
  }
  if (typeof page.waitForTimeout === 'function') {
    await page.waitForTimeout(1500).catch(() => {});
  }
  // If submitting triggered a temporary Cloudflare / DDoS-Guard loading check ("Just a moment..."),
  // wait for it to finish redirecting instead of evaluating the loading screen as blocked!
  await waitWhileTemporaryChallengeLoading(page, signal, 20);
  return { clicked: true, label: found.label };
}

async function capturePageResponse(page, dialogs = [], initialUrl = '') {
  const url = typeof page.url === 'function' ? String(page.url() || '') : '';
  const data = await page.evaluate(() => {
    const isVisible = el => {
      if (!el) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    };

    // Universal visible popup / modal / dialog collector (covers jQuery UI .ui-dialog / vBulletin 5-6,
    // XenForo .overlay, SweetAlert .swal2-popup, Bootstrap .modal, Invision .ipsDialog, Discourse .d-modal,
    // native <dialog>, [role="dialog"/"alertdialog"], React portals, AND floating fixed/absolute boxes with z-index)
    const popupSelectors = [
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[aria-modal="true"]',
      'dialog[open]',
      '.ui-dialog',
      '.ui-dialog-content',
      '.swal2-popup',
      '.sweet-alert',
      '.bootbox',
      '.vex-content',
      '.fancybox-content',
      '.mfp-content',
      '.overlay-container .overlay',
      '.overlay.is-active',
      '.xf-overlay',
      '.ipsDialog',
      '.d-modal',
      '.ModalManager .Modal',
      '.modal.show',
      '.modal.in',
      '.modal.open',
      '.modal.is-active',
      '.modal-dialog',
      '.popup.open',
      '.popup.active',
      '.vb-dialog',
      '.dialog-container'
    ].join(', ');

    const popupCandidates = [];
    const seenPopupEl = new Set();
    const pushPopup = el => {
      if (!el || seenPopupEl.has(el) || !isVisible(el)) return;
      if (el.closest('header, nav, footer, #navbar, .navbar')) return;
      // Skip giant full-viewport backdrop wrappers if a specific dialog child is inside
      const rect = el.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 40) return;
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (text.length < 8 || text.length > 2500) return;
      // Ignore pure cookie consent banners (OneTrust "Your Choice On Cookies", Quantcast, Cookiebot, etc.)
      const elSig = [el.id, typeof el.className === 'string' ? el.className : '', el.getAttribute?.('aria-label')].filter(Boolean).join(' ').toLowerCase();
      if (/(onetrust|ot-sdk|cookie-?banner|cookie-?consent|cookie-?notice|qc-cmp|fc-consent|didomi|cookiebot|your choice on cookies)/i.test(elSig)) return;
      if (/^(your choice on cookies|we use cookies|this website uses cookies|cookie (settings|preferences|consent)|we and our \d+ partners)/i.test(text)) return;
      seenPopupEl.add(el);
      const st = getComputedStyle(el);
      const z = Number.parseInt(st.zIndex, 10);
      popupCandidates.push({ el, text, z: Number.isFinite(z) ? z : 0 });
    };

    for (const el of document.querySelectorAll(popupSelectors)) {
      pushPopup(el);
    }

    // Fallback structural detector: catch any custom floating fixed/absolute popup box near viewport center
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    for (const el of document.querySelectorAll('body > div, body > section, body > aside, [style*="z-index"]')) {
      if (seenPopupEl.has(el) || !isVisible(el)) continue;
      if (el.matches('header, nav, footer, #navbar, .navbar')) continue;
      const st = getComputedStyle(el);
      if (st.position !== 'fixed' && st.position !== 'absolute') continue;
      const z = Number.parseInt(st.zIndex, 10);
      if (!Number.isFinite(z) || z < 20) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 180 || rect.height < 60) continue;
      if (rect.width > vw * 0.96 && rect.height > vh * 0.96) continue; // skip full-screen backdrop
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const nearCenter = cx > vw * 0.15 && cx < vw * 0.85 && cy > vh * 0.1 && cy < vh * 0.9;
      if (!nearCenter) continue;
      pushPopup(el);
    }

    // Highest z-index popups first; deduplicate nested/subset texts
    popupCandidates.sort((a, b) => b.z - a.z);
    const popupModals = [];
    for (const item of popupCandidates) {
      if (popupModals.some(existing => existing === item.text || existing.includes(item.text))) continue;
      popupModals.push(item.text.slice(0, 1500));
      if (popupModals.length >= 4) break;
    }

    const noticeSelectors = [
      '[role="alert"]',
      '[role="alertdialog"]',
      '.alert',
      '.error',
      '.errors',
      '.standard_error',
      '.blockMessage',
      '.blockrow.restore',
      '.blockbody .blockrow',
      '.blockbody .restore',
      '.notice',
      '.flashMessage',
      '.message',
      '.success',
      '.ui-dialog',
      '.ui-dialog-content',
      '.swal2-popup',
      '.overlay',
      '.overlay-container .overlay',
      '.modal',
      '[role="dialog"]',
      '[aria-modal="true"]',
      '.blockhead',
      'h1',
      'h2'
    ].join(', ');
    const notices = [];
    const seen = new Set();
    for (const modalText of popupModals) {
      const clipped = modalText.slice(0, 600);
      if (!seen.has(clipped)) {
        seen.add(clipped);
        notices.push(clipped);
      }
    }
    for (const el of document.querySelectorAll(noticeSelectors)) {
      if (!isVisible(el)) continue;
      if (el.closest('header, nav, footer, #navbar, .navbar')) continue;
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (text && text.length >= 4 && text.length <= 600 && !seen.has(text)) {
        seen.add(text);
        notices.push(text);
        if (notices.length >= 15) break;
      }
    }
    const visiblePw = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisible);
    const visibleEmail = Array.from(document.querySelectorAll('input[type="email"], input[name*="email" i], input[placeholder*="email" i], input[autocomplete="email"]')).some(isVisible);
    const visibleUsername = Array.from(document.querySelectorAll('input[name*="user" i], input[id*="user" i], input[placeholder*="user" i], input[autocomplete="username"]')).some(isVisible);
    const visibleRegBtn = Array.from(document.querySelectorAll('button, input[type="submit"]')).some(btn => {
      if (!isVisible(btn)) return false;
      const txt = (btn.innerText || btn.value || '').trim().toLowerCase();
      return /\b(register|sign[\s-]*up|create\s+(?:an?\s+)?account)\b/i.test(txt);
    });
    const stillHasRegForm = Boolean(
      (visiblePw && visibleEmail) ||
      (visibleEmail && visibleUsername) ||
      (visibleEmail && visibleRegBtn) ||
      (visiblePw && visibleUsername && visibleRegBtn)
    );
    // Put open popup/modal text FIRST so AI always sees overlay dialogs appended to <body> outside #content!
    let bodyText = popupModals.length ? `[POPUP DIALOG]\n${popupModals.join('\n---\n')}` : '';
    const mainRoot = document.querySelector('main, #main_content, #content, .p-body-content, .body_wrapper');
    if (mainRoot) {
      const mainText = (mainRoot.innerText || '').replace(/\s+/g, ' ').trim();
      bodyText = bodyText ? `${bodyText}\n\n${mainText}`.slice(0, 6000) : mainText.slice(0, 6000);
    }
    if (bodyText.length < 40 && document.body) {
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll('header, nav, footer, #navbar, .navbar, script, style, noscript').forEach(n => n.remove());
      bodyText = (clone.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
    }
    if (!bodyText) {
      bodyText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 6000);
    }
    return {
      title: document.title || '',
      popupModals,
      notices,
      stillHasRegForm,
      bodyText
    };
  });

  const otp = await detectEmailOtpPrompt(page).catch(() => ({ detected: false, filled: false, reason: '' }));
  return {
    initialUrl,
    url,
    redirected: Boolean(initialUrl && url && url !== initialUrl),
    dialogs: [...dialogs],
    hasOtpPrompt: Boolean(otp.detected),
    otpFilled: Boolean(otp.filled),
    otpReason: otp.reason || '',
    ...data
  };
}

const US_IANA_TIMEZONES = [
  'America/New_York',
  'America/Detroit',
  'America/Indiana/Indianapolis',
  'America/Kentucky/Louisville',
  'America/Chicago',
  'America/Denver',
  'America/Boise',
  'America/Phoenix',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu'
];

const US_BIO_FALLBACKS = [
  { location: 'Austin, Texas', timezone: 'America/Chicago' },
  { location: 'Seattle, Washington', timezone: 'America/Los_Angeles' },
  { location: 'Denver, Colorado', timezone: 'America/Denver' },
  { location: 'Raleigh, North Carolina', timezone: 'America/New_York' },
  { location: 'Phoenix, Arizona', timezone: 'America/Phoenix' },
  { location: 'Nashville, Tennessee', timezone: 'America/Chicago' },
  { location: 'Portland, Oregon', timezone: 'America/Los_Angeles' },
  { location: 'Columbus, Ohio', timezone: 'America/New_York' },
  { location: 'San Diego, California', timezone: 'America/Los_Angeles' },
  { location: 'Minneapolis, Minnesota', timezone: 'America/Chicago' },
  { location: 'Charlotte, North Carolina', timezone: 'America/New_York' },
  { location: 'Salt Lake City, Utah', timezone: 'America/Denver' },
  { location: 'Tampa, Florida', timezone: 'America/New_York' },
  { location: 'Kansas City, Missouri', timezone: 'America/Chicago' },
  { location: 'Pittsburgh, Pennsylvania', timezone: 'America/New_York' },
  { location: 'Sacramento, California', timezone: 'America/Los_Angeles' },
  { location: 'Indianapolis, Indiana', timezone: 'America/Indiana/Indianapolis' },
  { location: 'Boise, Idaho', timezone: 'America/Boise' },
  { location: 'Louisville, Kentucky', timezone: 'America/Kentucky/Louisville' },
  { location: 'Detroit, Michigan', timezone: 'America/Detroit' },
  { location: 'Boston, Massachusetts', timezone: 'America/New_York' },
  { location: 'Dallas, Texas', timezone: 'America/Chicago' },
  { location: 'Anchorage, Alaska', timezone: 'America/Anchorage' },
  { location: 'Honolulu, Hawaii', timezone: 'Pacific/Honolulu' }
];

function isValidDobInAgeRange(dob, minAge = 30, maxAgeExclusive = 60, now = new Date()) {
  if (!dob || typeof dob !== 'object') return false;
  const day = Number(dob.day);
  const month = Number(dob.month);
  const year = Number(dob.year);
  if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return false;
  }
  let age = now.getFullYear() - year;
  const curMonth = now.getMonth() + 1;
  const curDay = now.getDate();
  if (curMonth < month || (curMonth === month && curDay < day)) age--;
  return age >= minAge && age < maxAgeExclusive;
}

function generateRandomDobAge30To59(now = new Date()) {
  const targetAge = randomInt(30, 60); // 30..59 inclusive
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  const curDay = now.getDate();

  for (let tries = 0; tries < 20; tries++) {
    const month = randomInt(1, 13);
    const year = (month < curMonth || (month === curMonth && curDay > 1))
      ? curYear - targetAge
      : curYear - targetAge - 1;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    let maxDay = daysInMonth;
    if (year === curYear - targetAge && month === curMonth) {
      maxDay = Math.min(daysInMonth, curDay);
    }
    const day = randomInt(1, Math.max(2, maxDay + 1));
    const candidate = { day, month, year };
    if (isValidDobInAgeRange(candidate, 30, 60, now)) {
      return candidate;
    }
  }
  return { day: 15, month: 6, year: curYear - 42 };
}

async function generateUsBioWithAi(aiSettings = null, { fetchFn = globalThis.fetch, now = new Date(), signal = null } = {}) {
  const fallbackPlace = US_BIO_FALLBACKS[randomInt(0, US_BIO_FALLBACKS.length)];
  const fallbackDob = generateRandomDobAge30To59(now);

  if (aiSettings && aiSettings.enabled !== false && aiSettings.provider && aiSettings.provider !== 'builtin') {
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const seed = randomInt(100000, 999999);
    const prompt = [
      'Generate ONE realistic random United States (USA ONLY) profile bio containing ONLY these 3 fields: date of birth, US location, and matching US IANA timezone.',
      'Strict rules:',
      '1. Location MUST be a real city and state in the United States (e.g. "Austin, Texas", "Denver, Colorado", "Raleigh, North Carolina"). NEVER use any country outside the United States.',
      `2. Timezone MUST be the exact matching US IANA timezone chosen strictly from this list: ${US_IANA_TIMEZONES.join(', ')}.`,
      `3. Date of birth (day, month, year) MUST be a valid calendar date for a person whose exact age on ${todayStr} is strictly at least 30 and strictly less than 60 (30 to 59 years old).`,
      `4. Vary your pick randomly (seed ${seed}).`,
      '5. Respond ONLY with a valid JSON object: {"dob": {"day": 14, "month": 7, "year": 1986}, "location": "City, State", "timezone": "America/Chicago"}'
    ].join('\n');

    try {
      const parsed = await callLlmProvider(aiSettings, prompt, fetchFn, signal);
      const rawTz = typeof parsed?.timezone === 'string' ? parsed.timezone.trim() : '';
      const rawLoc = typeof parsed?.location === 'string' ? parsed.location.trim().slice(0, 160) : '';
      const validTz = US_IANA_TIMEZONES.includes(rawTz);
      const validLoc = Boolean(rawLoc && rawLoc.length >= 3 && !/\b(slovak|bratislava|europe|london|uk|united kingdom|canada|toronto|australia|sydney|germany|berlin|france|paris|japan|tokyo)\b/i.test(rawLoc));
      const rawDob = parsed?.dob && typeof parsed.dob === 'object' ? parsed.dob : { day: parsed?.day, month: parsed?.month, year: parsed?.year };
      const dob = isValidDobInAgeRange(rawDob, 30, 60, now)
        ? { day: Number(rawDob.day), month: Number(rawDob.month), year: Number(rawDob.year) }
        : fallbackDob;
      const location = (validTz && validLoc) ? rawLoc : fallbackPlace.location;
      const timezone = (validTz && validLoc) ? rawTz : fallbackPlace.timezone;
      return {
        dob,
        location,
        timezone,
        source: `${aiSettings.provider}:${aiSettings.model}`
      };
    } catch {
      // Fall through to local randomized US generator
    }
  }

  return {
    dob: fallbackDob,
    location: fallbackPlace.location,
    timezone: fallbackPlace.timezone,
    source: 'builtin'
  };
}

module.exports = {
  AI_PROVIDERS,
  PROVIDER_DEFAULTS,
  OUTCOME_STATUSES,
  US_IANA_TIMEZONES,
  validateAiSettings,
  AiSettingsStore,
  inferGeoProfile,
  generateBuiltinValue,
  resolveCredentialsForMode,
  buildFieldFillPlan,
  callLlmProvider,
  testAiConnection,
  generateUsBioWithAi,
  autofillPage,
  checkControlResilient,
  detectEmailOtpPrompt,
  clickOtpSubmitButton,
  detectPageAntiBotGate,
  findUnfilledFormFields,
  clickRegistrationSubmit,
  waitWhileTemporaryChallengeLoading,
  capturePageResponse,
  classifyResponseHeuristic,
  classifyRegistrationResponse
};
