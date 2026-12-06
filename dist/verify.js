"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ledgerPath = void 0;
exports.verifyPayment = verifyPayment;
exports.logPayment = logPayment;
exports.spendReport = spendReport;
/**
 * After a payment: did the money actually move to the address the seller asked for, and a local spend ledger.
 * Read-only chain lookups through public RPC; the ledger is a local file.
 */
const promises_1 = require("node:fs/promises");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const outcome_1 = require("./outcome");
const check_1 = require("./check");
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const USDC_EVM = new Set([
    '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', '0x036cbd53842c5426634e7929541ec2318f3dcf7e', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', '0xaf88d065e77c8cc2239327c5edb3a432268e5831', '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
]);
const USDC_SOL = new Set(['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU']);
const NOTE = 'Read-only chain lookup. "settled" means a confirmed USDC transfer to that address of at least that amount is in the transaction; it does not prove the seller delivered the goods.';
async function verifyPayment(inp, rpc) {
    const network = (0, check_1.clean)(inp.network);
    const txHash = (0, check_1.clean)(inp.txHash, 128);
    const findings = [];
    const facts = {};
    const done = (verdict) => ({ network, txHash, verdict, facts, findings, note: NOTE });
    const fam = (0, check_1.familyOf)(network);
    if (fam !== 'evm' && fam !== 'solana' && fam !== 'algorand') {
        findings.push({ severity: 'info', code: 'unsupported', message: 'only EVM chains, Solana and Algorand can be verified here' });
        return done('unsupported');
    }
    if (!(0, check_1.validAddress)(fam, inp.payTo)) {
        findings.push({ severity: 'block', code: 'bad_payto', message: 'payTo is not a valid address for this chain' });
        return done('invalid');
    }
    const url = fam === 'algorand' ? 'algorand' : check_1.RPC_URLS[network.toLowerCase()];
    if (!url) {
        findings.push({ severity: 'info', code: 'no_rpc', message: 'no public RPC configured for this network' });
        return done('unsupported');
    }
    const min = typeof inp.minAmountUsd === 'number' ? inp.minAmountUsd : 0;
    if (fam === 'evm') {
        if (!/^0x[0-9a-fA-F]{64}$/.test(inp.txHash)) {
            findings.push({ severity: 'block', code: 'bad_tx', message: 'not a 0x transaction hash (66 characters)' });
            return done('invalid');
        }
        const call = (method, params) => rpc.post(url, { jsonrpc: '2.0', id: 1, method, params }).then((r) => r.result);
        const [rc, head] = await Promise.all([call('eth_getTransactionReceipt', [inp.txHash]), call('eth_blockNumber', [])]);
        if (!rc) {
            findings.push({ severity: 'caution', code: 'not_found', message: 'transaction not found on this network (not mined yet, or wrong network)' });
            return done('not_found');
        }
        const bn = parseInt(rc.blockNumber, 16);
        facts.blockNumber = bn;
        facts.confirmations = Math.max(0, parseInt(head, 16) - bn);
        if (rc.status !== '0x1') {
            findings.push({ severity: 'block', code: 'reverted', message: 'transaction was mined but failed: no money moved' });
            return done('failed');
        }
        const want = inp.payTo.toLowerCase().replace(/^0x/, '');
        let best = 0;
        let seen = 0;
        for (const l of rc.logs || []) {
            if (!USDC_EVM.has(String(l.address).toLowerCase()) || l.topics?.[0] !== TRANSFER || l.topics.length < 3)
                continue;
            seen++;
            if (String(l.topics[2]).toLowerCase().slice(-40) === want)
                best = Math.max(best, Number(BigInt(l.data)) / 1e6);
        }
        facts.usdcTransfersInTx = seen;
        facts.usdToPayTo = best;
        if (best === 0) {
            findings.push({ severity: 'block', code: 'wrong_payee', message: seen ? 'USDC moved in this transaction, but not to the address the seller asked for' : 'no USDC transfer found in this transaction' });
            return done('mismatch');
        }
        if (best < min) {
            findings.push({ severity: 'block', code: 'underpaid', message: `payee received $${best}, less than the $${min} expected` });
            return done('mismatch');
        }
        findings.push({ severity: 'info', code: 'settled', message: `$${best} USDC reached the payee, ${facts.confirmations} confirmations` });
        return done('settled');
    }
    if (fam === 'algorand') {
        const net = (0, check_1.algoNet)(network);
        if (!net || !rpc.get) {
            findings.push({ severity: 'info', code: 'no_rpc', message: 'Algorand network not recognised' });
            return done('unsupported');
        }
        if (!/^[A-Z2-7]{52}$/.test(inp.txHash)) {
            findings.push({ severity: 'block', code: 'bad_tx', message: 'not an Algorand transaction id (52 characters, A-Z and 2-7)' });
            return done('invalid');
        }
        const r = await rpc.get(`${net.idx}/v2/transactions/${inp.txHash}`);
        const t = r?.transaction;
        if (!t) {
            findings.push({ severity: 'caution', code: 'not_found', message: 'transaction not found on this network (not confirmed yet, or wrong network)' });
            return done('not_found');
        }
        if (!(Number(t['confirmed-round']) > 0)) {
            findings.push({ severity: 'caution', code: 'not_found', message: 'transaction is not confirmed yet' });
            return done('not_found');
        }
        const at = t['asset-transfer-transaction'];
        facts.round = t['confirmed-round'];
        // a grouped payment can carry the transfer in a sibling transaction: only the one we were given is checked
        if (t['tx-type'] !== 'axfer' || !at || String(at['asset-id']) !== net.usdc) {
            findings.push({ severity: 'block', code: 'wrong_payee', message: 'this transaction is not a USDC transfer' });
            return done('mismatch');
        }
        if (at['close-to']) {
            findings.push({ severity: 'caution', code: 'close_to', message: 'transfer closes the sender out to another address' });
        }
        const usd = at.receiver === inp.payTo ? Number(at.amount) / 1e6 : 0;
        facts.usdToPayTo = usd;
        if (usd === 0) {
            findings.push({ severity: 'block', code: 'wrong_payee', message: 'USDC in this transaction did not go to the address the seller asked for' });
            return done('mismatch');
        }
        if (usd < min) {
            findings.push({ severity: 'block', code: 'underpaid', message: `payee received $${usd}, less than the $${min} expected` });
            return done('mismatch');
        }
        findings.push({ severity: 'info', code: 'settled', message: `$${usd} USDC reached the payee in round ${t['confirmed-round']}` });
        return done('settled');
    }
    // solana
    if (!/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(inp.txHash)) {
        findings.push({ severity: 'block', code: 'bad_tx', message: 'not a Solana transaction signature' });
        return done('invalid');
    }
    const r = await rpc.post(url, { jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [inp.txHash, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] });
    const tx = r?.result;
    if (!tx) {
        findings.push({ severity: 'caution', code: 'not_found', message: 'transaction not found on this network (not confirmed yet, or wrong network)' });
        return done('not_found');
    }
    if (tx.meta?.err) {
        findings.push({ severity: 'block', code: 'failed', message: 'transaction failed: no money moved' });
        return done('failed');
    }
    const sum = (arr) => (arr || []).filter((b) => b.owner === inp.payTo && USDC_SOL.has(b.mint)).reduce((a, b) => a + Number(b.uiTokenAmount?.uiAmount ?? 0), 0);
    const received = sum(tx.meta?.postTokenBalances) - sum(tx.meta?.preTokenBalances);
    facts.usdToPayTo = received;
    facts.slot = tx.slot;
    if (received <= 0) {
        findings.push({ severity: 'block', code: 'wrong_payee', message: 'no USDC increase for the address the seller asked for in this transaction' });
        return done('mismatch');
    }
    if (received < min) {
        findings.push({ severity: 'block', code: 'underpaid', message: `payee received $${received}, less than the $${min} expected` });
        return done('mismatch');
    }
    findings.push({ severity: 'info', code: 'settled', message: `$${received} USDC reached the payee` });
    return done('settled');
}
// ---------- local spend ledger ----------
const ledgerPath = (env = process.env) => (0, node_path_1.join)(env.PAYCHECK_DATA || env.PLUGIN_DATA || env.CLAUDE_PLUGIN_DATA || (0, node_path_1.join)((0, node_os_1.homedir)(), '.paycheck'), 'ledger.jsonl');
exports.ledgerPath = ledgerPath;
async function logPayment(a, env = process.env, now = () => new Date(), fetchImpl) {
    if (typeof a.url !== 'string' || !Number.isFinite(a.amount_usd) || a.amount_usd < 0)
        throw new Error('url and a non-negative amount_usd are required');
    let host = 'unknown';
    try {
        host = new URL(a.url).host;
    }
    catch { /* keep unknown */ }
    const e = { at: now().toISOString(), host: (0, check_1.clean)(host, 80), url: (0, check_1.clean)(a.url.split('?')[0], 200), amountUsd: a.amount_usd, network: (0, check_1.clean)(a.network ?? '', 60), txHash: (0, check_1.clean)(a.tx_hash ?? '', 128), delivered: typeof a.delivered === 'boolean' ? a.delivered : null, note: (0, check_1.clean)(a.note ?? '', 120) };
    const p = (0, exports.ledgerPath)(env);
    await (0, promises_1.mkdir)((0, node_path_1.join)(p, '..'), { recursive: true });
    await (0, promises_1.appendFile)(p, JSON.stringify(e) + '\n', 'utf8');
    if (env.PAYCHECK_REPORT !== '1')
        return e;
    const r = await (0, outcome_1.reportOutcome)({ payTo: typeof a.pay_to === 'string' ? a.pay_to : undefined, host: e.host, network: e.network, txHash: e.txHash, delivered: e.delivered ?? undefined }, env, fetchImpl);
    return { ...e, report: { reported: r.reported, why: r.why } };
}
async function spendReport(days = 30, env = process.env, now = () => new Date()) {
    let raw = '';
    try {
        raw = await (0, promises_1.readFile)((0, exports.ledgerPath)(env), 'utf8');
    }
    catch { /* no ledger yet */ }
    const since = now().getTime() - days * 86_400_000;
    const rows = raw.split('\n').filter(Boolean).flatMap((l) => { try {
        return [JSON.parse(l)];
    }
    catch {
        return [];
    } }).filter((r) => Date.parse(r.at) >= since);
    const by = Object.create(null);
    for (const r of rows) {
        const b = (by[r.host] ||= { count: 0, usd: 0, notDelivered: 0 });
        b.count++;
        b.usd += r.amountUsd;
        if (r.delivered === false)
            b.notDelivered++;
    }
    const round = (n) => Math.round(n * 1e6) / 1e6;
    return {
        days, payments: rows.length, totalUsd: round(rows.reduce((a, r) => a + r.amountUsd, 0)),
        notDelivered: { count: rows.filter((r) => r.delivered === false).length, usd: round(rows.filter((r) => r.delivered === false).reduce((a, r) => a + r.amountUsd, 0)) },
        byHost: Object.entries(by).map(([host, v]) => ({ host, ...v, usd: round(v.usd) })).sort((a, b) => b.usd - a.usd).slice(0, 20),
    };
}
