// Trusted HTTPS on the local network, so phones get tilt controls with no certificate warning.
//
// With a domain whose DNS is at deSEC (https://desec.io), this:
//   1. gets a free Let's Encrypt wildcard certificate for *.<domain> (DNS-01 challenge through the deSEC API),
//      and renews it when it has less than 30 days left;
//   2. for the server's LAN address, creates a name like 192-168-1-109.<domain> pointing at it.
// Phones then open https://192-168-1-109.<domain>:8443/ and the browser trusts it. The game traffic stays on the
// local network: only the DNS lookup and the certificate renewal use the internet.
//
// Settings (environment):
//   TNESH_DOMAIN       the domain, e.g. tnesh.example.com  (or TNESH_DOMAIN_FILE: a file holding it)
//   DESEC_TOKEN        a deSEC API token for that domain    (or DESEC_TOKEN_FILE: a file holding it)
//   TLS_DIR            where the certificate and keys are kept (default ./certs-domain)
//   ACME_STAGING=1     use Let's Encrypt's test server (certificates browsers don't trust; for testing)
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';
import net from 'node:net';
import acme from 'acme-client';

// Node 18 tries IPv6 first and, where IPv6 is broken (common on phones and home Wi-Fi), a connection can hang forever.
// Prefer IPv4, race both families where supported, and never wait more than 30 s for an answer.
try { dns.setDefaultResultOrder('ipv4first'); } catch {}
try { net.setDefaultAutoSelectFamily?.(true); } catch {}
acme.axios.defaults.timeout = 30000;

const DESEC = 'https://desec.io/api/v1';
const TTL = 3600; // deSEC's minimum
const RENEW_DAYS = 30;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readSetting = (name) => {
  if (process.env[name]) return process.env[name].trim();
  const f = process.env[name + '_FILE'];
  if (f) try { return fs.readFileSync(f, 'utf8').trim(); } catch {}
  return '';
};
const isPrivateIPv4 = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d+\.\d+(\.\d+)?$/.test(ip || '');

