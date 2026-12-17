const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {startSshServer} = require('./ssh-fixture.cjs');
const { SshStore, SshManager, validateSshConfig, validatePreset } = require('../src/ssh.cjs');

const fakeCrypto = {
  encrypt: async text => Buffer.from(text, 'utf8').map(byte => byte ^ 42),
  decrypt: async buffer => buffer.map(byte => byte ^ 42).toString('utf8')
};

test('multibyte preset output survives separate SSH packets', async t => {
  const server = await startSshServer({onExec(stream) {
    const data = Buffer.from('Ahoj ✓');
    stream.write(data.subarray(0,-1));
    setTimeout(() => { stream.write(data.subarray(-1)); stream.exit(0); stream.end(); },40);
  }});
  t.after(() => server.close());
  let output = '';
  await new Promise(onDone => new SshManager().startCommand(
    {host:'127.0.0.1',port:server.port,username:'root',password:'secret-password'},'sample',
    {onDone,onData:({data})=>{output+=data;}}));
  assert.equal(output,'Ahoj ✓');
});

test('SSH connection test times out when the server accepts but never answers exec', async t => {
  const server = await startSshServer({onExec() {}});
  t.after(() => server.close());
  await assert.rejects(new SshManager().testConnection(
    {host:'127.0.0.1',port:server.port,username:'root',password:'secret-password'}, 150), /timed out/i);
});

test('preset reports missing exit status and signals as failures, never exit 0', async t => {
  const server = await startSshServer({onExec(stream, command) {
    if (command === 'signal') stream.exit('TERM');
    stream.end();
  }});
  const manager = new SshManager();
  t.after(() => { manager.closeAll(); return server.close(); });
  for (const command of ['signal','no-status']) {
    const result = await new Promise(onDone => manager.startCommand(
      {host:'127.0.0.1',port:server.port,username:'root',password:'secret-password'}, command, {onDone}));
    assert.equal(result.code,null);
    if (command === 'signal') assert.match(result.signal,/TERM/);
    else assert.match(result.error,/exit status/i);
  }
});

test('SshStore inherits proxy IP, defaults username to root, encrypts password, and manages presets', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-ssh-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new SshStore(dir, fakeCrypto);

  const initial = await store.getConfig('p1', '192.255.160.240');
  assert.equal(initial.effectiveHost, '192.255.160.240');
  assert.equal(initial.proxyHost, '192.255.160.240');
  assert.equal(initial.port, 22);
  assert.equal(initial.username, 'root');
  assert.equal(initial.hasPassword, false);

  const saved = await store.saveConfig('p1', {
    host: '192.255.160.240',
    port: '2222',
    username: 'root',
    password: 'TopSecretPassword!'
  }, '192.255.160.240');
  assert.equal(saved.host, '');
  assert.equal(saved.effectiveHost, '192.255.160.240');
  assert.equal(saved.port, 2222);
  assert.equal(saved.hasPassword, true);
  assert.equal(saved.password, undefined);
  assert.equal(saved.secret, undefined);

  const rawDisk = await fs.readFile(path.join(dir, 'ssh-tools.json'), 'utf8');
  assert.ok(!rawDisk.includes('TopSecretPassword!'));

  // Updating host to custom override preserves encrypted password when password left blank
  const overridden = await store.saveConfig('p1', {
    host: '10.0.0.55',
    port: '22',
    username: 'ubuntu',
    password: ''
  }, '192.255.160.240');
  assert.equal(overridden.host, '10.0.0.55');
  assert.equal(overridden.effectiveHost, '10.0.0.55');
  assert.equal(overridden.username, 'ubuntu');
  assert.equal(overridden.hasPassword, true);

  const creds = await store.getCredentials('p1', '192.255.160.240');
  assert.deepEqual(creds, { host: '10.0.0.55', port: 22, username: 'ubuntu', password: 'TopSecretPassword!' });

  // Clearing password removes secret
  const cleared = await store.saveConfig('p1', {
    host: '192.255.160.240',
    port: '22',
    username: 'root',
    clearPassword: true
  }, '192.255.160.240');
  assert.equal(cleared.hasPassword, false);
  assert.equal((await store.getCredentials('p1', '192.255.160.240')).password, '');

  // Multi-line preset CRUD + CRLF normalization
  const longCommand = Array.from({ length: 120 }, (_, i) => `echo "line ${i + 1}"`).join('\r\n');
  const created = await store.savePreset({ name: 'Long setup', command: longCommand });
  assert.ok(!created.command.includes('\r'));
  assert.equal(created.command.split('\n').length, 120);

  const updated = await store.savePreset({ id: created.id, name: 'Long setup v2', command: 'echo ok\nwhoami' });
  assert.equal(updated.id, created.id);
  assert.equal(updated.name, 'Long setup v2');
  assert.equal((await store.listPresets()).length, 1);

  // Removing profile config preserves global presets
  await store.removeConfig('p1');
  assert.equal((await store.listPresets()).length, 1);
  await store.removePreset(created.id);
  assert.equal((await store.listPresets()).length, 0);
});

