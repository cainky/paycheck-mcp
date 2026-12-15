"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.liveRpc = exports.RPC_URLS = exports.NEXUS_DEEP_CHECK = exports.NEXUS_ACCEPTS = exports.ALGO = void 0;
exports.clean = clean;
exports.familyOf = familyOf;
exports.validAddress = validAddress;
exports.parseChallenge = parseChallenge;
exports.readCapped = readCapped;
exports.checkEndpoint = checkEndpoint;
exports.algoNet = algoNet;
exports.checkPayee = checkPayee;
/**
 * Check an x402 endpoint, and the address it asks to be paid, BEFORE an agent pays.
 * Runs locally: one unpaid GET (no payment is ever signed or sent), plus optional read-only RPC lookups.
 * Verdict is a heuristic over what the endpoint advertises and public chain facts; it cannot prove delivery.
 */
const hostguard_1 = require("./hostguard");
const node_crypto_1 = require("node:crypto");
const promises_1 = require("node:dns/promises");
const safefetch_1 = require("./safefetch");
const outcome_1 = require("./outcome");
const NOTE = 'Heuristic. One unpaid request and public chain facts: it cannot prove the seller will deliver or who controls the address. No payment was signed or sent.';
// 6-decimal USDC contracts/mints/ASAs we can price without guessing
const USDC = {
    '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 'USDC (Base)',
    '0x036cbd53842c5426634e7929541ec2318f3dcf7e': 'USDC (Base Sepolia)',
    '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'USDC (Ethereum)',
    'epjfwdd5aufqssqem2qn1xzybapc8g4weggkzwytdt1v': 'USDC (Solana)',
    '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 'USDC (Polygon)',
    '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 'USDC (Arbitrum)',
    '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 'USDT (Arbitrum)',
    '0x0b2c639c533813f4aa9d7837caf62653d097ff85': 'USDC (Optimism)',
    'es9vmfrzacermjfrf4h2fyd4kconky11mcce8benwnyb': 'USDT (Solana)',
    '31566704': 'USDC (Algorand)',
    '10458941': 'USDC (Algorand TestNet)',
};
const KNOWN_ASSETS = [
    ['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', 'USDC (Solana devnet)'],
];
for (const [k, v] of KNOWN_ASSETS)
    USDC[k.toLowerCase()] = v;
