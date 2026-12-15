const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const {openProxy, checkIp, lookupLocation} = require('../src/network.cjs');

async function serve(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return {
    port: server.address().port,
    close: () => new Promise(resolve => {
      for (const socket of sockets) socket.destroy();
      server.close(resolve);
    })
  };
}

test('IPinfo fields stay with the sampled IP and preserve postal codes', async t => {
  const record = {ip:'192.0.2.1', country:'us', city:' Boston ', region:'Massachusetts', postal:'02108'};
  const origin = await serve(http.createServer((_req, res) => res.end(JSON.stringify(record))));
  t.after(origin.close);
  const url = 'http://127.0.0.1:' + origin.port;
  const result = await checkIp(undefined, url);
  assert.deepEqual(result.location, {country:'US', city:'Boston', state:'Massachusetts', zip:'02108'});
  assert.equal(await lookupLocation('192.0.2.2', undefined, [url]), null);
  assert.equal(await lookupLocation('invalid', undefined, [url]), null);
  record.city = null;
  delete record.postal;
  assert.deepEqual(await lookupLocation(record.ip, undefined, [url]), {country:'US', city:'', state:'Massachusetts', zip:''});
});

test('location fallback uses the profile gateway and tolerates provider errors', async t => {
  const observed = [];
  const gateway = http.createServer();
  gateway.on('connect', (req, socket) => {
    observed.push(req.url);
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const body = req.url === 'backup.invalid:80'
      ? JSON.stringify({ipAddress:'192.0.2.3',countryCode:'CA',cityName:'Toronto',regionName:'Ontario',zipCode:'M5V 2T6'})
      : 'not JSON';
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body));
  });
  const server = await serve(gateway);
  t.after(server.close);
  const url = 'http://127.0.0.1:' + server.port;
  const endpoints = ['http://first.invalid/', 'http://backup.invalid/'];
  assert.deepEqual(await lookupLocation('192.0.2.3', url, endpoints),
    {country:'CA', city:'Toronto', state:'Ontario', zip:'M5V 2T6'});
  assert.deepEqual(observed, ['first.invalid:80','backup.invalid:80']);
  assert.equal(await lookupLocation('192.0.2.3', url, [endpoints[0]]), null);
});

test('checks exit IP through authenticated HTTP upstream and fails when that upstream drops', async t => {
  const origin = await serve(http.createServer((_request, response) => response.end('{"ip":"192.0.2.7"}')));
  t.after(origin.close);
  const upstream = http.createServer();
  let receivedAuthorization;
  upstream.on('connect', (request, socket, head) => {
    receivedAuthorization = request.headers['proxy-authorization'];
    if (receivedAuthorization !== 'Basic ' + Buffer.from('alex:secret').toString('base64')) {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      return;
    }
    const target = net.connect(origin.port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) target.write(head);
      socket.pipe(target).pipe(socket);
    });
    target.on('error', () => socket.destroy());
    socket.once('close', () => target.destroy());
  });
  const server = await serve(upstream);
  t.after(server.close);
  const gateway = await openProxy({scheme:'http', host:'127.0.0.1', port:server.port, username:'alex', password:'secret'});
  t.after(gateway.close);
  const url = 'http://127.0.0.1:' + origin.port;
  assert.equal((await checkIp(gateway.url, url)).ip, '192.0.2.7');
  assert.ok(receivedAuthorization);
  const rejected = await openProxy({scheme:'http', host:'127.0.0.1', port:server.port, username:'alex', password:'wrong'});
  t.after(rejected.close);
  await assert.rejects(checkIp(rejected.url, url), {kind:'auth'});
  await server.close();
  assert.equal((await checkIp(undefined, url)).ip, '192.0.2.7');
  await assert.rejects(checkIp(gateway.url, url), /proxy|connection/i);
});

