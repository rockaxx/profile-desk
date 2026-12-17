const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {promisify} = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const {candidates, createBrowserManager, installBrowser, launchCommand} = require('../src/browsers.cjs');
const {buildChromeArgs, validateProfile} = require('../src/core.cjs');

const config = {platform:'darwin', env:{}, home:'/Users/Mac User', update:() => {}};

test('manual Edge and Chromium installs can open without downloading anything', async () => {
  for (const [key,name] of [['edge','Microsoft Edge'],['chromium','Chromium']]) {
    const binary = '/Applications/' + name + '.app/Contents/MacOS/' + name;
    const manager = createBrowserManager({...config, check:async file => file === binary});
    assert.equal(await manager.ensure(key,false), binary);
    assert.equal(validateProfile({name:'Direct',scheme:'direct',browser:key}).browser,key);
    assert.equal(validateProfile({name:'Proxy',scheme:'http',host:'localhost',port:80,browser:key}).browser,key);
  }
  assert.throws(() => validateProfile({scheme:'direct',name:'Unsafe',browser:'../foo'}),/browser/i);
});

test('a running macOS profile cannot be reopened on a different gateway', async t => {
  const root = await temporary(t);
  await fs.symlink(require('node:os').hostname() + '-' + process.pid,path.join(root,'SingletonLock'));
  const {assertProfileClosed} = require('../src/browsers.cjs');
  await assert.rejects(async () => assertProfileClosed(root,'darwin'),/already open/i);
});

test('legacy Brave sessions stay with Brave and are never reused by Chrome', async t => {
  const root = await temporary(t);
  const legacy = path.join(root,'chrome-profiles','sample');
  await fs.mkdir(path.join(legacy,'Default','BraveWallet'),{recursive:true});
  const {profileDirectory} = require('../src/browsers.cjs');
  assert.equal(await profileDirectory(root,'brave','sample'),legacy);
  assert.notEqual(await profileDirectory(root,'chrome','sample'),legacy);
  assert.equal(await profileDirectory(root,'chrome','normal'),path.join(root,'chrome-profiles','normal'));
  const separate = path.join(root,'brave-profiles','sample');
  await fs.mkdir(separate,{recursive:true});
  assert.equal(await profileDirectory(root,'brave','sample'),separate);
});
async function temporary(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-browser-'));
  t.after(() => fs.rm(home, {recursive:true, force:true}));
  return home;
}

test('Brave-only Mac opens the chosen app with isolated proxy flags and no Chrome install', async () => {
  const file = '/Users/Mac User/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
  const manager = createBrowserManager({...config, check:async f => f === file, install:async () => assert.fail()});
  assert.equal(await manager.find('chrome'), null);
  assert.equal(await manager.ensure('brave', false), file);
  await assert.rejects(manager.ensure('chrome',false), /Install & Open/);
  await assert.rejects(manager.ensure('../app',true), /Choose/);
  const flags = buildChromeArgs('/Users/Mac User/Brave profile', 'http://127.0.0.1:8000',
    {startupUrls:['https://example.com/']});
  const [cmd,args] = launchCommand(file, flags, 'darwin');
  assert.equal(cmd,'/usr/bin/open');
  assert.deepEqual(args.slice(0,4), ['-n','-W','/Users/Mac User/Applications/Brave Browser.app','--args']);
  assert.ok(args.includes('--proxy-server=http://127.0.0.1:8000'));
  assert.ok(args.includes('--user-data-dir=/Users/Mac User/Brave profile'));
  assert.equal(args.at(-1), 'https://example.com/');
  assert.equal(validateProfile({scheme:'tor',torBrowser:'brave',name:'Test'}).torBrowser,'brave');
});

test('missing browser needs explicit install choice and concurrent opens share one install', async () => {
  let calls = 0;
  let installed = false;
  const manager = createBrowserManager({...config, check:async () => installed, install:async key => {
    assert.equal(key,'chrome');
    calls++;
    await new Promise(resolve => setTimeout(resolve,10));
    installed = true;
  }});
  await assert.rejects(manager.ensure('chrome','true'), /Install & Open/);
  const files = await Promise.all([manager.ensure('chrome',true),manager.ensure('chrome',true)]);
  assert.equal(calls,1);
  assert.equal(files[0],files[1]);
  assert.match(files[0], /Google Chrome\.app\/Contents\/MacOS\/Google Chrome$/);
});

