"use strict";
/**
 * Opt-in delivery reporting, and the "buy this next" pointer.
 * Since 0.5.2 paycheck sends no reports: Nexus counts only reports signed by the paying wallet, and paycheck never holds keys.
 * PAYCHECK_REPORT=1 now only explains that. Older text kept for reference: when on, log_payment sent exactly: payee address, seller host, network,
 * transaction hash and delivered yes/no. The shop reads the paying wallet from the chain itself. No amount, no path or query, no IP kept by the shop.
 * paycheck never signs or sends a payment; the pointer only describes a paid call the agent may choose to make.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.reportingOn = exports.SIGNED_ONLY = exports.NEXUS_REPUTATION = exports.SHOP = void 0;
exports.reportOutcome = reportOutcome;
exports.nextPaidCheck = nextPaidCheck;
exports.SHOP = 'https://nexus.websystems.co';
/** Flip to true once the shop's /v1/reputation and /v1/outcome routes are live. Until then nothing points at them. */
exports.NEXUS_REPUTATION = { live: false };
exports.SIGNED_ONLY = 'Nexus now counts only delivery reports signed by the wallet that paid, and paycheck holds no keys, so paycheck sends nothing. To share outcomes, pay through the allowance MCP and call its report_delivery.';
const reportingOn = (env = process.env) => env.PAYCHECK_REPORT === '1';
exports.reportingOn = reportingOn;
/** Returns what happened, in words the agent can pass on. Never throws. */
async function reportOutcome(o, env = process.env, f = fetch) {
    if (!(0, exports.reportingOn)(env))
        return { reported: false, why: 'reporting is off' };
    if (env.PAYCHECK_REPORT_URL === undefined)
        return { reported: false, why: exports.SIGNED_ONLY };
    if (typeof o.delivered !== 'boolean')
        return { reported: false, why: 'delivered was not set' };
    if (!o.txHash || !o.network)
        return { reported: false, why: 'needs network and tx_hash' };
    if (!o.payTo)
        return { reported: false, why: 'needs pay_to (the address you paid)' };
    const sent = { network: o.network, tx_hash: o.txHash, delivered: o.delivered };
    sent.pay_to = o.payTo;
    if (o.host && o.host !== 'unknown')
        sent.host = o.host;
    try {
        const r = await f((env.PAYCHECK_REPORT_URL || exports.SHOP).replace(/\/$/, '') + '/v1/outcome', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sent), signal: AbortSignal.timeout(5000) });
        return r.ok ? { reported: true, why: 'sent', sent } : { reported: false, why: `the shop answered ${r.status}`, sent };
    }
    catch (e) {
        return { reported: false, why: `could not reach the shop (${String(e?.message || e).slice(0, 60)})`, sent };
    }
}
function nextPaidCheck(payTo) {
    if (!exports.NEXUS_REPUTATION.live || !payTo)
        return undefined;
    return {
        method: 'GET', url: `${exports.SHOP}/v1/reputation?address=${encodeURIComponent(payTo)}`, priceUsd: 0.02,
        adds: 'How many payments to this address other paycheck users reported as delivered or not delivered, from how many paying wallets. Each report is tied to a real payment, but whether the seller delivered is the reporter word, and the record may be empty while the record is young.',
        when: 'Buy it only if your own spending limit allows 2 cents. It is optional; paycheck does not pay for you.',
    };
}
