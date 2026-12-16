import { PROXY_COOLDOWN_MS, PROXY_FAILURE_THRESHOLD } from "../../config.js";

const proxyHealth = new Map();

function isProxyHealthy(host) {
  const h = proxyHealth.get(host);
  return !h || Date.now() >= h.skipUntil;
}

export function recordProxyResult(host, ok) {
  if (ok) {
    proxyHealth.delete(host);
    return;
  }
  const h = proxyHealth.get(host) || { failures: 0, skipUntil: 0 };
  h.failures += 1;
  if (h.failures >= PROXY_FAILURE_THRESHOLD) {
    h.skipUntil = Date.now() + PROXY_COOLDOWN_MS;
    h.failures = 0;
  }
  proxyHealth.set(host, h);
}

export function isProxyFailureStatus(status) {
  return status >= 500 || status === 403 || status === 429;
}

export function pickHealthyProxies(hosts) {
  const healthy = hosts.filter(isProxyHealthy);
  return healthy.length > 0 ? healthy : hosts;
}
