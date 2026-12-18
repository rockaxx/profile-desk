const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ProfileStore } = require('../src/core.cjs');
const { AutomationStore } = require('../src/automation.cjs');
const { SshStore } = require('../src/ssh.cjs');
const { AiSettingsStore } = require('../src/ai-filler.cjs');
const { exportWorkspace, importWorkspace } = require('../src/backup.cjs');

function makeMachineCrypto(prefix) {
  return {
    encrypt: async text => Buffer.from(prefix + ':' + text, 'utf8'),
    decrypt: async buf => {
      const str = buf.toString('utf8');
      if (!str.startsWith(prefix + ':')) throw Error(`Cannot decrypt secret from another machine (${prefix})`);
      return str.slice(prefix.length + 1);
    }
  };
}

function createWorkspaceStores(dir, machineTag) {
  const crypto = makeMachineCrypto(machineTag);
  return {
    store: new ProfileStore(dir, crypto),
    automationStore: new AutomationStore(dir, crypto),
    sshStore: new SshStore(dir, crypto),
    aiStore: new AiSettingsStore(dir, crypto)
  };
}

test('exportWorkspace and importWorkspace transfer all profiles, automation configs, statuses, SSH, and AI secrets across different PCs (plain + AES-256-GCM + merge)', async () => {
  const pc1Dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-pc1-'));
  const pc2Dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-pc2-'));
  const pc3Dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-pc3-'));

  try {
    const pc1 = createWorkspaceStores(pc1Dir, 'pc1');

    // Populate PC #1 with profiles, automation configs, SSH config/preset, and Gemini API key
    const pGw = await pc1.store.save({
      name: 'Gateway Proxy',
      scheme: 'socks5',
      host: '192.255.160.240',
      port: 21232,
      username: 'gw_user',
      password: 'gw_secret_password',
      changeIpUrl: 'https://rotate.example/gw'
    });
    const pDir = await pc1.store.save({
      name: 'Pay Gorn',
      scheme: 'direct'
    });

    const cfg1 = await pc1.automationStore.save({
      name: 'woodwork',
      status: 'to_be_approved',
      primaryEmail: 'main@proton.me',
      secondaryEmail: 'backup@proton.me',
      username: 'saitama500',
      secondaryUsername: 'saitama800',
      password: 'PrimaryPassword!1',
      secondaryPassword: 'SecondaryPassword!2',
      targetUrl: 'https://www.woodworkforums.com/register.php',
      rawHtml: '<form><input type="email" name="email"></form>',
      dob: { day: 15, month: 10, year: 1989 },
      location: 'Austin, Texas',
      timezone: 'America/Chicago',
      connectionPriority: [{ profileId: pGw.id }, { profileId: pDir.id }]
    }, await pc1.store.list());
    await pc1.automationStore.setStatus(cfg1.id, 'to_be_approved', {
      status: 'to_be_approved',
      reason: 'Account reviewed by moderators.'
    });

    await pc1.sshStore.saveConfig(pGw.id, { host: '192.255.160.240', port: 22, username: 'root', password: 'ssh_root_password' });
    const preset = await pc1.sshStore.savePreset({ name: 'Restart proxy', command: 'systemctl restart 3proxy' });

    await pc1.aiStore.save({
      enabled: true,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: 'AIzaPortableGeminiKey123'
    });

    // 1. Plain portable export on PC #1 -> import (replace) on PC #2 with DIFFERENT machine crypto
    const plainExport = await exportWorkspace(pc1);
    assert.equal(plainExport.encrypted, false);
    assert.deepEqual(plainExport.counts, { profiles: 2, automationConfigs: 1, sshConfigs: 1, sshPresets: 1 });

    const pc2 = createWorkspaceStores(pc2Dir, 'pc2');
    const pc2Res = await importWorkspace(plainExport.text, { ...pc2, mode: 'replace' });
    assert.equal(pc2Res.profiles, 2);
    assert.equal(pc2Res.automationConfigs, 1);
    assert.equal(pc2Res.sshConfigs, 1);
    assert.equal(pc2Res.sshPresets, 1);
    assert.equal(pc2Res.aiRestored, true);

    // Verify all secrets are re-encrypted with PC #2's key and decrypt cleanly on PC #2!
    const pc2Gw = await pc2.store.get(pGw.id);
    assert.equal(pc2Gw.password, 'gw_secret_password');
    assert.equal(pc2Gw.changeIpUrl, 'https://rotate.example/gw');

    const pc2Cfg = await pc2.automationStore.get(cfg1.id);
    assert.equal(pc2Cfg.status, 'to_be_approved');
    assert.equal(pc2Cfg.lastResult?.reason, 'Account reviewed by moderators.');
    assert.equal(pc2Cfg.password, 'PrimaryPassword!1');
    assert.equal(pc2Cfg.secondaryPassword, 'SecondaryPassword!2');
    assert.deepEqual(pc2Cfg.connectionPriority.map(p => p.profileId), [pGw.id, pDir.id]);

    const pc2Ssh = await pc2.sshStore.getCredentials(pGw.id, '192.255.160.240');
    assert.equal(pc2Ssh.password, 'ssh_root_password');
    assert.equal((await pc2.sshStore.getPreset(preset.id)).command, 'systemctl restart 3proxy');

    const pc2Ai = await pc2.aiStore.getRuntime();
    assert.equal(pc2Ai.provider, 'gemini');
    assert.equal(pc2Ai.apiKey, 'AIzaPortableGeminiKey123');

    // Confirm raw PC #2 disk file uses pc2: encryption, NOT pc1: and NOT plaintext
    const pc2AutoDisk = await fs.readFile(path.join(pc2Dir, 'automation-configs.json'), 'utf8');
    assert.equal(pc2AutoDisk.includes('PrimaryPassword!1'), false);

    // 2. Passphrase-encrypted AES-256-GCM export -> requires passphrase, rejects wrong passphrase, succeeds with right passphrase
    const encExport = await exportWorkspace({ ...pc1, passphrase: 'MyTransferPassword!99' });
    assert.equal(encExport.encrypted, true);
    assert.equal(encExport.text.includes('gw_secret_password'), false);
    assert.equal(encExport.text.includes('AIzaPortableGeminiKey123'), false);

    const pc3 = createWorkspaceStores(pc3Dir, 'pc3');
    const existingOnPc3 = await pc3.store.save({ name: 'Existing PC3 Direct', scheme: 'direct' });

    await assert.rejects(() => importWorkspace(encExport.text, { ...pc3, mode: 'merge', passphrase: '' }), /passphrase/i);
    await assert.rejects(() => importWorkspace(encExport.text, { ...pc3, mode: 'merge', passphrase: 'WrongPassword' }), /Incorrect backup passphrase/i);

    const mergeRes = await importWorkspace(encExport.text, { ...pc3, mode: 'merge', passphrase: 'MyTransferPassword!99' });
    assert.equal(mergeRes.mode, 'merge');
    assert.equal(mergeRes.profiles, 2);

    // Merge keeps PC #3's existing profile AND adds PC #1's 2 profiles (= 3 total)
    const pc3Profiles = await pc3.store.list();
    assert.equal(pc3Profiles.length, 3);
    assert.ok(pc3Profiles.some(p => p.id === existingOnPc3.id));
    assert.equal((await pc3.automationStore.get(cfg1.id)).secondaryPassword, 'SecondaryPassword!2');
  } finally {
    await fs.rm(pc1Dir, { recursive: true, force: true });
    await fs.rm(pc2Dir, { recursive: true, force: true });
    await fs.rm(pc3Dir, { recursive: true, force: true });
  }
});