test('validates SSH config and presets strictly', () => {
  assert.throws(() => validateSshConfig({ host: 'ssh://1.2.3.4' }), /valid SSH host/i);
  assert.throws(() => validateSshConfig({ host: '1.2.3.4', port: 70000 }), /port/i);
  assert.throws(() => validatePreset({ name: '', command: 'ls' }), /preset name/i);
  assert.throws(() => validatePreset({ name: 'Empty', command: '   \r\n  ' }), /command/i);
});

test('SshManager connects with password and keyboard-interactive auth, runs interactive shell and multi-line presets', async t => {
  const receivedCommands = [];
  const server = await startSshServer({
    username: 'root',
    password: 'my-root-pass',
    onExec(stream, command) {
      receivedCommands.push(command);
      if (command.startsWith('uname')) {
        stream.write('Linux 6.8.0\n');
        stream.exit(0);
        stream.end();
        return;
      }
      if (command.includes('hang-forever')) {
        stream.write('started\n');
        return;
      }
      stream.write('out:' + command.split('\n').length + ' lines\n');
      stream.stderr.write('warn:sample\n');
      stream.exit(command.includes('fail-now') ? 2 : 0);
      stream.end();
    }
  });
  t.after(() => server.close());

  const manager = new SshManager();
  t.after(() => manager.closeAll());

  // 1. Test connection success & failure
  const testOk = await manager.testConnection({ host: '127.0.0.1', port: server.port, username: 'root', password: 'my-root-pass' });
  assert.equal(testOk.ok, true);
  assert.equal(testOk.system, 'Linux 6.8.0');

  await assert.rejects(
    () => manager.testConnection({ host: '127.0.0.1', port: server.port, username: 'root', password: 'wrong' }),
    /authentication failed/i
  );

  // 2. Interactive shell session
  let shellOutput = '';
  let shellClosed;
  const closedPromise = new Promise(resolve => { shellClosed = resolve; });
  const session = await manager.openShell(
    { host: '127.0.0.1', port: server.port, username: 'root', password: 'my-root-pass' },
    { cols: 100, rows: 30 },
    {
      onData: ({ data }) => { shellOutput += data; },
      onClose: payload => shellClosed(payload)
    }
  );
  manager.resizeShell(session.sessionId, { cols: 120, rows: 40 });
  manager.writeShell(session.sessionId, 'hello\n');
  manager.writeShell(session.sessionId, 'exit\n');
  await closedPromise;
  assert.ok(shellOutput.includes('welcome'));
  assert.ok(shellOutput.includes('echo:hello'));

  // 3. Multi-line preset execution (stdout + stderr + exit code)
  const runResult = await new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    manager.startCommand(
      { host: '127.0.0.1', port: server.port, username: 'root', password: 'my-root-pass' },
      'echo first\r\necho second\r\necho third',
      {
        onData: ({ stream, data }) => {
          if (stream === 'stderr') stderr += data;
          else stdout += data;
        },
        onDone: done => resolve({ stdout, stderr, done })
      }
    );
  });
  assert.equal(runResult.done.code, 0);
  assert.equal(runResult.stdout, 'out:3 lines\n');
  assert.equal(runResult.stderr, 'warn:sample\n');
  assert.equal(receivedCommands.at(-1), 'echo first\necho second\necho third');

  // 4. Cancel running preset
  const cancelResult = await new Promise(resolve => {
    let startedRunId;
    const started = manager.startCommand(
      { host: '127.0.0.1', port: server.port, username: 'root', password: 'my-root-pass' },
      'hang-forever',
      {
        onData: () => { manager.cancelRun(startedRunId); },
        onDone: done => resolve(done)
      }
    );
    startedRunId = started.runId;
  });
  assert.equal(cancelResult.cancelled, true);

  // 5. Keyboard-interactive (PAM) auth server
  const pamServer = await startSshServer({
    username: 'root',
    password: 'pam-password',
    authMode: 'keyboard-interactive'
  });
  t.after(() => pamServer.close());
  const pamTest = await manager.testConnection({ host: '127.0.0.1', port: pamServer.port, username: 'root', password: 'pam-password' });
  assert.equal(pamTest.ok, true);
});
