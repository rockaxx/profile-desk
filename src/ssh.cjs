const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const { Client } = require('ssh2');

const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const USERNAME_PATTERN = /^[^\x00-\x1f\x7f]{1,128}$/;

function validateHost(value, required = false) {
  const host = typeof value === 'string' ? value.trim() : '';
  if (!host) {
    if (required) throw Error('Enter an SSH host or IP address in Config.');
    return '';
  }
  if (!isIP(host) && !HOST_PATTERN.test(host)) {
    throw Error('Enter a valid SSH host or IP address without a scheme or port.');
  }
  return host;
}

function validateSshConfig(input = {}, proxyHost = '') {
  const rawHost = validateHost(input.host, false);
  const normalizedProxy = typeof proxyHost === 'string' ? proxyHost.trim() : '';
  const host = rawHost && rawHost === normalizedProxy ? '' : rawHost;
  const rawPort = input.port === undefined || input.port === null || String(input.port).trim() === '' ? 22 : Number(input.port);
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
    throw Error('Enter an SSH port between 1 and 65535.');
  }
  const rawUser = typeof input.username === 'string' ? input.username.trim() : '';
  const username = rawUser || 'root';
  if (!USERNAME_PATTERN.test(username)) {
    throw Error('Enter a valid SSH username (1–128 characters).');
  }
  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length > 2048) {
    throw Error('SSH password can contain up to 2048 characters.');
  }
  return {
    host,
    port: rawPort,
    username,
    password,
    clearPassword: Boolean(input.clearPassword)
  };
}

function normalizeCommand(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n');
}

function validatePreset(input = {}) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 100) {
    throw Error('Enter a preset name between 1 and 100 characters.');
  }
  const command = normalizeCommand(input.command);
  if (!command.trim()) {
    throw Error('Enter a command for this preset.');
  }
  if (command.length > 100000) {
    throw Error('Preset command can contain up to 100,000 characters.');
  }
  return { name, command };
}

function publicConfig(profileId, saved = {}, proxyHost = '') {
  const normalizedProxy = typeof proxyHost === 'string' ? proxyHost.trim() : '';
  const host = typeof saved.host === 'string' ? saved.host.trim() : '';
  return {
    profileId,
    host,
    proxyHost: normalizedProxy,
    effectiveHost: host || normalizedProxy,
    port: Number.isInteger(saved.port) ? saved.port : 22,
    username: saved.username || 'root',
    hasPassword: Boolean(saved.secret)
  };
}

class SshStore {
  constructor(root, crypto) {
    this.file = path.join(root, 'ssh-tools.json');
    this.crypto = crypto;
    this.writes = Promise.resolve();
  }

  async read() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      return {
        configs: parsed && typeof parsed.configs === 'object' && parsed.configs !== null && !Array.isArray(parsed.configs)
          ? parsed.configs : {},
        presets: Array.isArray(parsed?.presets) ? parsed.presets : []
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { configs: {}, presets: [] };
      throw error;
    }
  }

  async getConfig(profileId, proxyHost = '') {
    await this.writes;
    const data = await this.read();
    return publicConfig(profileId, data.configs[profileId], proxyHost);
  }

  async getCredentials(profileId, proxyHost = '', overrides = null) {
    await this.writes;
    const data = await this.read();
    const saved = data.configs[profileId] ?? {};
    const config = overrides
      ? validateSshConfig(overrides, proxyHost)
      : {
          host: typeof saved.host === 'string' ? saved.host.trim() : '',
          port: Number.isInteger(saved.port) ? saved.port : 22,
          username: saved.username || 'root',
          password: '',
          clearPassword: false
        };
    const effectiveHost = validateHost(config.host || proxyHost, true);
    let password = config.password;
    if (!password && !config.clearPassword && saved.secret) {
      password = await this.crypto.decrypt(Buffer.from(saved.secret, 'base64'));
    }
    return {
      host: effectiveHost,
      port: config.port,
      username: config.username,
      password: password || ''
    };
  }

  saveConfig(profileId, input, proxyHost = '') {
    if (!profileId || typeof profileId !== 'string') throw Error('Profile not found.');
    return this.change(async data => {
      const validated = validateSshConfig(input, proxyHost);
      const previous = data.configs[profileId] ?? {};
      const secret = validated.password
        ? (await this.crypto.encrypt(validated.password)).toString('base64')
        : (validated.clearPassword ? undefined : previous.secret);
      const next = {
        host: validated.host,
        port: validated.port,
        username: validated.username,
        secret,
        updatedAt: new Date().toISOString()
      };
      data.configs[profileId] = next;
      return publicConfig(profileId, next, proxyHost);
    });
  }

  removeConfig(profileId) {
    return this.change(data => {
      delete data.configs[profileId];
      return true;
    });
  }

  async listPresets() {
    await this.writes;
    const data = await this.read();
    return data.presets.map(preset => ({
      id: preset.id,
      name: preset.name,
      command: preset.command,
      createdAt: preset.createdAt,
      updatedAt: preset.updatedAt
    }));
  }

  async getPreset(id) {
    await this.writes;
    const data = await this.read();
    const preset = data.presets.find(item => item.id === id);
    if (!preset) throw Error('Preset not found.');
    return { ...preset };
  }

  savePreset(input) {
    return this.change(data => {
      const { name, command } = validatePreset(input);
      const now = new Date().toISOString();
      const index = input?.id ? data.presets.findIndex(item => item.id === input.id) : -1;
      if (input?.id && index === -1) throw Error('Preset not found.');
      const previous = index >= 0 ? data.presets[index] : null;
      const preset = {
        id: previous?.id ?? randomUUID(),
        name,
        command,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now
      };
      if (previous) data.presets[index] = preset;
      else data.presets.push(preset);
      return preset;
    });
  }

  removePreset(id) {
    return this.change(data => {
      const index = data.presets.findIndex(item => item.id === id);
      if (index === -1) throw Error('Preset not found.');
      data.presets.splice(index, 1);
      return true;
    });
  }

  change(update) {
    const task = this.writes.then(async () => {
      const data = await this.read();
      const result = await update(data);
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temporary = this.file + '.tmp';
      await fs.writeFile(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
      await fs.rename(temporary, this.file);
      return result;
    });
    this.writes = task.catch(() => {});
    return task;
  }
}

