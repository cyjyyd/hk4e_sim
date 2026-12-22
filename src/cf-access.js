'use strict';

const crypto = require('crypto');
const https = require('https');

function normalizeTeamDomain(teamDomain) {
  if (!teamDomain) return '';
  return String(teamDomain).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function ipv4ToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

function ipInCidr(ip, cidr) {
  if (ip === '::1' || ip === '::ffff:127.0.0.1') {
    return cidr === '::1' || cidr === '127.0.0.1' || cidr === '127.0.0.0/8';
  }
  if (cidr === '::1') return false;
  const [net, bitsRaw] = String(cidr).split('/');
  const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
  const ipInt = ipv4ToInt(ip);
  const netInt = ipv4ToInt(net);
  if (ipInt === null || netInt === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

function isInternalIp(ip, cidrs) {
  return (cidrs || []).some((cidr) => ipInCidr(ip, cidr));
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function fetchCertificates(teamDomain) {
  return new Promise((resolve, reject) => {
    const host = normalizeTeamDomain(teamDomain);
    if (!host) return reject(new Error('cloudflareAccess.teamDomain is not configured'));
    const req = https.get(
      { host, path: '/cdn-cgi/access/certs', timeout: 8000 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`cert endpoint returned ${res.statusCode}`));
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 64 * 1024) {
            req.destroy(new Error('cert endpoint response too large'));
          }
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            const keys = Array.isArray(parsed.keys) ? parsed.keys : [];
            const certs = keys
              .map((k) => {
                if (Array.isArray(k.x5c) && k.x5c.length > 0) {
                  return {
                    kid: k.kid,
                    cert: `-----BEGIN CERTIFICATE-----\n${k.x5c[0]}\n-----END CERTIFICATE-----`,
                  };
                }
                if (k.n && k.e) {
                  return { kid: k.kid, cert: jwkToPem(k.n, k.e) };
                }
                return null;
              })
              .filter((k) => k && k.cert);
            resolve(certs);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('cert endpoint timed out')));
    req.on('error', reject);
  });
}

function jwkToPem(n, e) {
  const key = crypto.createPublicKey({ key: { kty: 'RSA', n, e }, format: 'jwk' });
  return key.export({ type: 'spki', format: 'pem' });
}

function base64UrlDecode(str) {
  const b64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(b64, 'base64');
}

class CfAccessVerifier {
  constructor(cfg) {
    const c = (cfg && cfg.cloudflareAccess) || {};
    this.enabled = !!c.enabled;
    this.teamDomain = normalizeTeamDomain(c.teamDomain);
    this.aud = c.aud || '';
    this.serviceTokenClientId = c.serviceTokenClientId || '';
    this.serviceTokenClientSecret = c.serviceTokenClientSecret || '';
    this.allowInternal = c.allowInternal !== false;
    this.internalCidrs = Array.isArray(c.internalCidrs)
      ? c.internalCidrs
      : ['::1', '127.0.0.1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];
    this.staticCerts = Array.isArray(c.certs) ? c.certs : [];
    this.certCache = [];
    this.certCacheAt = 0;
    this.certTtlMs = 3600000;
  }

  async check(req) {
    if (!this.enabled) return { ok: true };
    const remote = (req && req.socket && req.socket.remoteAddress) || '';
    const headers = (req && req.headers) || {};
    const viaCloudflare = !!(headers['cf-connecting-ip'] || headers['x-forwarded-for']);
    if (this.allowInternal && !viaCloudflare && isInternalIp(remote, this.internalCidrs)) {
      return { ok: true };
    }
    if (this.serviceTokenClientId && this.serviceTokenClientSecret) {
      const id = headers['cf-access-client-id'];
      const secret = headers['cf-access-client-secret'];
      if (
        timingSafeEqualStr(id, this.serviceTokenClientId) &&
        timingSafeEqualStr(secret, this.serviceTokenClientSecret)
      ) {
        return { ok: true };
      }
      if (id || secret) {
        return { ok: false, reason: 'service token mismatch' };
      }
    }
    const jwt = headers['cf-access-jwt'] || headers['cf-access-jwt-assertion'];
    if (jwt) {
      try {
        const verified = await this.verifyJwt(jwt);
        if (verified.ok) return { ok: true };
        return { ok: false, reason: verified.reason || 'jwt invalid' };
      } catch (e) {
        return { ok: false, reason: 'jwt verify error: ' + e.message };
      }
    }
    return { ok: false, reason: 'missing jwt' };
  }

  async getCerts() {
    const now = Date.now();
    if (this.certCache.length > 0 && now - this.certCacheAt < this.certTtlMs) {
      return this.certCache;
    }
    let certs = [];
    if (this.teamDomain) {
      try {
        certs = await fetchCertificates(this.teamDomain);
      } catch (e) {
        // fall back to statically configured certs
      }
    }
    if (certs.length === 0) certs = this.staticCerts;
    if (certs.length > 0) {
      this.certCache = certs;
      this.certCacheAt = now;
    }
    return certs;
  }

  async verifyJwt(jwt) {
    const parts = String(jwt).split('.');
    if (parts.length !== 3) return { ok: false, reason: 'jwt malformed' };
    let header;
    let payload;
    try {
      header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
      payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
    } catch (e) {
      return { ok: false, reason: 'jwt decode failed' };
    }
    if (header.alg !== 'RS256') return { ok: false, reason: 'alg not RS256' };
    if (this.aud && !(Array.isArray(payload.aud) ? payload.aud : [payload.aud]).includes(this.aud)) {
      return { ok: false, reason: 'aud mismatch' };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || nowSec >= payload.exp) return { ok: false, reason: 'jwt expired' };
    if (payload.nbf && nowSec < payload.nbf) return { ok: false, reason: 'jwt not yet valid' };
    if (this.teamDomain) {
      const expectedIss = `https://${this.teamDomain}`;
      if (payload.iss && payload.iss !== expectedIss) return { ok: false, reason: 'iss mismatch' };
      if (!payload.iss) return { ok: false, reason: 'iss missing' };
    }
    const certs = await this.getCerts();
    const cert = certs.find((c) => c.kid === header.kid);
    if (!cert || !cert.cert) return { ok: false, reason: 'kid not found in certs' };
    const verify = crypto.createVerify('RSA-SHA256');
    verify.update(`${parts[0]}.${parts[1]}`);
    const ok = verify.verify(cert.cert, base64UrlDecode(parts[2]));
    return ok ? { ok: true } : { ok: false, reason: 'signature mismatch' };
  }
}

function createCfAccessVerifier(config) {
  return new CfAccessVerifier(config);
}

module.exports = { createCfAccessVerifier, CfAccessVerifier, isInternalIp, jwkToPem };