test('Windows uses the exact official WinGet package and supports per-user installs', async () => {
  const env = {LOCALAPPDATA:'C:/Users/Test/AppData/Local'};
  for (const [key, id] of [['brave','Brave.Brave'],['chrome','Google.Chrome']]) {
    const [file] = candidates(key,'win32',env);
    assert.ok(file.endsWith('/Application/' + key + '.exe'));
    await installBrowser(key,{platform:'win32',env,progress:()=>{},run:async (exe,args) => {
      assert.ok(exe.endsWith('WindowsApps\\winget.exe'));
      assert.deepEqual(args.slice(0,6), ['install','--id',id,'--exact','--source','winget']);
      assert.ok(args.includes('--no-upgrade'));
    }});
    assert.equal(launchCommand(file, [], 'win32')[0], file);
  }
});

for (const [key,name,team] of [['brave','Brave Browser','KL8N8XSYF4'],['chrome','Google Chrome','EQHXZ8M8AV']]) {
  test('macOS ' + name + ' verifies publisher before install, keeps existing files', async t => {
    const home = await temporary(t);
    const calls = [];
    let deny = true;
    const run = async (exe,args) => {
      calls.push(path.basename(exe));
      if (exe.endsWith('/curl')) assert.match(args.at(-1), /^https:\/\/(github.com\/brave\/brave-browser|dl.google.com\/chrome)\//);
      if (exe.endsWith('/ditto')) {
        const dir=path.join(args.at(-1),'Contents','MacOS');
        await fs.mkdir(dir,{recursive:true});
        await fs.writeFile(path.join(dir,name),'fixture',{mode:0o755});
      }
      if (exe.endsWith('/codesign')) {
        assert.ok(args.join(' ').includes(team));
        if (deny) throw Error('Signature rejected');
      }
    };
    const install=()=>installBrowser(key,{platform:'darwin',home,run,progress:()=>{}});
    await assert.rejects(install(),/Signature rejected/);
    assert.deepEqual(await fs.readdir(path.join(home,'Applications')),[]);
    deny=false;
    const destination=await install();
    assert.equal(destination,path.join(home,'Applications',name+'.app'));
    assert.equal(calls.at(-1),'spctl');
    calls.length=0;
    await install();
    assert.deepEqual(calls,[]);
  });

  test('native macOS ' + name + ' installation and isolated launch', {
    skip:process.platform!=='darwin' || process.env.PROFILE_DESK_TEST_MAC_BROWSERS!=='1', timeout:900000
  },async t=>{
    const home = await temporary(t);
    // Optional local installer still goes through signature and Gatekeeper checks.
    const image = process.env['PROFILE_DESK_TEST_' + key.toUpperCase() + '_DMG'];
    const run = (file,args,options) => image && file === '/usr/bin/curl'
      ? fs.copyFile(image,args[args.indexOf('--output')+1])
      : execFile(file,args,options);
    const app = await installBrowser(key,{platform:'darwin',home,env:process.env,progress:()=>{},run});
    const binary = path.join(app,'Contents','MacOS',name);
    const directory = path.join(home,'test profile');
    const flags = buildChromeArgs(directory,null);
    const [cmd,args] = launchCommand(binary,['--headless','--disable-background-networking','--dump-dom',...flags]);
    // Some Brave releases remain running in headless mode after creating the profile.
    const launch = execFile(cmd,args,{timeout:60000});
    let closed = false;
    launch.then(()=>{closed=true;},()=>{closed=true;});
    for (let i=0; i<90 && !closed; i++) {
      await new Promise(resolve=>setTimeout(resolve,500));
      if (i < 24 || i % 10 !== 4 || !await fs.stat(path.join(directory,'Default')).catch(()=>null)) continue;
      const lock = await fs.readlink(path.join(directory,'SingletonLock')).catch(()=>null);
      const pid = Number(/-(\d+)$/.exec(lock)?.[1]);
      if (!pid) continue;
      const running = await execFile('/bin/ps',['-ww','-p',String(pid),'-o','command=']).catch(()=>null);
      if (running?.stdout.includes('--user-data-dir='+directory) && running.stdout.includes(binary)) {
        try { process.kill(pid,'SIGTERM'); } catch (e) { if (e.code!=='ESRCH') throw e; }
      }
    }
    await launch;
    assert.ok((await fs.stat(path.join(home,'test profile','Default'))).isDirectory());
  });
}
