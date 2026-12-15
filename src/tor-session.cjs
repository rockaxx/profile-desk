const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {openProxy, checkIp} = require('./network.cjs');

const host = '127.0.0.1';

function torPaths(target, platform = process.platform) {
  const mac = platform === 'darwin';
  const browser = mac ? path.join(target, 'Contents', 'MacOS', 'firefox') : target;
  const assets = path.join(mac ? path.join(target, 'Contents', 'Resources') : path.dirname(target), 'TorBrowser', 'Tor');
  const binary = mac ? path.join(path.dirname(browser), 'Tor', 'tor') : path.join(assets, 'tor.exe');
  return {browser, assets, binary};
}

function daemonArgs(assets, dir, exit) {
  if (!['us', 'any'].includes(exit)) throw Error('Unknown Tor exit region.');
  return [
    '-f', path.join(dir, 'torrc'), '--DataDirectory', dir,
    '--GeoIPFile', path.join(assets, 'geoip'), '--GeoIPv6File', path.join(assets, 'geoip6'),
    '--SocksPort', 'auto IsolateSOCKSAuth', '--ControlPort', 'auto',
    '--ControlPortWriteToFile', path.join(dir, 'control-port'),
    '--CookieAuthentication', '1', '--CookieAuthFile', path.join(dir, 'control-cookie'),
    '--__OwningControllerProcess', String(process.pid), '--Log', 'notice stdout',
    ...(exit === 'us' ? ['--ExitNodes', '{us}'] : [])
  ];
}

function bootstrap(child, onProgress) {
  const lines = createInterface({input:child.stdout});
  let timeout;
  return new Promise((resolve, reject) => {
    let progress = '0%';
    timeout = setTimeout(() => reject(Error('Tor timed out at ' + progress + '. Check the network and retry.')), 120000);
    child.once('error', () => reject(Error('Cannot start Tor. Check the Tor Browser installation.')));
    child.once('exit', () => reject(Error('Tor stopped during startup (' + progress + ').')));
    lines.on('line', line => {
      const match = /Bootstrapped (\d+%)/.exec(line);
      if (!match) return;
      progress = match[1];
      onProgress(progress);
      if (progress === '100%') resolve();
    });
  }).finally(() => {
    clearTimeout(timeout);
    lines.close();
    child.stdout.resume();
  });
}

// Each command gets its own authenticated connection. Wait for the NEWNYM
// event because Tor may accept a signal before applying it.
async function control(port, cookie, command) {
  const socket = net.createConnection({host, port});
  const lines = createInterface({input:socket, crlfDelay:Infinity});
  const rotate = command === 'SIGNAL NEWNYM';
  const timer = setTimeout(() => socket.destroy(Error('Tor control timed out.')), 20000);
  try {
    socket.write('AUTHENTICATE ' + cookie + '\r\n' + (rotate ? 'SETEVENTS SIGNAL\r\n' : '') + command + '\r\n');
    let acknowledged = 0;
    const response = [];
    for await (const line of lines) {
      if (/^[45]\d\d/.test(line)) throw Error('Tor rejected the control request (' + line.slice(0, 3) + ').');
      if (rotate) {
        if (line === '650 SIGNAL NEWNYM') return;
      } else if (line.startsWith('250-')) {
        response.push(line.slice(4));
      } else if (line === '250 OK' && ++acknowledged === 2) {
        return response.join('\n');
      }
    }
    throw Error('Tor closed the control connection.');
  } finally {
    clearTimeout(timer);
    lines.close();
    socket.destroy();
  }
}

function browserOptions(browser, directory, ports, cookieFile, platform = process.platform) {
  const env = {...process.env};
  for (const key of Object.keys(env)) if (/^TOR_/i.test(key)) delete env[key];
  Object.assign(env, {
    TOR_SKIP_LAUNCH:'1', TOR_SOCKS_HOST:host, TOR_SOCKS_PORT:String(ports.socks),
    TOR_CONTROL_HOST:host, TOR_CONTROL_PORT:String(ports.control), TOR_CONTROL_COOKIE_AUTH_FILE:cookieFile
  });
  const args = ['-no-remote', '-profile', directory];
  if (platform === 'win32') args.unshift('-wait-for-browser');
  return [browser, args, {cwd:path.dirname(browser), env, stdio:'ignore'}];
}

async function startTor(target, root, exit, onStopped = () => {}, onProgress = () => {}) {
  const {assets, binary, browser} = torPaths(target);
  const dir = path.join(root, 'network');
  const directory = path.join(root, 'browser');
  const cookieFile = path.join(dir, 'control-cookie');
  const args = daemonArgs(assets, dir, exit);
  await Promise.all(['geoip', 'geoip6'].map(file => fs.access(path.join(assets, file))))
    .catch(() => { throw Error('Tor GeoIP data missing. Reinstall Tor Browser.'); });
  await fs.mkdir(directory, {recursive:true, mode:0o700});
  await fs.mkdir(dir, {recursive:true, mode:0o700});
  await fs.writeFile(path.join(dir, 'torrc'), '', {mode:0o600});
  const child = spawn(binary, args, {windowsHide:true, stdio:['ignore', 'pipe', 'ignore']});
  let gateway;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await gateway?.close();
  };
  try {
    await bootstrap(child, onProgress);
    const address = await fs.readFile(path.join(dir, 'control-port'), 'utf8');
    const cookie = await fs.readFile(cookieFile, 'hex');
    const port = Number(/^PORT=127\.0\.0\.1:(\d+)$/m.exec(address)?.[1]);
    if (!port || cookie.length !== 64) throw Error('Invalid Tor control endpoint.');
    const send = command => control(port, cookie, command);
    const listeners = await send('GETINFO net/listeners/socks');
    const socks = Number(/"127\.0\.0\.1:(\d+)"/.exec(listeners)?.[1]);
    if (!socks) throw Error('Tor has no local SOCKS listener.');
    gateway = await openProxy({scheme:'socks5h', host, port:socks});
    const ensureRunning = () => {
      if (closed || child.exitCode !== null || child.signalCode !== null) throw Error('Tor stopped. Close the browser and reopen the profile.');
    };
    child.once('exit', () => {
      if (closed) return;
      close().catch(() => {});
      onStopped();
    });
    ensureRunning();
    async function check() {
      ensureRunning();
      const result = await checkIp(gateway.url);
      const key = 'ip-to-country/' + result.ip;
      const answer = await send('GETINFO ' + key);
      const country = answer.split('=')[1]?.toUpperCase();
      if (exit === 'us' && country !== 'US') throw Error('Tor could not verify a US exit. Try again.');
      return {...result, country};
    }
    return {
      url:gateway.url, close, check, ensureRunning,
      browserOptions:browserOptions(browser, directory, {socks, control:port}, cookieFile),
      async rotate() {
        ensureRunning();
        await send('SIGNAL NEWNYM');
        gateway.reset();
        return check();
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = {startTor, torPaths, daemonArgs, browserOptions, control};
