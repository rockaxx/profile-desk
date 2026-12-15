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
    const data = await body.json();
    const {ip} = data;
    if (!isIP(ip)) throw Error('The IP check service did not return a valid address.');
    const location = parseLocation(data, ip);
    return {ip, duration: Math.round(performance.now() - start), checkedAt: new Date().toISOString(),
      ...(location ? {location} : {})};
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

function parseLocation(data, ip) {
  if (!isIP(ip) || (data?.ip ?? data?.ipAddress) !== ip) return null;
  const field = value => typeof value === 'string' ? value.trim().slice(0, 100) : '';
  const code = field(data.countryCode ?? data.country).toUpperCase();
  const location = {
    country:/^[A-Z]{2}$/.test(code) ? code : '',
    city:field(data.cityName ?? data.city),
    state:field(data.regionName ?? data.region),
    zip:field(data.zipCode ?? data.postal)
  };
  return Object.values(location).some(Boolean) ? location : null;
}

// Use the measured address explicitly. A rotating proxy may use a different
// exit for the location request, even through the same local gateway.
async function lookupLocation(ip, proxyUrl, endpoints, initial = null) {
  if (!isIP(ip)) return null;
  const count = location => Object.values(location ?? {}).filter(Boolean).length;
  if (count(initial) === 4) return initial;
  const providers = endpoints ?? [
    ...(initial ? [] : ['https://ipinfo.io/' + ip + '/json']),
    'https://free.freeipapi.com/api/v1/json/' + ip
  ];
  const dispatcher = proxyUrl ? new ProxyAgent(proxyUrl) : new Agent();
  let best = initial;
  try {
    for (const endpoint of providers) {
      try {
        const {statusCode, body} = await request(endpoint, {dispatcher, signal:AbortSignal.timeout(4000)});
        if (statusCode !== 200) {
          await body.dump();
          continue;
        }
        const location = parseLocation(await body.json(), ip);
        // Providers can disagree about a city. Keep a single record intact.
        if (count(location) > count(best)) best = location;
        if (count(best) === 4) break;
      } catch {
        // Location data is optional and cannot invalidate a successful IP check.
      }
    }
    return best;
  } finally {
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

module.exports = {openProxy, checkIp, lookupLocation, inspectRoute, IP_CHECK_URL};