test('importWorkspace preserves on_hold and rejected_account config statuses', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-status-backup-'));
  try {
    const stores = createWorkspaceStores(dir, 'pc-status');
    const payload = JSON.stringify({
      format: 'profile-desk-workspace-backup',
      version: 1,
      encrypted: false,
      exportedAt: new Date().toISOString(),
      counts: { profiles: 0, automationConfigs: 2, sshConfigs: 0, sshPresets: 0 },
      data: {
        profiles: [],
        automationConfigs: [
          {
            id: 'cfg-hold',
            name: 'GolfWRX',
            status: 'on_hold',
            primaryEmail: 'a@example.com',
            username: 'user1',
            targetUrl: 'https://forums.golfwrx.com/register/'
          },
          {
            id: 'cfg-rej',
            name: 'Hunt Talk',
            status: 'rejected_account',
            primaryEmail: 'b@example.com',
            username: 'user2',
            targetUrl: 'https://www.hunttalk.com/register/'
          }
        ],
        ssh: { configs: {}, presets: [] },
        aiSettings: null
      }
    });

    const res = await importWorkspace(payload, { ...stores, mode: 'replace' });
    assert.equal(res.automationConfigs, 2);
    const list = await stores.automationStore.list();
    assert.equal(list[0].status, 'on_hold');
    assert.equal(list[1].status, 'rejected_account');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('exportWorkspace and importWorkspace preserve multiple fallbackEmails with encrypted passwords and custom proxy orders', async () => {
  const srcDir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-fb-src-'));
  const dstDir = await fs.mkdtemp(path.join(os.tmpdir(), 'profile-desk-fb-dst-'));
  try {
    const src = createWorkspaceStores(srcDir, 'pc-src');
    const pVps = await src.store.save({ name: 'VPS Proxy', scheme: 'socks5', host: '10.0.0.2', port: 2080 });
    const pDir = await src.store.save({ name: 'Direct', scheme: 'direct' });
    const cfg = await src.automationStore.save({
      name: 'Multi Fallback Site',
      primaryEmail: 'p1@proton.me',
      username: 'u1',
      password: 'P1!',
      targetUrl: 'https://site.example/register',
      connectionPriority: [{ profileId: pVps.id }, { profileId: pDir.id }],
      fallbackEmails: [
        { email: 'p2@proton.me', password: 'P2!', routeMode: 'direct' },
        { email: 'p3@proton.me', password: 'P3!', routeMode: 'all' },
        {
          email: 'p4@proton.me',
          password: 'P4!',
          routeMode: 'custom',
          connectionPriority: [{ profileId: pDir.id }, { profileId: pVps.id }]
        }
      ]
    }, await src.store.list());

    const exported = await exportWorkspace(src);
    const dst = createWorkspaceStores(dstDir, 'pc-dst');
    await importWorkspace(exported.text, { ...dst, mode: 'replace' });

    const restored = await dst.automationStore.get(cfg.id);
    assert.equal(restored.fallbackEmails.length, 3);
    assert.equal(restored.fallbackEmails[0].email, 'p2@proton.me');
    assert.equal(restored.fallbackEmails[0].password, 'P2!');
    assert.equal(restored.fallbackEmails[0].routeMode, 'direct');
    assert.equal(restored.fallbackEmails[1].email, 'p3@proton.me');
    assert.equal(restored.fallbackEmails[1].password, 'P3!');
    assert.equal(restored.fallbackEmails[1].routeMode, 'all');
    assert.equal(restored.fallbackEmails[2].email, 'p4@proton.me');
    assert.equal(restored.fallbackEmails[2].password, 'P4!');
    assert.equal(restored.fallbackEmails[2].routeMode, 'custom');
    assert.deepEqual(restored.fallbackEmails[2].connectionPriority.map(c => c.profileId), [pDir.id, pVps.id]);
  } finally {
    await fs.rm(srcDir, { recursive: true, force: true });
    await fs.rm(dstDir, { recursive: true, force: true });
  }
});