function formatSshError(error, host, port) {
  const message = error?.message || String(error || 'SSH connection failed.');
  if (/All configured authentication methods failed/i.test(message)) {
    return 'SSH authentication failed. Check username and password in Config.';
  }
  if (error?.code === 'ECONNREFUSED' || /ECONNREFUSED/i.test(message)) {
    return `SSH connection refused by ${host}:${port}.`;
  }
  if (error?.code === 'ETIMEDOUT' || /Timed out/i.test(message)) {
    return `SSH connection timed out (${host}:${port}).`;
  }
  if (error?.code === 'ENOTFOUND' || /ENOTFOUND/i.test(message)) {
    return `SSH host not found: ${host}.`;
  }
  if (error?.code === 'EHOSTUNREACH' || error?.code === 'ENETUNREACH') {
    return `SSH host unreachable: ${host}:${port}.`;
  }
  return message;
}

class SshManager {
  constructor(ClientClass = Client) {
    this.ClientClass = ClientClass;
    this.shells = new Map();
    this.runs = new Map();
  }

  connectClient(credentials, { timeout = 15000, onAbort } = {}) {
    const host = validateHost(credentials.host, true);
    const port = Number(credentials.port) || 22;
    const username = credentials.username || 'root';
    const password = credentials.password || '';
    return new Promise((resolve, reject) => {
      const client = new this.ClientClass();
      let settled = false;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      if (onAbort) {
        onAbort(() => {
          try { client.end(); } catch {}
          try { client.destroy(); } catch {}
          done(reject, Error('SSH connection cancelled.'));
        });
      }
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        finish(prompts.map(() => password));
      });
      client.once('ready', () => done(resolve, client));
      client.once('error', error => {
        try { client.end(); } catch {}
        done(reject, Error(formatSshError(error, host, port)));
      });
      client.once('close', () => {
        if (!settled) done(reject, Error(`SSH connection closed by ${host}:${port} before authenticating.`));
      });
      client.connect({
        host,
        port,
        username,
        password,
        tryKeyboard: true,
        readyTimeout: timeout,
        keepaliveInterval: 15000,
        keepaliveCountMax: 3
      });
    });
  }

  async testConnection(credentials, probeTimeout = 12000) {
    const started = Date.now();
    const client = await this.connectClient(credentials, { timeout: 12000 });
    let timer;
    try {
      const info = await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error('SSH system check timed out.')), probeTimeout);
        client.once('close', () => reject(Error('SSH connection closed during system check.')));
        client.exec('uname -sr 2>/dev/null || hostname 2>/dev/null || echo ok', (err, stream) => {
          if (err || !stream) return resolve('');
          let out = '';
          stream.setEncoding('utf8');
          stream.on('data', chunk => {
            if (out.length < 256) out += chunk.toString('utf8');
          });
          stream.once('close', () => resolve(out.trim().split(/\r?\n/)[0] || ''));
          stream.once('error', () => resolve(''));
        });
      });
      return {
        ok: true,
        host: credentials.host,
        port: credentials.port,
        username: credentials.username,
        system: info,
        duration: Date.now() - started
      };
    } finally {
      clearTimeout(timer);
      try { client.end(); } catch {}
      try { client.destroy(); } catch {}
    }
  }

  async openShell(credentials, options = {}, callbacks = {}) {
    const cols = Math.max(20, Math.min(400, Number(options.cols) || 80));
    const rows = Math.max(5, Math.min(200, Number(options.rows) || 24));
    const client = await this.connectClient(credentials);
    const sessionId = randomUUID();
    const stream = await new Promise((resolve, reject) => {
      client.shell({ term: 'xterm-256color', cols, rows }, (err, channel) => {
        if (err) {
          try { client.end(); } catch {}
          reject(Error(formatSshError(err, credentials.host, credentials.port)));
          return;
        }
        resolve(channel);
      });
    });

    const entry = { sessionId, client, stream, closed: false };
    this.shells.set(sessionId, entry);

    const cleanup = (reason = 'closed') => {
      if (entry.closed) return;
      entry.closed = true;
      this.shells.delete(sessionId);
      try { stream.end(); } catch {}
      try { client.end(); } catch {}
      callbacks.onClose?.({ sessionId, reason });
    };

    stream.setEncoding('utf8');
    stream.stderr?.setEncoding('utf8');
    stream.on('data', chunk => {
      callbacks.onData?.({ sessionId, data: chunk.toString('utf8') });
    });
    stream.stderr?.on('data', chunk => {
      callbacks.onData?.({ sessionId, data: chunk.toString('utf8') });
    });
    stream.once('close', () => cleanup('closed'));
    stream.once('error', error => cleanup(error.message));
    client.once('error', error => cleanup(formatSshError(error, credentials.host, credentials.port)));
    client.once('close', () => cleanup('closed'));

    return {
      sessionId,
      host: credentials.host,
      port: credentials.port,
      username: credentials.username
    };
  }

  writeShell(sessionId, data) {
    const entry = this.shells.get(sessionId);
    if (!entry || entry.closed) throw Error('SSH session is not connected.');
    if (typeof data !== 'string' || !data.length) return false;
    entry.stream.write(data);
    return true;
  }

  resizeShell(sessionId, { cols, rows } = {}) {
    const entry = this.shells.get(sessionId);
    if (!entry || entry.closed) return false;
    const safeCols = Math.max(20, Math.min(400, Number(cols) || 80));
    const safeRows = Math.max(5, Math.min(200, Number(rows) || 24));
    entry.stream.setWindow(safeRows, safeCols, 0, 0);
    return true;
  }

  closeShell(sessionId) {
    const entry = this.shells.get(sessionId);
    if (!entry) return false;
    this.shells.delete(sessionId);
    if (!entry.closed) {
      entry.closed = true;
      try { entry.stream.end(); } catch {}
      try { entry.client.end(); } catch {}
    }
    return true;
  }

  startCommand(credentials, command, callbacks = {}) {
    const script = normalizeCommand(command);
    if (!script.trim()) throw Error('Command is empty.');
    const runId = randomUUID();
    const started = Date.now();
    const state = { runId, cancelled: false, abortConnect: null, client: null, stream: null };
    this.runs.set(runId, state);

    const finish = payload => {
      if (state.finished) return;
      state.finished = true;
      this.runs.delete(runId);
      try { state.stream?.destroy(); } catch {}
      try { state.client?.end(); } catch {}
      try { state.client?.destroy(); } catch {}
      callbacks.onDone?.({ runId, duration: Date.now() - started, ...payload });
    };
    state.finish = finish;

    this.connectClient(credentials, {
      onAbort: fn => { state.abortConnect = fn; }
    }).then(client => {
      if (state.cancelled) {
        try { client.end(); } catch {}
        finish({ cancelled: true, code: null });
        return;
      }
      state.client = client;
      client.once('error', error => {
        finish({ error: formatSshError(error, credentials.host, credentials.port), code: null });
      });
      client.exec(script, (err, stream) => {
        if (err) {
          finish({ error: formatSshError(err, credentials.host, credentials.port), code: null });
          return;
        }
        state.stream = stream;
        if (state.cancelled) {
          finish({ cancelled: true, code: null });
          return;
        }
        stream.setEncoding('utf8');
        stream.stderr.setEncoding('utf8');
        stream.on('data', chunk => {
          callbacks.onData?.({ runId, stream: 'stdout', data: chunk.toString('utf8') });
        });
        stream.stderr.on('data', chunk => {
          callbacks.onData?.({ runId, stream: 'stderr', data: chunk.toString('utf8') });
        });
        stream.once('close', (code, signal) => {
          const error = code == null && !signal ? 'SSH channel closed without an exit status.' : undefined;
          finish({ code: code ?? null, signal: signal ?? null, error, cancelled: state.cancelled });
        });
        stream.once('error', error => {
          finish({ error: error.message, code: null });
        });
      });
    }).catch(error => {
      finish({ error: state.cancelled ? 'Cancelled.' : error.message, cancelled: state.cancelled, code: null });
    });

    return {
      runId,
      host: credentials.host,
      port: credentials.port,
      username: credentials.username
    };
  }

  cancelRun(runId) {
    const state = this.runs.get(runId);
    if (!state) return false;
    state.cancelled = true;
    if (state.abortConnect && !state.client) {
      state.abortConnect();
    }
    state.finish?.({ cancelled: true, code: null });
    return true;
  }

  closeAll() {
    for (const sessionId of [...this.shells.keys()]) this.closeShell(sessionId);
    for (const runId of [...this.runs.keys()]) this.cancelRun(runId);
  }
}

module.exports = {
  SshStore,
  SshManager,
  validateSshConfig,
  validatePreset,
  normalizeCommand
};
