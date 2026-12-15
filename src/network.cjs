const { performance } = require('node:perf_hooks');
const { isIP } = require('node:net');
const { AsyncLocalStorage } = require('node:async_hooks');
const { channel } = require('node:diagnostics_channel');
const { Server } = require('proxy-chain');
const { Agent, ProxyAgent, request } = require('undici');
const { upstreamUrl } = require('./core.cjs');

const IP_CHECK_URL = 'https://api.ipify.org?format=json';
const IP_CHECK_FALLBACK_URL = 'https://ipinfo.io/json';
const IPV6_CHECK_URL = 'https://api6.ipify.org?format=json';
const checkContext = new AsyncLocalStorage();
const requestCreated = channel('undici:request:create');
const responseHeaders = channel('undici:request:headers');

async function openProxy(profile, probe) {
  const upstream = upstreamUrl(profile);
  const server = new Server({
    host: '127.0.0.1',
    port: 0,
    prepareRequestFunction: ({hostname, isHttp}) => {
      if (probe && isHttp && hostname === probe.host) {
        probe.reachedGateway = true;
        return {customResponseFunction: () => ({statusCode: 200, body: 'Profile Desk DNS sample'})};
      }
      return {upstreamProxyUrl: upstream};
    }
  });
  await server.listen();
  return {url: 'http://127.0.0.1:' + server.port, reset: () => server.closeConnections(), close: () => server.close(true)};
}

async function checkIp(proxyUrl, endpoints = [IP_CHECK_URL, IP_CHECK_FALLBACK_URL]) {
  const failures = [];
  for (const endpoint of Array.isArray(endpoints) ? endpoints : [endpoints]) {
    try {
      const result = await checkIpService(proxyUrl, endpoint);
      return {...result, source:endpoint, ...(failures.length ? {warning:failures.join(' ')} : {})};
    } catch (error) {
      if (error.kind === 'auth') throw error;
      failures.push(new URL(endpoint).hostname + ': ' + error.message);
      if (!Array.isArray(endpoints) || endpoints.length === 1) throw error;
    }
  }
  throw Object.assign(Error('IP checks failed. ' + failures.join(' ')), {kind:'check'});
}

async function checkIpService(proxyUrl, endpoint) {
  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : new Agent();
  const start = performance.now();
  const context = {};
  const connects = new WeakSet();
  const captureRequest = ({request}) => {
    if (checkContext.getStore() === context && request.method === 'CONNECT') connects.add(request);
  };
  const captureResponse = ({request, response}) => {
    if (connects.has(request)) context.response = response;
  };
  requestCreated.subscribe(captureRequest);
  responseHeaders.subscribe(captureResponse);
  try {
    const {statusCode, body} = await checkContext.run(context, () =>
      request(endpoint, {dispatcher, signal: AbortSignal.timeout(10000)}));
    if (statusCode < 200 || statusCode >= 300) throw Error('The IP check service returned HTTP ' + statusCode + '.');
    const {ip} = await body.json();
    if (!isIP(ip)) throw Error('The IP check service did not return a valid address.');
    return {ip, duration: Math.round(performance.now() - start), checkedAt: new Date().toISOString()};
  } catch (error) {
    if (error.name === 'TimeoutError' || error.code === 'UND_ERR_CONNECT_TIMEOUT') {
      throw Error('The IP check timed out. Check the proxy address and upstream connection.');
    }
    const status = String(context.response?.statusCode ?? /(?:statusCode=|Proxy response \()(\d{3})/.exec(error.message)?.[1] ?? '');
    if (status === '407' || status === '597') {
      throw Object.assign(Error('Proxy authentication failed. Check the username and password.'), {kind: 'auth'});
    }
    if (status && status !== '200') {
      const detail = context.response?.statusText ?? '';
      const reason = /\b(Failure|NotAllowed|NetworkUnreachable|HostUnreachable|ConnectionRefused|TTLExpired|CommandNotSupported|AddressNotSupported|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENOTFOUND)\b/.exec(detail)?.[1];
      const suffix = reason ? ' (' + reason + ')' : '';
      if (/^E[A-Z]+$/.test(reason ?? '')) {
        throw Object.assign(Error('Could not connect to the proxy server' + suffix + ' (HTTP ' + status + ').'), {kind:'upstream'});
      }
      throw Object.assign(Error('The proxy could not reach ' + new URL(endpoint).hostname + suffix + ' (HTTP ' + status + ').'), {kind:'upstream'});
    }
    if (error.code || error.cause) {
      throw Error('Could not establish the connection. Check the proxy host, port and protocol.');
    }
    throw error;
  } finally {
    requestCreated.unsubscribe(captureRequest);
    responseHeaders.unsubscribe(captureResponse);
    await dispatcher.destroy();
  }
}

async function inspectRoute(profile, proxyUrl) {
  if (profile.scheme !== 'direct' && !proxyUrl) throw Error('The diagnostic proxy is unavailable.');
  const sample = async (url, family) => {
    try {
      const result = await checkIp(proxyUrl, url);
      if (isIP(result.ip) !== family) return {error: 'The service returned a different address family.'};
      return result;
    } catch (error) {
      return {error: error.message, kind: error.kind};
    }
  };
  const [ipv4, ipv6] = await Promise.all([sample(undefined, 4), sample(IPV6_CHECK_URL, 6)]);
  let authentication = 'Direct connection';
  if (proxyUrl) {
    if (ipv4.ip || ipv6.ip) authentication = profile.username ? 'Connected with configured credentials' : 'Connected without configured credentials';
    else if (ipv4.kind === 'auth' || ipv6.kind === 'auth') authentication = 'Rejected';
    else authentication = 'Undetermined';
  }
  return {ipv4, ipv6, authentication};
}

module.exports = {openProxy, checkIp, inspectRoute, IP_CHECK_URL};