export function domainTls({ dir, onCert, log = console.log }) {
  dir ||= process.env.TLS_DIR || path.resolve('certs-domain');
  fs.mkdirSync(dir, { recursive: true });
  const file = n => path.join(dir, n);
  const state = { status: 'off', message: 'Not set up', cert: null, key: null, domain: '', hosts: {} };
  try { state.hosts = JSON.parse(fs.readFileSync(file('hosts.json'), 'utf8')); } catch {}
  let busy = false;

  const settings = () => ({ domain: readSetting('TNESH_DOMAIN').toLowerCase().replace(/^\*\.|\.$/g, ''), token: readSetting('DESEC_TOKEN') });

  async function desec(method, url, token, body) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const res = await fetch(DESEC + url, { method, headers: { Authorization: `Token ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
      if (res.status === 429) { await sleep((+res.headers.get('retry-after') || 5) * 1000 + 500); continue; } // rate limited
      if (!res.ok) throw new Error(`deSEC ${method} ${url}: ${res.status} ${(await res.text()).slice(0, 300)}`);
      return res.status === 204 ? null : res.json();
    }
    throw new Error('deSEC keeps rate-limiting; try again later');
  }
  const setRecords = (s, subname, type, records) =>
    desec('PATCH', `/domains/${s.domain}/rrsets/`, s.token, [{ subname, type, ttl: TTL, records }]);

  // deSEC has two name server groups that update separately; a phone's DNS or Let's Encrypt may ask either one,
  // and a "no such name" answer can be cached for an hour, so wait until both have a new record
  async function seenOnAll(name, type, matches) {
    const servers = [];
    for (const ns of ['ns1.desec.io', 'ns2.desec.org'])
      try { const r = new dns.promises.Resolver({ timeout: 3000, tries: 1 }); r.setServers([(await dns.promises.lookup(ns, { family: 4 })).address]); servers.push(r); } catch {}
    if (!servers.length) { await sleep(120000); return; } // can't ask them directly: give it time
    for (let i = 0; i < 120; i++) { // up to 10 minutes (ns2 has lagged ~5 minutes)
      let all = true;
      for (const r of servers) {
        try { if (!matches(await r.resolve(name, type))) all = false; } catch { all = false; }
      }
      if (all) return;
      await sleep(5000);
    }
  }
  const waitForTxt = async (name, value) => {
    await seenOnAll(name, 'TXT', recs => recs.some(parts => parts.join('') === value));
    await sleep(20000); // margin for deSEC's other locations, which Let's Encrypt also checks from
  };

  function loadCert(domain) {
    try {
      const meta = JSON.parse(fs.readFileSync(file('cert.json'), 'utf8'));
      if (meta.domain !== domain || !!meta.staging !== !!process.env.ACME_STAGING) return false;
      const cert = fs.readFileSync(file('cert.pem')), key = fs.readFileSync(file('key.pem'));
      const info = acme.crypto.readCertificateInfo(cert);
      state.cert = cert; state.key = key; state.notAfter = info.notAfter; state.domain = domain;
      return true;
    } catch { return false; }
  }

  // each step names itself in the status (with a running seconds count) and gives up after a while, so a stuck step shows which one
  const step = msg => { state.message = msg; state.stepAt = Date.now(); log(`  [https] ${msg}`); };
  const within = (secs, what, p) => Promise.race([p, sleep(secs * 1000).then(() => { throw new Error(`${what} took over ${secs} s`); })]);

  async function issue(s) {
    step('Checking deSEC token…');
    await desec('GET', `/domains/${s.domain}/`, s.token); // fails fast with a clear message if the token or domain is wrong

    step('Making keys…');
    let accountKey;
    try { accountKey = fs.readFileSync(file('account.key')); }
    catch { accountKey = await within(60, 'Making the account key', acme.crypto.createPrivateEcdsaKey()); fs.writeFileSync(file('account.key'), accountKey, { mode: 0o600 }); }
    const certKey = await within(60, 'Making the certificate key', acme.crypto.createPrivateEcdsaKey());
    step('Making the certificate request…');
    const [, csr] = await within(60, 'Making the certificate request', acme.crypto.createCsr({ commonName: `*.${s.domain}`, altNames: [`*.${s.domain}`] }, certKey));

    const client = new acme.Client({ directoryUrl: process.env.ACME_STAGING ? acme.directory.letsencrypt.staging : acme.directory.letsencrypt.production, accountKey });
    step('Registering with Let\'s Encrypt…');
    await within(90, 'Registering with Let\'s Encrypt', client.createAccount({ termsOfServiceAgreed: true }));
    step('Ordering the certificate…');
    const order = await within(90, 'Ordering the certificate', client.createOrder({ identifiers: [{ type: 'dns', value: `*.${s.domain}` }] }));
    const t0 = Date.now();
    try {
      for (const authz of await within(90, 'Getting the challenge', client.getAuthorizations(order))) {
        if (authz.status === 'valid') continue; // proven recently, no challenge needed
        const challenge = authz.challenges.find(c => c.type === 'dns-01');
        if (!challenge) throw new Error('Let\'s Encrypt offered no DNS challenge');
        const value = await client.getChallengeKeyAuthorization(challenge);
        step(`Setting the DNS challenge for ${s.domain}…`);
        await setRecords(s, '_acme-challenge', 'TXT', [`"${value}"`]);
        step('Waiting for the DNS challenge to go live (up to a few minutes)…');
        await waitForTxt(`_acme-challenge.${s.domain}`, value);
        step('Let\'s Encrypt is checking the DNS challenge…');
        await within(90, 'Asking Let\'s Encrypt to check', client.completeChallenge(challenge));
        await within(300, 'Let\'s Encrypt checking the DNS challenge', client.waitForValidStatus(challenge));
      }
      step('Collecting the certificate…');
      const done = await within(180, 'Finalizing the order', client.finalizeOrder(order, csr));
      const cert = await within(90, 'Downloading the certificate', client.getCertificate(done));
      log(`  [https] certificate issued in ${Math.round((Date.now() - t0) / 1000)} s`);
      fs.writeFileSync(file('key.pem'), certKey, { mode: 0o600 });
      fs.writeFileSync(file('cert.pem'), cert);
      fs.writeFileSync(file('cert.json'), JSON.stringify({ domain: s.domain, staging: !!process.env.ACME_STAGING, issued: new Date().toISOString() }));
    } finally {
      await setRecords(s, '_acme-challenge', 'TXT', []).catch(() => {}); // tidy up the challenge record
    }
  }


  // get or renew the certificate if needed; safe to call often
  async function check() {
    if (busy) return;
    busy = true;
    try {
      const s = settings();
      if (!s.domain || !s.token) {
        if (!state.cert && s.domain && loadCert(s.domain)) { state.status = 'ready'; state.message = `Trusted certificate for *.${s.domain}`; onCert(state); }
        else if (!state.cert) { state.status = 'off'; state.message = s.domain ? 'Needs a deSEC token' : 'Not set up'; }
        return;
      }
      if (state.domain !== s.domain) { state.cert = null; state.hosts = {}; }
      if (!state.cert && loadCert(s.domain)) onCert(state);
      const daysLeft = state.cert ? (state.notAfter - Date.now()) / 864e5 : -1;
      if (daysLeft > RENEW_DAYS) { state.status = 'ready'; state.message = `Trusted certificate for *.${s.domain}, valid ${Math.floor(daysLeft)} more days`; return; }
      state.status = state.cert ? 'ready' : 'working';
      step(state.cert ? 'Renewing the certificate…' : `Getting a certificate for *.${s.domain}…`);
      await within(20 * 60, 'Getting the certificate', issue(s));
      loadCert(s.domain);
      state.status = 'ready';
      state.message = `Trusted certificate for *.${s.domain}`;
      log(`  [https] got a trusted certificate for *.${s.domain}`);
      onCert(state);
    } catch (e) {
      state.status = state.cert ? 'ready' : 'error';
      state.message = (state.cert ? 'Renewal failed, will retry: ' : 'Failed, will retry: ') + (e.message || e);
      log(`  [https] ${e.stack || e}`);
    } finally { busy = false; }
  }

  // the name for a LAN address, once its DNS record exists (creates it in the background the first time)
  const pending = new Set();
  function hostFor(ip) {
    if (state.status !== 'ready' || !state.cert || !isPrivateIPv4(ip)) return null;
    const name = `${ip.replace(/\./g, '-')}.${state.domain}`;
    if (state.hosts[name]) return name;
    const s = settings();
    if (s.token && !pending.has(name)) {
      pending.add(name);
      setRecords(s, ip.replace(/\./g, '-'), 'A', [ip])
        .then(() => seenOnAll(name, 'A', recs => recs.includes(ip))) // only hand out the name once every deSEC server knows it
        .then(() => { state.hosts[name] = Date.now(); fs.writeFileSync(file('hosts.json'), JSON.stringify(state.hosts)); log(`  [https] ${name} now points to ${ip}`); })
        .catch(e => log(`  [https] couldn't create ${name}: ${e.message}`))
        .finally(() => pending.delete(name));
    }
    return null;
  }

  check();
  setInterval(check, state.cert ? 6 * 3600e3 : 5 * 60e3).unref?.(); // retries every 5 minutes, renews from 30 days left
  setInterval(() => { if (state.status !== 'ready') check(); }, 60e3).unref?.(); // picks up a newly saved token quickly
  const info = () => ({ status: state.status, message: state.message + (state.status === 'working' && state.stepAt ? ` (${Math.round((Date.now() - state.stepAt) / 1000)} s)` : '') });
  return { state, hostFor, check, info };
}
