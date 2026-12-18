const crypto = require('node:crypto');
const { randomUUID } = crypto;
const { validateProfile } = require('./core.cjs');
const { validateAutomationConfig, validateStatus, parseRegistrationHtml, normalizeStoredFallbackEmails } = require('./automation.cjs');
const { validateAiSettings } = require('./ai-filler.cjs');

const BACKUP_FORMAT = 'profile-desk-workspace-backup';
const BACKUP_VERSION = 1;
const MAX_BACKUP_BYTES = 50 * 1024 * 1024;

function encryptPayload(plainJson, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(passphrase), salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    kdf: 'scrypt',
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64')
  };
}

function decryptPayload(envelope, passphrase) {
  if (!passphrase) {
    throw Error('This backup is password-protected. Enter the backup passphrase and try again.');
  }
  try {
    const salt = Buffer.from(String(envelope.salt || ''), 'base64');
    const iv = Buffer.from(String(envelope.iv || ''), 'base64');
    const tag = Buffer.from(String(envelope.tag || ''), 'base64');
    const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64');
    const key = crypto.scryptSync(String(passphrase), salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    throw Error('Incorrect backup passphrase or corrupted backup file.');
  }
}

async function exportWorkspace({ store, automationStore, sshStore, aiStore, passphrase = '' }) {
  const decryptOpt = async (adapter, b64) => {
    if (!b64) return '';
    return adapter.decrypt(Buffer.from(b64, 'base64'));
  };

  // 1. Profiles (preserve exact IDs so connectionPriority references stay intact on the new PC)
  await store.writes;
  const rawProfiles = await store.read();
  const profiles = [];
  for (const row of rawProfiles) {
    const { secret, rotationSecret, ...rest } = row;
    profiles.push({
      ...rest,
      password: await decryptOpt(store.crypto, secret),
      changeIpUrl: await decryptOpt(store.crypto, rotationSecret)
    });
  }

  // 2. Automation configs (preserve exact IDs, order, status, lastResult, priority, passwords, HTML)
  await automationStore.writes;
  const rawConfigs = await automationStore.read();
  const automationConfigs = [];
  for (const row of rawConfigs) {
    const { secret, secondarySecret, fallbackEmails: _rawFb, ...rest } = row;
    const storedFallbacks = normalizeStoredFallbackEmails(row);
    const fallbackEmails = [];
    for (const fb of storedFallbacks) {
      const { secret: fbSecret, ...fbRest } = fb;
      fallbackEmails.push({
        ...fbRest,
        password: await decryptOpt(automationStore.crypto, fbSecret)
      });
    }
    automationConfigs.push({
      ...rest,
      fallbackEmails,
      password: await decryptOpt(automationStore.crypto, secret),
      secondaryPassword: fallbackEmails[0]?.password ?? (await decryptOpt(automationStore.crypto, secondarySecret))
    });
  }

  // 3. SSH configs & presets
  await sshStore.writes;
  const rawSsh = await sshStore.read();
  const sshConfigs = {};
  for (const [profileId, cfg] of Object.entries(rawSsh.configs ?? {})) {
    if (!cfg || typeof cfg !== 'object') continue;
    const { secret, ...rest } = cfg;
    sshConfigs[profileId] = {
      ...rest,
      password: await decryptOpt(sshStore.crypto, secret)
    };
  }
  const sshPresets = (rawSsh.presets ?? []).map(p => ({ ...p }));

  // 4. AI settings
  const aiSettings = await aiStore.getRuntime();

  const data = {
    profiles,
    automationConfigs,
    ssh: {
      configs: sshConfigs,
      presets: sshPresets
    },
    aiSettings
  };
  const counts = {
    profiles: profiles.length,
    automationConfigs: automationConfigs.length,
    sshConfigs: Object.keys(sshConfigs).length,
    sshPresets: sshPresets.length
  };
  const exportedAt = new Date().toISOString();
  const cleanPass = typeof passphrase === 'string' ? passphrase.trim() : '';

  const envelope = cleanPass
    ? {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        encrypted: true,
        exportedAt,
        counts,
        ...encryptPayload(JSON.stringify(data), cleanPass)
      }
    : {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        encrypted: false,
        exportedAt,
        counts,
        data
      };

  return {
    text: JSON.stringify(envelope, null, 2),
    counts,
    encrypted: Boolean(cleanPass),
    exportedAt
  };
}

async function importWorkspace(rawText, { store, automationStore, sshStore, aiStore, mode = 'replace', passphrase = '' }) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw Error('Backup file is empty.');
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_BACKUP_BYTES) {
    throw Error('Backup file exceeds the 50 MB size limit.');
  }
  let envelope;
  try {
    envelope = JSON.parse(rawText);
  } catch {
    throw Error('Backup file is not valid JSON.');
  }
  if (!envelope || envelope.format !== BACKUP_FORMAT || envelope.version !== BACKUP_VERSION) {
    throw Error('Unsupported or invalid Profile Desk backup file.');
  }
  if (!['replace', 'merge'].includes(mode)) {
    throw Error('Choose either replace or merge import mode.');
  }

  const data = envelope.encrypted
    ? decryptPayload(envelope, typeof passphrase === 'string' ? passphrase.trim() : '')
    : envelope.data;

  if (!data || typeof data !== 'object') {
    throw Error('Backup data payload is missing.');
  }

  const incomingProfiles = Array.isArray(data.profiles) ? data.profiles : [];
  const incomingConfigs = Array.isArray(data.automationConfigs) ? data.automationConfigs : [];
  const incomingSshConfigs = data.ssh?.configs && typeof data.ssh.configs === 'object' && !Array.isArray(data.ssh.configs)
    ? data.ssh.configs
    : {};
  const incomingSshPresets = Array.isArray(data.ssh?.presets) ? data.ssh.presets : [];
  const incomingAi = data.aiSettings && typeof data.aiSettings === 'object' ? data.aiSettings : null;

  const encryptOpt = async (adapter, text) => {
    if (!text) return undefined;
    return (await adapter.encrypt(String(text))).toString('base64');
  };

  // 1. Restore Profiles (preserving exact IDs so Automation connectionPriority links stay intact!)
  const importedProfilesCount = await store.change(async rows => {
    const nextRows = mode === 'replace' ? [] : [...rows];
    const indexById = new Map(nextRows.map((r, i) => [r.id, i]));
    let count = 0;

    for (const item of incomingProfiles) {
      if (!item || typeof item !== 'object') continue;
      const { password, changeIpUrl, ...validated } = validateProfile(item);
      const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : randomUUID();
      const record = {
        ...validated,
        id,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
        secret: await encryptOpt(store.crypto, password),
        rotationSecret: await encryptOpt(store.crypto, changeIpUrl)
      };
      if (indexById.has(id)) {
        nextRows[indexById.get(id)] = record;
      } else {
        indexById.set(id, nextRows.length);
        nextRows.push(record);
      }
      count++;
    }

    rows.length = 0;
    rows.push(...nextRows);
    return count;
  });

  const liveProfiles = await store.list();

  // 2. Restore Automation Configs (preserving exact IDs, order, status, lastResult, priority, passwords, HTML)
  const importedConfigsCount = await automationStore.change(async rows => {
    const nextRows = mode === 'replace' ? [] : [...rows];
    const indexById = new Map(nextRows.map((r, i) => [r.id, i]));
    let count = 0;

    for (const item of incomingConfigs) {
      if (!item || typeof item !== 'object') continue;
      const validated = validateAutomationConfig(item, liveProfiles);
      const {
        password,
        clearPassword: _cp,
        secondaryPassword,
        clearSecondaryPassword: _csp,
        hasExplicitFallbackEmails,
        fallbackEmails,
        ...cleanData
      } = validated;
      let storedFallbacks;
      if (hasExplicitFallbackEmails) {
        storedFallbacks = [];
        for (const fb of fallbackEmails) {
          const fbSecret = await encryptOpt(automationStore.crypto, fb.password);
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
        const legacySecSecret = await encryptOpt(automationStore.crypto, secondaryPassword);
        storedFallbacks = (cleanData.secondaryEmail || cleanData.secondaryUsername || legacySecSecret)
          ? [{
              id: randomUUID(),
              email: cleanData.secondaryEmail,
              username: cleanData.secondaryUsername,
              routeMode: 'direct',
              connectionPriority: [],
              secret: legacySecSecret
            }]
          : [];
      }
      const firstFallback = storedFallbacks[0] ?? null;
      const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : randomUUID();
      const now = new Date().toISOString();
      const record = {
        ...cleanData,
        secondaryEmail: firstFallback?.email || '',
        secondaryUsername: firstFallback?.username || '',
        fallbackEmails: storedFallbacks,
        parsedHtml: parseRegistrationHtml(cleanData.rawHtml || ''),
        status: validateStatus(item.status, 'not_started'),
        lastResult: item.lastResult && typeof item.lastResult === 'object' ? { ...item.lastResult } : null,
        id,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : now,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : now,
        secret: await encryptOpt(automationStore.crypto, password),
        secondarySecret: firstFallback?.secret
      };
      if (indexById.has(id)) {
        nextRows[indexById.get(id)] = record;
      } else {
        indexById.set(id, nextRows.length);
        nextRows.push(record);
      }
      count++;
    }

    rows.length = 0;
    rows.push(...nextRows);
    return count;
  });

  // 3. Restore SSH Configs & Presets
  const sshSummary = await sshStore.change(async sshData => {
    const nextConfigs = mode === 'replace' ? {} : { ...(sshData.configs ?? {}) };
    let configsCount = 0;
    for (const [profileId, cfg] of Object.entries(incomingSshConfigs)) {
      if (!profileId || !cfg || typeof cfg !== 'object') continue;
      const port = Number(cfg.port);
      nextConfigs[profileId] = {
        host: typeof cfg.host === 'string' ? cfg.host.trim() : '',
        port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 22,
        username: typeof cfg.username === 'string' && cfg.username.trim() ? cfg.username.trim() : 'root',
        secret: await encryptOpt(sshStore.crypto, cfg.password),
        updatedAt: typeof cfg.updatedAt === 'string' ? cfg.updatedAt : new Date().toISOString()
      };
      configsCount++;
    }

    const nextPresets = mode === 'replace' ? [] : [...(sshData.presets ?? [])];
    const presetIdx = new Map(nextPresets.map((p, i) => [p.id, i]));
    let presetsCount = 0;
    for (const preset of incomingSshPresets) {
      if (!preset || typeof preset !== 'object' || !preset.name || !preset.command) continue;
      const id = typeof preset.id === 'string' && preset.id.trim() ? preset.id.trim() : randomUUID();
      const now = new Date().toISOString();
      const record = {
        id,
        name: String(preset.name).trim().slice(0, 80),
        command: String(preset.command).trim().slice(0, 4000),
        createdAt: typeof preset.createdAt === 'string' ? preset.createdAt : now,
        updatedAt: typeof preset.updatedAt === 'string' ? preset.updatedAt : now
      };
      if (presetIdx.has(id)) {
        nextPresets[presetIdx.get(id)] = record;
      } else {
        presetIdx.set(id, nextPresets.length);
        nextPresets.push(record);
      }
      presetsCount++;
    }

    sshData.configs = nextConfigs;
    sshData.presets = nextPresets;
    return { sshConfigs: configsCount, sshPresets: presetsCount };
  });

  // 4. Restore AI Settings
  let aiRestored = false;
  if (incomingAi) {
    const validatedAi = validateAiSettings(incomingAi);
    const shouldApplyAi = mode === 'replace' || Boolean(validatedAi.apiKey || validatedAi.provider !== 'builtin');
    if (shouldApplyAi) {
      await aiStore.save({
        enabled: validatedAi.enabled,
        provider: validatedAi.provider,
        baseUrl: validatedAi.baseUrl,
        model: validatedAi.model,
        apiKey: validatedAi.apiKey,
        clearApiKey: mode === 'replace' && !validatedAi.apiKey
      });
      aiRestored = true;
    }
  }

  return {
    mode,
    profiles: importedProfilesCount,
    automationConfigs: importedConfigsCount,
    sshConfigs: sshSummary.sshConfigs,
    sshPresets: sshSummary.sshPresets,
    aiRestored
  };
}

module.exports = {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  exportWorkspace,
  importWorkspace
};