test('preserves authenticated SOCKS5 connections and reports rejected credentials', async t => {
  const origin = await serve(http.createServer((_request, response) => response.end('{"ip":"192.0.2.8"}')));
  t.after(origin.close);
  const upstream = net.createServer(socket => {
    let phase = 'methods';
    let buffer = Buffer.alloc(0);
    const read = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (phase === 'methods') {
        if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
        buffer = buffer.subarray(2 + buffer[1]);
        phase = 'credentials';
        socket.write(Buffer.from([5, 2]));
        return;
      }
      if (phase === 'credentials') {
        if (buffer.length < 2 || buffer.length < 3 + buffer[1]) return;
        const usernameEnd = 2 + buffer[1];
        const end = usernameEnd + 1 + buffer[usernameEnd];
        if (buffer.length < end) return;
        const accepted = buffer.toString('utf8', 2, usernameEnd) === 'alex' &&
          buffer.toString('utf8', usernameEnd + 1, end) === 'secret';
        if (!accepted) return socket.end(Buffer.from([1, 1]));
        buffer = buffer.subarray(end);
        phase = 'connect';
        socket.write(Buffer.from([1, 0]));
        return;
      }
      if (buffer.length < 10) return;
      socket.removeListener('data', read);
      const target = net.connect(origin.port, '127.0.0.1', () => {
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        socket.pipe(target).pipe(socket);
      });
      target.on('error', () => socket.destroy());
      socket.once('close', () => target.destroy());
    };
    socket.on('data', read);
  });
  const server = await serve(upstream);
  t.after(server.close);
  const url = 'http://127.0.0.1:' + origin.port;
  const options = {scheme:'socks5', host:'127.0.0.1', port:server.port, username:'alex'};
  const accepted = await openProxy({...options, password:'secret'});
  const rejected = await openProxy({...options, password:'wrong'});
  t.after(accepted.close);
  t.after(rejected.close);
  assert.equal((await checkIp(accepted.url, url)).ip, '192.0.2.8');
  await assert.rejects(checkIp(rejected.url, url), {kind:'auth'});
  await server.close();
  await assert.rejects(checkIp(accepted.url, url), error => {
    assert.match(error.message, /connect to the proxy server.*ECONNREFUSED/);
    assert.equal(error.kind, 'upstream');
    return true;
  });
});

test('retains the SOCKS destination error instead of blaming proxy configuration', async t => {
  const upstream = net.createServer(socket => {
    let handshake = false;
    socket.on('data', () => {
      if (!handshake) {
        handshake = true;
        socket.write(Buffer.from([5, 0]));
      } else {
        socket.end(Buffer.from([5, 4, 0, 1, 0, 0, 0, 0, 0, 0]));
      }
    });
  });
  const server = await serve(upstream);
  t.after(server.close);
  const gateway = await openProxy({scheme:'socks5',host:'127.0.0.1',port:server.port,username:'',password:''});
  t.after(gateway.close);
  await assert.rejects(checkIp(gateway.url, 'https://ip-check.invalid/'), error => {
    assert.match(error.message, /HostUnreachable/);
    assert.doesNotMatch(error.message, /Check its configuration/);
    assert.equal(error.kind, 'upstream');
    return true;
  });
});

test('falls back to a second IP service through the same gateway and stops on auth rejection', async t => {
  const observed = [];
  const gatewayServer = http.createServer();
  gatewayServer.on('connect', (request, socket) => {
    observed.push(request.url);
    if (request.url === 'auth.invalid:80') {
      socket.end('HTTP/1.1 597 Auth Failed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    } else if (request.url === 'first.invalid:80') {
      socket.end('HTTP/1.1 599 Socks5 proxy rejected connection - HostUnreachable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    } else {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      const body = '{"ip":"192.0.2.9"}';
      socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\nConnection: close\r\n\r\n' + body));
    }
  });
  const server = await serve(gatewayServer);
  t.after(server.close);
  const url = 'http://127.0.0.1:' + server.port;
  const endpoints = ['http://first.invalid/', 'http://second.invalid/'];
  const result = await checkIp(url, endpoints);
  assert.equal(result.ip, '192.0.2.9');
  assert.equal(result.source, endpoints[1]);
  assert.match(result.warning, /first.invalid.*HostUnreachable/);
  assert.deepEqual(observed, ['first.invalid:80','second.invalid:80']);
  observed.length = 0;
  await assert.rejects(checkIp(url, ['http://auth.invalid/', ...endpoints]), {kind:'auth'});
  assert.deepEqual(observed, ['auth.invalid:80']);
  observed.length = 0;
  const [unreachable, authentication] = await Promise.allSettled([
    checkIp(url, [endpoints[0], endpoints[0]]),
    checkIp(url, 'http://auth.invalid/')
  ]);
  assert.equal(unreachable.status, 'rejected');
  assert.equal(unreachable.reason.kind, 'check');
  assert.match(unreachable.reason.message, /HostUnreachable/);
  assert.equal(authentication.status, 'rejected');
  assert.equal(authentication.reason.kind, 'auth');
  assert.equal(observed.filter(host => host === 'first.invalid:80').length, 2);
  assert.equal(observed.filter(host => host === 'auth.invalid:80').length, 1);
});