/** Seller-controlled text reaches the agent's context. Keep only characters that appear in networks, assets, addresses and hosts. */
function clean(v, max = 100) {
    return String(v ?? '').replace(/[^A-Za-z0-9:._\/=+@\-]/g, '?').slice(0, max);
}
function familyOf(network) {
    const n = String(network || '').toLowerCase();
    if (n.startsWith('eip155:') || ['base', 'base-sepolia', 'ethereum', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'sepolia'].includes(n))
        return 'evm';
    if (n.startsWith('solana'))
        return 'solana';
    if (n.startsWith('algorand') || n === 'algorand-mainnet' || n === 'algorand-testnet')
        return 'algorand';
    return 'unknown';
}
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decodeLen(s) {
    let n = 0n;
    for (const ch of s) {
        const i = B58.indexOf(ch);
        if (i < 0)
            return null;
        n = n * 58n + BigInt(i);
    }
    let len = 0;
    while (n > 0n) {
        len++;
        n >>= 8n;
    }
    for (const ch of s) {
        if (ch === '1')
            len++;
        else
            break;
    }
    return len;
}
function b32decode(s) {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0, val = 0;
    const out = [];
    for (const ch of s) {
        const i = A.indexOf(ch);
        if (i < 0)
            return null;
        val = (val << 5) | i;
        bits += 5;
        if (bits >= 8) {
            out.push((val >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}
function validAddress(family, a) {
    if (family === 'evm')
        return /^0x[0-9a-fA-F]{40}$/.test(a);
    if (family === 'solana')
        return a.length >= 32 && a.length <= 44 && b58decodeLen(a) === 32;
    if (family === 'algorand') {
        if (!/^[A-Z2-7]{58}$/.test(a))
            return false;
        const raw = b32decode(a);
        if (!raw || raw.length < 36)
            return false;
        const pub = raw.subarray(0, 32), chk = raw.subarray(32, 36);
        return (0, node_crypto_1.createHash)('sha512-256').update(pub).digest().subarray(28).equals(chk);
    }
    return false;
}
/** Normalise an x402 challenge (v2 PAYMENT-REQUIRED header, or v1/v2 JSON body) into offers. */
const MAX_PAYMENT_REQUIRED_HEADER_BYTES = 16 * 1024;
const MAX_PAYEE_LOOKUPS = 4;
function parseChallenge(headers, bodyText) {
    const get = (k) => headers instanceof Headers ? headers.get(k) : headers[k] ?? headers[k.toLowerCase()] ?? null;
    let doc = null;
    const h = get('payment-required');
    if (typeof h === 'string' && Buffer.byteLength(h, 'utf8') <= MAX_PAYMENT_REQUIRED_HEADER_BYTES) {
        try {
            doc = JSON.parse(Buffer.from(h, 'base64').toString('utf8'));
        }
        catch { /* fall through to body */ }
    }
    if (!doc) {
        try {
            doc = JSON.parse(bodyText);
        }
        catch {
            doc = null;
        }
    }
    if (!doc || !Array.isArray(doc.accepts))
        return { version: null, resource: null, offers: [] };
    const resource = typeof doc.resource === 'string' ? clean(doc.resource, 200) : typeof doc.resource?.url === 'string' ? clean(doc.resource.url, 200) : null;
    const offers = doc.accepts.filter((o) => o && typeof o === 'object').map((o) => {
        const network = typeof o.network === 'string' ? clean(o.network) : null;
        const family = familyOf(network);
        const asset = o.asset != null ? clean(o.asset) : null;
        const amt = o.amount ?? o.maxAmountRequired;
        const amountText = amt == null ? '' : String(amt);
        const amountBaseUnits = /^\d{1,78}$/.test(amountText) && /[1-9]/.test(amountText) ? amountText : null;
        const assetName = asset ? USDC[asset.toLowerCase()] ?? null : null;
        const amountUsd = assetName && amountBaseUnits ? Number(amountBaseUnits) / 1e6 : null;
        const payToRaw = typeof o.payTo === 'string' ? o.payTo.trim().slice(0, 128) : null;
        const payTo = payToRaw === null ? null : clean(payToRaw, 128);
        const assetTransferMethod = typeof o.extra?.assetTransferMethod === 'string' ? clean(o.extra.assetTransferMethod, 40) : undefined;
        return {
            scheme: typeof o.scheme === 'string' ? clean(o.scheme, 32) : null, network, family, asset, assetName, amountBaseUnits, amountUsd, payTo,
            payToValid: payToRaw ? validAddress(family, payToRaw) : null,
            resource: typeof o.resource === 'string' ? clean(o.resource, 200) : resource,
            ...(assetTransferMethod !== undefined ? { assetTransferMethod } : {}),
        };
    });
    return { version: typeof doc.x402Version === 'number' ? doc.x402Version : null, resource, offers };
}
async function readCapped(res, maxBytes) {
    if (!res.body)
        return '';
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        while (size < maxBytes) {
            const { done, value } = await reader.read();
            if (done)
                break;
            const remaining = maxBytes - size;
            const chunk = value.byteLength > remaining ? value.slice(0, remaining) : value;
            chunks.push(chunk);
            size += chunk.byteLength;
            if (chunk.byteLength < value.byteLength || size === maxBytes) {
                await reader.cancel().catch(() => { });
                break;
            }
        }
    }
    finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size).toString('utf8');
}
async function checkEndpoint(url, opts = {}) {
    const findings = [];
    const add = (severity, code, message) => findings.push({ severity, code, message });
    const base = { url, verdict: 'ok', status: null, x402Version: null, latencyMs: null, offers: [], findings, note: NOTE };
    const finish = () => {
        base.verdict = findings.some((f) => f.severity === 'block') ? 'do_not_pay' : findings.some((f) => f.severity === 'caution') ? 'caution' : 'ok';
        if (base.verdict === 'caution') {
            const p = base.offers.find((o) => o.usable !== false && o.payTo && o.payToValid === true)?.payTo;
            const n = (0, outcome_1.nextPaidCheck)(p);
            if (n)
                base.nextPaidCheck = n;
        }
        return base;
    };
    let u;
    try {
        u = new URL(url);
    }
    catch {
        add('block', 'bad_url', 'not a valid URL');
        return finish();
    }
    if (u.username || u.password) {
        add('block', 'url_credentials', 'URL credentials are not allowed; use a credential-free endpoint URL');
        return finish();
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
        add('block', 'bad_scheme', `unsupported scheme ${clean(u.protocol, 20)}`);
        return finish();
    }
    if (!opts.allowLocal && (0, hostguard_1.privateHost)(u.hostname)) {
        add('block', 'private_host', 'refusing to probe a local or private address');
        return finish();
    }
    const timeoutMs = typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 8000;
    if (!opts.allowLocal) {
        // a public-looking name can still point at a private address: resolve first and refuse if any answer is private
        try {
            let timer;
            const resolution = opts.resolveHost ? opts.resolveHost(u.hostname) : (0, promises_1.lookup)(u.hostname, { all: true }).then((rows) => rows.map((a) => a.address));
            const addrs = await Promise.race([
                resolution,
                new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(Object.assign(new Error('DNS preflight timed out'), { code: 'EDNSLOOKUPTIMEOUT' })), timeoutMs);
                }),
            ]).finally(() => { if (timer)
                clearTimeout(timer); });
            if (addrs.some((a) => (0, hostguard_1.privateHost)(a))) {
                add('block', 'private_host', `${clean(u.hostname, 80)} resolves to a local or private address`);
                return finish();
            }
        }
        catch (e) {
            if (e?.code === 'EDNSLOOKUPTIMEOUT') {
                add('block', 'dns_timeout', 'hostname lookup did not finish within the request timeout');
                return finish();
            }
            /* unresolvable names fail at fetch with a clear message */
        }
    }
    if (u.protocol === 'http:' && !(0, hostguard_1.privateHost)(u.hostname))
        add('caution', 'plain_http', 'endpoint is plain http: the challenge and result can be altered in transit');
    // unless local probing is allowed, connect through a guard that checks the address the socket really uses (no rebinding window)
    const f = opts.fetchImpl ?? (opts.allowLocal ? fetch : ((i, init) => (0, safefetch_1.safeFetch)(String(i), init)));
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const t0 = Date.now();
    let res;
    let text = '';
    try {
        res = await f(url, { method: 'GET', redirect: 'manual', signal: ac.signal, headers: { accept: 'application/json', 'user-agent': 'paycheck/0.6 (unpaid probe)' } });
        text = await readCapped(res, 65536);
    }
    catch (e) {
        clearTimeout(timer);
        add('block', ac.signal.aborted ? 'timeout' : 'unreachable', ac.signal.aborted ? 'no answer within the timeout' : `request failed: ${clean(e?.message || e, 100)}`);
        return finish();
    }
    clearTimeout(timer);
    base.latencyMs = Date.now() - t0;
    base.status = res.status;
    // POST probes can trigger application side effects on non-compliant endpoints, so only callers that explicitly
    // requested POST may opt in. A real x402 seller answers 402 before running its handler.
    const getHadChallenge = res.status === 402 && parseChallenge(res.headers, text).offers.length > 0;
    if (opts.probePost && !getHadChallenge && [400, 402, 403, 404, 405, 415, 422].includes(res.status)) {
        const postBody = opts.probePostBody ?? '{}';
        if (Buffer.byteLength(postBody, 'utf8') <= 65_536) {
            const ac2 = new AbortController();
            const timer2 = setTimeout(() => ac2.abort(), timeoutMs);
            const t2 = Date.now();
            try {
                const r2 = await f(url, { method: 'POST', redirect: 'manual', signal: ac2.signal, body: postBody, headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'paycheck/0.6 (unpaid probe)' } });
                const t2body = await readCapped(r2, 65536);
                if (r2.status === 402 && parseChallenge(r2.headers, t2body).offers.length > 0) {
                    res = r2;
                    text = t2body;
                    base.status = 402;
                    base.latencyMs = Date.now() - t2;
                    add('info', 'probed_with_post', 'GET did not show a price, so one unpaid POST probe was sent; it answered with a payment challenge. Call this endpoint with POST.');
                }
            }
            catch { /* keep the GET result */ }
            finally {
                clearTimeout(timer2);
            }
        }
        else {
            add('caution', 'post_probe_too_large', 'the caller-supplied POST probe body exceeds 64 KiB and was not sent');
        }
    }
    if (res.status >= 300 && res.status < 400) {
        add('caution', 'redirect', `endpoint redirects (${res.status}) to ${clean(res.headers.get('location') ?? 'unknown', 120)}: probe the final URL instead; a payment goes to whoever answers there`);
        return finish();
    }
    if (res.status !== 402) {
        if (res.status === 200)
            add('caution', 'no_paywall', 'answered 200 without asking for payment: it is free right now, do not pay');
        else if (res.status === 405)
            add('caution', 'method', '405: this route may need POST; a GET probe cannot see its price');
        else
            add('caution', 'not_402', `answered ${res.status}, not 402: it is not asking for payment on a plain GET`);
        return finish();
    }
    const ch = parseChallenge(res.headers, text);
    base.x402Version = ch.version;
    base.offers = ch.offers;
    if (!ch.offers.length) {
        add('block', 'unparseable_challenge', '402 without a readable x402 challenge (no accepts list in the PAYMENT-REQUIRED header or body)');
        return finish();
    }
    const max = opts.maxPriceUsd ?? 1;
    // Sellers list many chains and an agent pays on one. An offer is usable when its address is valid for its chain,
    // the amount is a whole number and the asset is a recognised stablecoin. Defects on other offers are notes, not stops.
    const isUsable = (o) => !!o.payTo && o.payToValid === true && !!o.amountBaseUnits
        && /^\d{1,78}$/.test(o.amountBaseUnits) && /[1-9]/.test(o.amountBaseUnits)
        && !!o.assetName && (!o.scheme || o.scheme === 'exact');
    const usable = ch.offers.filter(isUsable);
    for (const o of ch.offers)
        o.usable = isUsable(o);
    const sev = (s) => (usable.length ? 'info' : s);
    const avoid = usable.length ? 'avoid this offer: ' : '';
    const payees = new Set();
    for (const o of ch.offers) {
        const tag = `${o.network ?? '?'}`;
        if (o.scheme && o.scheme !== 'exact')
            add(sev('caution'), 'scheme', `${tag}: ${avoid}scheme "${o.scheme}" is not "exact"; check your wallet supports it`);
        if (!o.payTo)
            add(sev('block'), 'no_payto', `${tag}: ${avoid}no payTo address`);
        else {
            payees.add(o.payTo);
            if (o.family === 'unknown')
                add(sev('caution'), 'unknown_network', `${tag}: network not recognised, address not validated`);
            else if (o.payToValid === false)
                add(sev('block'), 'bad_payto', `${tag}: ${avoid}payTo ${o.payTo} is not a valid ${o.family} address, a payment would be lost`);
        }
        if (!o.amountBaseUnits)
            add(sev('block'), 'bad_amount', `${tag}: ${avoid}amount missing or not a whole number of base units`);
        else if (!o.assetName)
            add(sev('caution'), 'unknown_asset', `${tag}: asset ${o.asset} is not a recognised stablecoin; the dollar price cannot be checked`);
        if (o.resource) {
            try {
                if (new URL(o.resource).host !== u.host)
                    add('caution', 'resource_host', `${tag}: challenge is for ${clean(new URL(o.resource).host, 80)}, not ${clean(u.host, 80)}`);
            }
            catch { /* ignore */ }
        }
    }
    const cheapest = usable.reduce((m, o) => (o.amountUsd !== null && (m === null || o.amountUsd < m) ? o.amountUsd : m), null);
    if (cheapest !== null && cheapest > max)
        add('caution', 'price', `cheapest usable offer asks $${cheapest}, above your limit of $${max}`);
    if (payees.size > 1 && new Set(ch.offers.map((o) => o.family)).size === 1)
        add('caution', 'many_payees', 'several different payTo addresses on the same chain family');
    if (opts.expectedPayTo) {
        const want = opts.expectedPayTo;
        const hit = ch.offers.some((o) => o.payTo && (o.family === 'evm' ? o.payTo.toLowerCase() === want.toLowerCase() : o.payTo === want));
        if (!hit)
            add('block', 'payto_mismatch', `payTo does not match the address you expected (${clean(want, 128)}): do not pay`);
    }
    if (base.latencyMs > 5000)
        add('caution', 'slow', `challenge took ${base.latencyMs}ms`);
    if (opts.rpc) {
        const checkedPayees = new Map();
        const skippedPayees = new Set();
        let lookupCount = 0;
        for (const o of ch.offers) {
            if (!o.payTo || o.payToValid !== true)
                continue;
            const network = o.network ?? '';
            const networkKey = network.toLowerCase();
            const rpcUrl = o.family === 'algorand' ? algoNet(network)?.idx : exports.RPC_URLS[networkKey];
            const payTo = o.family === 'evm' ? o.payTo.toLowerCase() : o.payTo;
            const key = `${o.family}:${rpcUrl ?? networkKey}:${payTo}`;
            let checked = checkedPayees.get(key);
            if (!checked) {
                if (rpcUrl && lookupCount >= MAX_PAYEE_LOOKUPS) {
                    skippedPayees.add(key);
                    continue;
                }
                if (rpcUrl)
                    lookupCount++;
                try {
                    checked = { report: await checkPayee(o.family, o.network ?? '', o.payTo, opts.rpc) };
                }
                catch (e) {
                    checked = { error: e?.message || String(e) };
                }
                checkedPayees.set(key, checked);
            }
            if (checked.error !== undefined) {
                add('info', 'payee_lookup_failed', `${clean(o.network)}: payee lookup failed (${String(checked.error).replace(/[^A-Za-z0-9:._\/=+@\- ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)})`);
                continue;
            }
            for (const x of checked.report.findings) {
                // with several usable offers a bad payee on one is a reason to pick another, not to stop
                const sv = x.severity === 'block' && usable.length > 1 ? 'caution' : x.severity;
                findings.push({ ...x, severity: sv, message: `${clean(o.network)}: ${sv !== x.severity ? 'avoid this offer: ' : ''}${x.message}` });
            }
        }
        if (skippedPayees.size)
            add('caution', 'payee_lookup_limit', `on-chain checks were limited to ${MAX_PAYEE_LOOKUPS} unique payees; ${skippedPayees.size} additional payees received format checks only`);
    }
    if (!findings.length)
        add('info', 'clean', 'challenge is well formed, address valid, price within limit');
    return finish();
}
// Algorand: public indexer (algonode, no key). CAIP-2 references are the first 32 chars of the genesis hash.
exports.ALGO = {
    mainnet: { idx: 'https://mainnet-idx.algonode.cloud', usdc: '31566704' },
    testnet: { idx: 'https://testnet-idx.algonode.cloud', usdc: '10458941' },
};
function algoNet(network) {
    if (['algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73k', 'algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=', 'algorand-mainnet', 'algorand'].includes(network))
        return exports.ALGO.mainnet;
    if (['algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe', 'algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=', 'algorand-testnet'].includes(network))
        return exports.ALGO.testnet;
    return null;
}
/** Flip a chain to true once the Nexus shop really takes USDC on it (a settled test payment has run). Until then no pointer is shown for that chain. */
exports.NEXUS_ACCEPTS = { base: false, solana: false };
const nexusPointer = (what, chain) => `Deeper ${chain} check (${what}) is sold as a paid x402 endpoint by Nexus: GET https://nexus.websystems.co/v1/pay-safety?address=<address> (2 cents USDC on ${chain}, https://nexus.websystems.co/agents.html).`;
exports.NEXUS_DEEP_CHECK = 'Deeper Algorand check (account age, recent activity, issuer powers) is sold as a paid x402 endpoint by Nexus: GET https://nexus.websystems.co/v1/pay-safety?address=<address> (2 cents USDC on Algorand, https://nexus.websystems.co/agents.html).';
exports.RPC_URLS = {
    'eip155:8453': 'https://mainnet.base.org', base: 'https://mainnet.base.org',
    'eip155:84532': 'https://sepolia.base.org', 'base-sepolia': 'https://sepolia.base.org',
    'solana:5eykt4usfv8p8njdtrepy1vzqkqzkvdp': 'https://api.mainnet-beta.solana.com', solana: 'https://api.mainnet-beta.solana.com',
    'solana:etwtrabzayq6imfeykouru166vu2xqa1': 'https://api.devnet.solana.com',
};
const liveRpc = (fetchImpl = ((url, init) => (0, safefetch_1.safeFetch)(String(url), init))) => ({
    post: async (url, body) => {
        const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(8000) });
        if (!r.ok)
            throw new Error(`rpc ${r.status}`);
        return JSON.parse(await readCapped(r, 1_000_000));
    },
    get: async (url) => {
        const r = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
        if (r.status === 404)
            return null;
        if (!r.ok)
            throw new Error(`rpc ${r.status}`);
        return JSON.parse(await readCapped(r, 1_000_000));
    },
});
exports.liveRpc = liveRpc;
const deepCheck = (address, chain, adds) => ({
    method: 'GET', url: `https://nexus.websystems.co/v1/pay-safety?address=${encodeURIComponent(address)}`, priceUsd: 0.02, payOn: `USDC on ${chain} (x402)`, adds,
    when: 'Optional. Worth it before a larger payment to an address you have not paid before, if your spending limit allows 2 cents. paycheck does not pay for you.',
});
/** Read-only facts about an address on the chain the endpoint wants paying. */
async function checkPayee(family, network, address, rpc) {
    const findings = [];
    const facts = {};
    let deep;
    const rep = (valid) => ({
        address, network, family, valid, facts, findings, note: NOTE, ...(deep ? { deepCheck: deep } : {}),
        verdict: findings.some((f) => f.severity === 'block') ? 'do_not_pay' : findings.some((f) => f.severity === 'caution') ? 'caution' : 'ok',
    });
    if (family === 'unknown') {
        findings.push({ severity: 'caution', code: 'unknown_network', message: 'network not recognised: cannot check this address' });
        return rep(false);
    }
    if (!validAddress(family, address)) {
        findings.push({ severity: 'block', code: 'bad_address', message: `not a valid ${family} address` });
        return rep(false);
    }
    if (!rpc) {
        findings.push({ severity: 'info', code: 'format_only', message: 'address format is valid; no chain lookup was made' });
        return rep(true);
    }
    const url = exports.RPC_URLS[network.toLowerCase()];
    if (family === 'evm') {
        if (!url) {
            findings.push({ severity: 'info', code: 'no_rpc', message: 'no public RPC configured for this network: format checked only' });
            return rep(true);
        }
        const call = (method, params) => rpc.post(url, { jsonrpc: '2.0', id: 1, method, params }).then((r) => r.result);
        const [code, nonce] = await Promise.all([call('eth_getCode', [address, 'latest']), call('eth_getTransactionCount', [address, 'latest'])]);
        facts.isContract = typeof code === 'string' && code !== '0x';
        facts.txSent = parseInt(String(nonce), 16);
        if (facts.isContract)
            findings.push({ severity: 'info', code: 'contract', message: 'payee is a contract (smart wallet or splitter): fine if the seller says so' });
        else if (facts.txSent === 0)
            findings.push({ severity: 'caution', code: 'never_sent', message: 'payee address has never sent a transaction (new or receive-only address)' });
        if (exports.NEXUS_ACCEPTS.base) {
            findings.push({ severity: 'info', code: 'deeper_check', message: nexusPointer('USDC blacklist, contract or wallet, activity', 'Base') });
            deep = deepCheck(address, 'Base', 'USDC blacklist, contract or wallet, activity');
        }
    }
    else if (family === 'solana') {
        if (!url) {
            findings.push({ severity: 'info', code: 'no_rpc', message: 'no public RPC configured for this network: format checked only' });
            return rep(true);
        }
        const r = await rpc.post(url, { jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [address, { encoding: 'base64' }] });
        facts.exists = !!r?.result?.value;
        if (!facts.exists)
            findings.push({ severity: 'caution', code: 'unfunded', message: 'payee wallet has no on-chain account yet (never funded)' });
        if (exports.NEXUS_ACCEPTS.solana) {
            findings.push({ severity: 'info', code: 'deeper_check', message: nexusPointer('USDC account and frozen state', 'Solana') });
            deep = deepCheck(address, 'Solana', 'USDC account and frozen state');
        }
    }
    else {
        const net = algoNet(network);
        if (!net || !rpc.get) {
            findings.push({ severity: 'info', code: 'format_only', message: 'Algorand address valid; network not recognised, no chain lookup made' });
        }
        else {
            const r = await rpc.get(`${net.idx}/v2/accounts/${address}`);
            const a = r?.account;
            if (!a) {
                facts.exists = false;
                findings.push({ severity: 'block', code: 'unfunded', message: 'Algorand account has never been funded: it cannot hold USDC, so a payment would fail' });
            }
            else {
                const h = (a.assets || []).find((x) => String(x['asset-id']) === net.usdc);
                facts.optedInUsdc = !!h;
                facts.rekeyed = !!a['auth-addr'];
                if (!h)
                    findings.push({ severity: 'block', code: 'not_opted_in', message: 'address has not opted in to USDC: a transfer would fail' });
                else if (h['is-frozen'])
                    findings.push({ severity: 'block', code: 'frozen', message: 'USDC is frozen for this address: a transfer would fail' });
                if (a['auth-addr'])
                    findings.push({ severity: 'caution', code: 'rekeyed', message: 'account is rekeyed: spending is controlled by a different address' });
            }
            findings.push({ severity: 'info', code: 'deeper_check', message: exports.NEXUS_DEEP_CHECK });
            if (net.usdc === '31566704')
                deep = deepCheck(address, 'Algorand', 'account age, recent activity, rekey, and the USDC issuer freeze and clawback powers');
        }
    }
    if (!findings.some((f) => f.severity !== 'info'))
        findings.unshift({ severity: 'info', code: 'clean', message: 'no red flags in the facts checked' });
    return rep(true);
}
