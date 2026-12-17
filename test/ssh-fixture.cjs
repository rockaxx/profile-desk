const { generateKeyPairSync } = require('node:crypto');
const { Server } = require('ssh2');

function createHostKey() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' }
  }).privateKey;
}

function startSshServer({ username = 'root', password = 'secret-password', authMode = 'password', onExec, onShell } = {}) {
  return new Promise((resolve, reject) => {
    const server = new Server({ hostKeys: [createHostKey()] }, client => {
      client.on('authentication', ctx => {
        if (ctx.username !== username) return ctx.reject(['password', 'keyboard-interactive']);
        if (authMode === 'keyboard-interactive') {
          if (ctx.method === 'keyboard-interactive') {
            ctx.prompt('Password: ', responses => {
              if (responses[0] === password) ctx.accept();
              else ctx.reject();
            });
            return;
          }
          return ctx.reject(['keyboard-interactive']);
        }
        if (ctx.method === 'password' && ctx.password === password) {
          return ctx.accept();
        }
        ctx.reject(['password']);
      });

      client.on('ready', () => {
        client.on('session', accept => {
          const session = accept();
          let ptyInfo = null;
          session.on('pty', (acceptPty, _rejectPty, info) => {
            ptyInfo = info;
            acceptPty?.();
          });
          session.on('window-change', (acceptWin, _rejectWin, info) => {
            ptyInfo = info;
            acceptWin?.();
          });
          session.on('shell', acceptShell => {
            const stream = acceptShell();
            if (onShell) onShell(stream, () => ptyInfo);
            else {
              stream.write('welcome\r\n');
              stream.on('data', chunk => {
                const text = chunk.toString('utf8');
                stream.write('echo:' + text);
                if (text.includes('exit')) {
                  stream.exit(0);
                  stream.end();
                }
              });
            }
          });
          session.on('exec', (acceptExec, _rejectExec, info) => {
            const stream = acceptExec();
            if (onExec) onExec(stream, info.command);
            else {
              stream.write('Linux test-host\n');
              stream.exit(0);
              stream.end();
            }
          });
        });
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise(done => server.close(() => done()))
      });
    });
  });
}

module.exports = {startSshServer};
