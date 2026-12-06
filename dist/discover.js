"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WISH_URL = void 0;
exports.findPaidApi = findPaidApi;
/**
 * Find a paid API for a job, then vet the best candidates live before the agent spends anything.
 * Candidate list: the free public nohumans.directory search. Vetting: our own unpaid probe of each endpoint.
 * Directory text is third-party, so every string is cleaned and length-capped before it reaches the agent.
 */
const check_1 = require("./check");
exports.WISH_URL = 'https://www.websystems.co/api/agents/wish';
const NOTE = 'Candidates come from the free nohumans.directory search; each one was also probed live now with no payment. "ok" and paid_verified lower the risk, they do not guarantee delivery. Ranked: ok before caution, paid_verified first, then cheaper.';
const text = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[<>`]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
async function findPaidApi(q, deps = {}) {
    const f = deps.fetchImpl ?? fetch;
    const check = deps.check ?? check_1.checkEndpoint;
    const limit = Math.min(Math.max(q.limit ?? 5, 1), 8);
    const wantChain = q.chain ? q.chain.toLowerCase() : null;
    const url = `https://api.nohumans.directory/v1/discover?q=${encodeURIComponent(q.query.slice(0, 120))}&limit=${wantChain ? 25 : 12}`;
    const r = await f(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok)
        throw new Error(`directory search failed (${r.status})`);
    const body = await r.json();
    let rows = Array.isArray(body?.results) ? body.results : [];
    rows = rows.filter((x) => typeof x?.endpoint_url === 'string' && x.status !== 'delisted').map((x) => ({ ...x, chains: Array.isArray(x.chains) ? x.chains : [] })); // third-party shapes: one odd row must not sink the search
    // the directory lists chains both as names ("base") and as CAIP-2 ids ("eip155:8453"): match either spelling
    const ALIAS = { base: ['eip155:8453'], 'base-sepolia': ['eip155:84532'], ethereum: ['eip155:1'], polygon: ['eip155:137'], arbitrum: ['eip155:42161'], optimism: ['eip155:10'], solana: ['solana:'], algorand: ['algorand:'] };
    if (wantChain) {
        const names = [wantChain, ...(ALIAS[wantChain] || [])];
        rows = rows.filter((x) => x.chains.map((c) => String(c).toLowerCase()).some((c) => names.some((n) => (n.endsWith(':') ? c.startsWith(n) : c === n))));
    }
    if (typeof q.maxPriceUsd === 'number')
        rows = rows.filter((x) => typeof x.price_amount !== 'number' || x.price_amount <= q.maxPriceUsd);
    rows = rows.slice(0, 8);
    const vetted = await Promise.all(rows.map(async (x) => {
        const rep = await check(x.endpoint_url, { maxPriceUsd: q.maxPriceUsd ?? 1, ...deps.checkOpts }).catch(() => null);
        if (!rep)
            return { name: text(x.name, 80), summary: '', url: (0, check_1.clean)(x.endpoint_url, 300), priceUsd: null, chains: [], directory: { status: '', paidVerified: false, lastPurchaseDelivered: null, probes: null }, live: { verdict: 'do_not_pay', status: null, usableOffers: [], findings: ['probe failed'] } };
        return {
            name: text(x.name, 80), summary: text(x.description, 200), url: (0, check_1.clean)(x.endpoint_url, 300),
            priceUsd: typeof x.price_amount === 'number' ? x.price_amount : null, chains: (x.chains || []).slice(0, 6).map((c) => (0, check_1.clean)(c, 30)),
            directory: { status: text(x.status, 20), paidVerified: x.paid_verified === true, lastPurchaseDelivered: typeof x.latest_purchase_delivered === 'boolean' ? x.latest_purchase_delivered : null, probes: typeof x.probe_count === 'number' ? x.probe_count : null },
            live: {
                verdict: rep.verdict, status: rep.status,
                usableOffers: rep.offers.filter((o) => o.usable).map((o) => `${o.network} $${o.amountUsd}`).slice(0, 6),
                findings: rep.findings.filter((fi) => fi.severity !== 'info').map((fi) => fi.message).slice(0, 4),
            },
        };
    }));
    const rank = (c) => (c.live.verdict === 'ok' ? 0 : c.live.verdict === 'caution' ? 1 : 2) * 10 + (c.directory.paidVerified && c.directory.lastPurchaseDelivered !== false ? 0 : 5);
    vetted.sort((a, b) => rank(a) - rank(b) || (a.priceUsd ?? 9) - (b.priceUsd ?? 9));
    const results = vetted.filter((c) => c.live.verdict !== 'do_not_pay').slice(0, limit);
    const out = { query: text(q.query, 120), chain: wantChain, source: 'api.nohumans.directory/v1/discover', found: rows.length, checked: vetted.length, results, note: NOTE };
    if (!results.some((c) => c.live.verdict === 'ok'))
        out.noGoodMatch = {
            message: 'No paid API passed the live check for this job.',
            wishUrl: exports.WISH_URL,
            how: 'If your user agrees, POST JSON {"wish": "<the task in plain words>", "budget": "<optional>"} to wishUrl. Free, no key; a person reads it and may build it. Ask the user first: it sends the task text to websystems.co.',
        };
    return out;
}
