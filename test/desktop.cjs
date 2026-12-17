// Run with npm run test:desktop. Never load the user's workspace.
if (process.versions.electron) {
  const {app} = require('electron');
  const path = require('node:path');
  const fs = require('node:fs');
  const assert = require('node:assert/strict');
  const {startSshServer} = require('./ssh-fixture.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'profile-desk-ui-'));
  app.setPath('userData',root);
  app.setPath('sessionData',root);
  if (process.env.PROFILE_DESK_TEST_MAC_TOR !== '1') app.setPath('home',root);
  fs.writeFileSync(path.join(root,'profiles.json'),JSON.stringify([
    {id:'regular',scheme:'direct',name:'Local'},
    {id:'sample',scheme:'tor',name:'Test Tor',torBrowser:'tor',torExit:'any'}
  ]));
  app.once('browser-window-created',(_,win) => {
    const page = win.webContents;
    page.on('console-message',event => {if(event.level==='error') console.error(event.message)});
    const read = script => page.executeJavaScript(script);
    const click = selector => read('document.querySelector('+JSON.stringify(selector)+').click()');
    const wait = async expr => {
      const deadline = Date.now()+8000;
      while (!await read(expr)) {
        if(Date.now()>deadline) throw Error('Timed out: '+expr+' / '+await read("document.querySelector('#tools-status').textContent"));
        await new Promise(resolve=>setTimeout(resolve,50));
      }
    };
    async function launchInstalled() {
      const seen = new Set();
      const server = require('node:http').createServer((req,res) => {
        seen.add(req.url);
        res.end('<title>Profile Desk local fixture</title>');
      });
      await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
      try {
        for (const key of ['chrome','brave','chromium','edge']) {
          if (!await read('workspace.'+key)) continue;
          const url = 'http://127.0.0.1:'+server.address().port+'/'+key;
          await click('#rows tr:first-child [title="Edit profile"]');
          await read("document.querySelector('#browser').value='"+key+"';document.querySelector('[name=startupUrls]').value='"+url+"'");
          await click('#save');
          await wait("!document.querySelector('#editor').open && workspace.profiles[0].browser==='"+key+"'");
          await click('#rows tr:first-child [title=Open]');
          assert.equal(await read("document.querySelector('.browser-option').dataset.browser"),key);
          await click('[data-browser='+key+']');
          const dir = path.join(root,key+'-profiles','regular');
          const deadline = Date.now()+17000;
          try {
            while (!seen.has('/'+key) && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,100));
            assert.ok(seen.has('/'+key),key+' did not reach the local test page');
            assert.equal(await read('workspace.profiles[0].activeBrowser'),key);
          } finally {
            const pid = Number(fs.readlinkSync(path.join(dir,'SingletonLock')).split('-').at(-1));
            const args = require('node:child_process').execFileSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],{encoding:'utf8'});
            assert.ok(args.includes('--user-data-dir='+dir));
            process.kill(pid,'SIGTERM');
          }
          await wait('!workspace.profiles[0].running');
          console.log('PASS '+key+' edit, save, actual launch, local page and close');
        }
      } finally {
        server.close();
        server.closeAllConnections();
      }
    }
    async function check() {
      await wait("document.querySelector('#count-profiles').textContent==='2'");
      await click('[data-view=connections]');
      await click('#new-profile');
      assert.equal(await read("document.querySelector('#scheme option[value=tor]').disabled"),false,'New Tor connection disabled');
      await read("document.querySelector('#scheme').value='tor';document.querySelector('#scheme').dispatchEvent(new Event('change'))");
      assert.equal(await read("document.querySelector('#tor-info').hidden"),false);
      assert.equal(await read("document.querySelector('[name=host]').disabled"),true);
      if (process.env.PROFILE_DESK_TEST_MAC_TOR === '1') {
        assert.equal(await read('workspace.tor'),true,'Install Tor Browser before this live test');
        await read("document.querySelector('#name').value='Saved Tor';document.querySelector('#tor-browser').value='brave'");
        await click('#save');
        await wait("document.querySelectorAll('.tor-row').length===2");
        await click('.tor-row:last-child [title=Open]');
        assert.equal(await read("document.querySelector('.browser-option').dataset.browser"),'brave');
        await click('#browser-cancel');
        console.log('PASS new Tor profile saved in Connections with preferred browser');
      } else {
        await click('#cancel');
      }
      await click('.tor-row [title=Open]');
      assert.deepEqual(await read("Array.from(document.querySelectorAll('#browser-options button'),b=>b.dataset.browser)"),['tor','brave','chrome']);
      await click('#browser-cancel');
      await click('[data-view=profiles]');
      await click('#rows tr:first-child [title="Edit profile"]');
      assert.equal(await read("document.querySelector('#scheme option[value=tor]').disabled"),false,'Existing profile Tor connection disabled');
      await read("document.querySelector('#scheme').value='tor';document.querySelector('#scheme').dispatchEvent(new Event('change'))");
      await click('#save');
      await wait("!document.querySelector('#editor').open && workspace.profiles[0].scheme==='tor'");
      await click('[data-view=connections]');
      await wait("document.querySelectorAll('.tor-row').length>=2");
      await click('.tor-row:first-child [title="Edit profile"]');
      assert.equal(await read("document.querySelector('#scheme option[value=direct]').disabled"),false,'Existing Tor profile direct disabled');
      await read("document.querySelector('#scheme').value='direct';document.querySelector('#scheme').dispatchEvent(new Event('change'))");
      await click('#save');
      await wait("!document.querySelector('#editor').open && workspace.profiles[0].scheme==='direct'");
      await click('[data-view=profiles]');
      await click('#rows tr:first-child [title=Open]');
      assert.deepEqual(await read("Array.from(document.querySelectorAll('#browser-options button'),b=>b.dataset.browser).sort()"),['brave','chrome','chromium','edge']);
      await click('#browser-cancel');
      console.log('PASS Connections, Tor and regular browser pickers');
      const server = await startSshServer({onExec(stream,command){
        if (command==='wait') { stream.write('waiting'); return; }
        stream.write(command.startsWith('uname') ? 'test-host' : 'ran:'+command);
        stream.stderr.write('warning');
        stream.exit(command==='failure'?2:0);
        stream.end();
      }});
      await click('.tools-button');
      await wait("document.querySelector('#tools-status-bar').dataset.state==='idle'");
      await click('#tools-tab-config');
      await read("document.querySelector('#ssh-cfg-host').value='127.0.0.1';document.querySelector('#ssh-cfg-port').value="+server.port+";document.querySelector('#ssh-cfg-password').value='incorrect'");
      await click('#ssh-config-test');
      await wait("document.querySelector('#ssh-config-feedback').textContent.includes('authentication failed')");
      await read("document.querySelector('#ssh-cfg-password').value='secret-password'");
      await click('#ssh-config-test');
      await wait("document.querySelector('#ssh-config-feedback').textContent.includes('test-host')");
      await click('#ssh-config-save');
      await wait("document.querySelector('#ssh-cfg-password').value===''");
      await click('#tools-tab-manual');
      await click('#ssh-manual-connect');
      await wait("!document.querySelector('#ssh-manual-disconnect').hidden");
      await read("sshTerm.input('hello')");
      await wait("document.querySelector('.xterm-rows').textContent.includes('echo:hello')");
      await click('#tools-tab-config');
      assert.equal(await read("document.querySelector('#ssh-config-save').disabled"),true,
        'Config changes can mislabel the connected terminal as a different server');
      await click('#tools-tab-manual');
      await click('#ssh-manual-disconnect');
      await wait("!document.querySelector('#ssh-config-save').disabled");
      console.log('PASS SSH config, authentication, terminal input and output');
      await click('#tools-tab-presets');
      await click('#ssh-preset-new');
      await read("document.querySelector('#ssh-preset-name').value='Sample';document.querySelector('#ssh-preset-command').value='first\\nsecond'");
      await click('#ssh-preset-save');
      await wait("!!document.querySelector('.ssh-preset-card')");
      await click('[title="Run preset via SSH"]');
      await wait("document.querySelector('#ssh-output-badge').textContent.includes('Exit 0')");
      assert.match(await read("document.querySelector('#ssh-output-log').textContent"),/ran:first\nsecond/);
      await click('[title="Edit preset"]');
      await read("document.querySelector('#ssh-preset-command').value='failure'");
      await click('#ssh-preset-save');
      await wait("document.querySelector('.ssh-preset-preview').textContent==='failure'");
      await click('[title="Run preset via SSH"]');
      await wait("document.querySelector('#ssh-output-badge').textContent.includes('Exit 2')");
      await click('[title="Edit preset"]');
      await read("document.querySelector('#ssh-preset-command').value='wait'");
      await click('#ssh-preset-save');
      await wait("document.querySelector('.ssh-preset-preview').textContent==='wait'");
      await click('#tools-dismiss');
      await wait('toolsProfile && !document.querySelector("#tools").open');
      await click('.tools-button');
      await wait("document.querySelector('#tools-status').textContent.includes('Ready')");
      await click('#tools-tab-presets');
      await click('[title="Run preset via SSH"]');
      await wait("document.querySelector('#ssh-output-log').textContent.includes('waiting')");
      await click('#ssh-output-stop');
      await wait("document.querySelector('#ssh-output-badge').textContent.includes('Cancelled')");
      await click('[title="Delete preset"]');
      await wait("!document.querySelector('.ssh-preset-card')");
      await click('#tools-dismiss');
      await server.close();
      console.log('PASS preset create, run, edit, failure, reload, cancellation and removal');
      await click('[data-view=automation]');
      await wait("!document.querySelector('#automation-section').hidden");
      await click('#add-automation-config');
      await click('#add-automation-config');
      await wait("document.querySelectorAll('.automation-item.is-draft').length===2");
      await read(`(() => {
        const card = document.querySelectorAll('.automation-item.is-draft')[0];
        const set = (field, val) => {
          const el = card.querySelector('[data-auto-field="' + field + '"]');
          el.value = val;
          el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', {bubbles: true}));
        };
        set('name', 'Demo Signup');
        set('primaryEmail', 'demo@example.com');
        set('secondaryEmail', 'backup@example.com');
        set('username', 'demo_user');
        set('password', 'SuperSecret123');
        set('targetUrl', 'https://example.com/register');
        set('dobDay', '14');
        set('dobMonth', '6');
        set('dobYear', '1997');
        set('location', 'Bratislava, SK');
        set('timezone', 'Europe/Bratislava');
        set('rawHtml', '<form><input id="e" type="email" name="email" required><input name="username"><input type="password" name="password"><button type="submit">Register</button></form>');
      })()`);
      await wait("document.querySelector('.automation-parsed-table tbody') && document.querySelectorAll('.automation-parsed-table tbody tr').length===4");
      await read("document.querySelectorAll('.automation-item.is-draft')[0].querySelector('[data-auto-save]').click()");
      await wait("document.querySelector('#count-auto-configs').textContent==='1' && document.querySelectorAll('.automation-item.is-draft').length===1");
      console.log('PASS Automation view: multiple drafts, HTML field parsing, priority defaults and config save');
      if (process.platform==='darwin' && process.env.PROFILE_DESK_TEST_LAUNCH==='1') await launchInstalled();
    }
    page.once('did-finish-load',()=>check().then(()=>app.exit(0),error=>{console.error(error);app.exit(1)}));
  });
  process.once('exit',()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  setTimeout(()=>{console.error('Desktop test timed out');app.exit(1)},140000);
  require(process.env.PROFILE_DESK_TEST_ASAR ? path.join(process.env.PROFILE_DESK_TEST_ASAR,'src/main.cjs') : '../src/main.cjs');
}
