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
const node_fs_1 = require("node:fs");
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
// Compare USDC in integer base units, never rounded UI balances or floating deltas.
function baseUnits(value, bits = 64) {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0))
        throw new Error('invalid token amount');
    if (!['string', 'number'].includes(typeof value) || !/^\d{1,78}$/.test(String(value)))
        throw new Error('invalid token amount');
    const n = BigInt(value);
    if (n > (1n << BigInt(bits)) - 1n)
        throw new Error('token amount out of range');
    return n;
}
function minimumUnits(value) {
    const [coefficient, exponent = '0'] = value.toString().split('e');
    const fractionalDigits = (coefficient.split('.')[1] || '').length;
    const n = BigInt(coefficient.replace('.', ''));
    const scale = 6 + Number(exponent) - fractionalDigits;
    if (scale >= 0)
        return n * 10n ** BigInt(scale);
    const divisor = 10n ** BigInt(-scale);
    return (n + divisor - 1n) / divisor;
}
async function verifyPayment(inp, rpc) {
    const network = (0, check_1.clean)(inp.network);
    const txHash = (0, check_1.clean)(inp.txHash, 128);
    const findings = [];
    const facts = {};
    const done = (verdict) => ({ network, txHash, verdict, facts, findings, note: NOTE });
    const malformed = () => {
        findings.push({ severity: 'caution', code: 'malformed_rpc', message: 'RPC returned invalid transfer data; payment could not be verified' });
        return done('invalid');
    };
    const min = inp.minAmountUsd === undefined ? 0 : inp.minAmountUsd;
    if (typeof min !== 'number' || !Number.isFinite(min) || min < 0) {
        findings.push({ severity: 'block', code: 'bad_minimum', message: 'minAmountUsd must be a finite non-negative number' });
        return done('invalid');
    }
    const minUnits = minimumUnits(min);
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
        const headNumber = parseInt(head, 16);
        if (!/^0x[0-9a-f]+$/i.test(rc.blockNumber) || !/^0x[0-9a-f]+$/i.test(head)
            || !Number.isSafeInteger(bn) || bn < 1 || !Number.isSafeInteger(headNumber) || headNumber < bn)
            return malformed();
        facts.blockNumber = bn;
        facts.confirmations = headNumber - bn;
        if (rc.status !== '0x1') {
            findings.push({ severity: 'block', code: 'reverted', message: 'transaction was mined but failed: no money moved' });
            return done('failed');
        }
        if (facts.confirmations < 1) {
            findings.push({ severity: 'caution', code: 'not_confirmed', message: 'transaction is in the latest block and has no subsequent block confirmation yet' });
            return done('not_found');
        }
        const want = inp.payTo.toLowerCase().replace(/^0x/, '');
        let bestUnits = 0n;
        let seen = 0;
        if (!Array.isArray(rc.logs))
            return malformed();
        for (const l of rc.logs) {
            if (!l || typeof l !== 'object')
                return malformed();
            if (!USDC_EVM.has(String(l.address).toLowerCase()) || String(l.topics?.[0]).toLowerCase() !== TRANSFER)
                continue;
            seen++;
            if (!Array.isArray(l.topics) || l.topics.length !== 3
                || !/^0x0{24}[0-9a-f]{40}$/i.test(l.topics[1])
                || !/^0x0{24}[0-9a-f]{40}$/i.test(l.topics[2])
                || typeof l.data !== 'string' || !/^0x[0-9a-f]{64}$/i.test(l.data))
                return malformed();
            if (String(l.topics[2]).toLowerCase().slice(-40) === want) {
                const units = BigInt(l.data);
                if (units > bestUnits)
                    bestUnits = units;
            }
        }
        const best = Number(bestUnits) / 1e6;
        facts.usdcTransfersInTx = seen;
        facts.usdToPayTo = best;
        if (best === 0) {
            findings.push({ severity: 'block', code: 'wrong_payee', message: seen ? 'USDC moved in this transaction, but not to the address the seller asked for' : 'no USDC transfer found in this transaction' });
            return done('mismatch');
        }
        if (bestUnits < minUnits) {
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
        if (!Number.isSafeInteger(t['confirmed-round']) || t['confirmed-round'] < 0)
            return malformed();
        if (t['confirmed-round'] === 0) {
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
        let units;
        try {
            units = at.receiver === inp.payTo ? baseUnits(at.amount) : 0n;
        } catch {
            return malformed();
        }
        const usd = Number(units) / 1e6;
        facts.usdToPayTo = usd;
        if (usd === 0) {
            findings.push({ severity: 'block', code: 'wrong_payee', message: 'USDC in this transaction did not go to the address the seller asked for' });
            return done('mismatch');
        }
        if (units < minUnits) {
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
    if (!tx.meta || !Object.hasOwn(tx.meta, 'err') || !Number.isSafeInteger(tx.slot) || tx.slot < 1)
        return malformed();
    if (tx.meta.err !== null) {
        findings.push({ severity: 'block', code: 'failed', message: 'transaction failed: no money moved' });
        return done('failed');
    }
    const sum = (arr) => {
        if (!Array.isArray(arr))
            throw new Error('missing token balances');
        let units = 0n;
        for (const b of arr) {
            if (b?.owner !== inp.payTo || !USDC_SOL.has(b.mint))
                continue;
            if (b.uiTokenAmount?.decimals !== 6)
                throw new Error('invalid USDC decimals');
            units += baseUnits(b.uiTokenAmount.amount);
        }
        return units;
    };
    let receivedUnits;
    try {
        receivedUnits = sum(tx.meta?.postTokenBalances) - sum(tx.meta?.preTokenBalances);
    } catch {
        return malformed();
    }
    const received = Number(receivedUnits) / 1e6;
    facts.usdToPayTo = received;
    facts.slot = tx.slot;
    if (received <= 0) {
        findings.push({ severity: 'block', code: 'wrong_payee', message: 'no USDC increase for the address the seller asked for in this transaction' });
        return done('mismatch');
    }
    if (receivedUnits < minUnits) {
        findings.push({ severity: 'block', code: 'underpaid', message: `payee received $${received}, less than the $${min} expected` });
        return done('mismatch');
    }
    findings.push({ severity: 'info', code: 'settled', message: `$${received} USDC reached the payee` });
    return done('settled');
}
// ---------- local spend ledger ----------
const ledgerPath = (env = process.env) => (0, node_path_1.join)(env.PAYCHECK_DATA || env.PLUGIN_DATA || env.CLAUDE_PLUGIN_DATA || (0, node_path_1.join)((0, node_os_1.homedir)(), '.paycheck'), 'ledger.jsonl');
exports.ledgerPath = ledgerPath;
const MAX_LEDGER_BYTES = 10 * 1024 * 1024;
let ledgerWriteQueue = Promise.resolve();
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
    const line = JSON.stringify(e) + '\n';
    const append = async () => {
        await (0, promises_1.mkdir)((0, node_path_1.join)(p, '..'), { recursive: true, mode: 0o700 });
        const noFollow = node_fs_1.constants.O_NOFOLLOW || 0;
        const file = await (0, promises_1.open)(p, node_fs_1.constants.O_WRONLY | node_fs_1.constants.O_APPEND | node_fs_1.constants.O_CREAT | noFollow, 0o600);
        try {
            await file.chmod(0o600);
            const stat = await file.stat();
            if (stat.size + Buffer.byteLength(line, 'utf8') > MAX_LEDGER_BYTES)
                throw new Error(`payment ledger exceeds the ${MAX_LEDGER_BYTES / (1024 * 1024)} MiB limit`);
            await file.writeFile(line, 'utf8');
        }
        finally {
            await file.close();
        }
    };
    const pending = ledgerWriteQueue.then(append, append);
    ledgerWriteQueue = pending.then(() => undefined, () => undefined);
    await pending;
    if (env.PAYCHECK_REPORT !== '1')
        return e;
    const r = await (0, outcome_1.reportOutcome)({ payTo: typeof a.pay_to === 'string' ? a.pay_to : undefined, host: e.host, network: e.network, txHash: e.txHash, delivered: e.delivered ?? undefined }, env);
    return { ...e, report: { reported: r.reported, why: r.why } };
}
async function spendReport(days = 30, env = process.env, now = () => new Date()) {
    let raw = '';
    try {
        const p = (0, exports.ledgerPath)(env);
        const noFollow = node_fs_1.constants.O_NOFOLLOW || 0;
        const file = await (0, promises_1.open)(p, node_fs_1.constants.O_RDONLY | noFollow);
        try {
            const stat = await file.stat();
            if (stat.size > MAX_LEDGER_BYTES)
                throw new Error(`payment ledger exceeds the ${MAX_LEDGER_BYTES / (1024 * 1024)} MiB limit`);
            raw = await file.readFile('utf8');
        }
        finally {
            await file.close();
        }
    }
    catch (e) {
        if (e?.code !== 'ENOENT')
            throw e;
    }
    const since = now().getTime() - days * 86_400_000;
    const rows = raw.split('\n').filter(Boolean).flatMap((l) => { try {
        return [JSON.parse(l)];
    }
    catch {
        return [];
    } }).filter((r) => r && typeof r === 'object' && Number.isFinite(r.amountUsd) && r.amountUsd >= 0 && typeof r.host === 'string' && Date.parse(r.at) >= since);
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
