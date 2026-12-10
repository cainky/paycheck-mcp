"use strict";
/**
 * Opt-in delivery reporting, and the "buy this next" pointer.
 * Since 0.5.2 paycheck sends no reports: Nexus counts only reports signed by the paying wallet, and paycheck never holds keys.
 * PAYCHECK_REPORT=1 now only explains that. The old sender was removed in 0.6.1: there is no code path that sends a report.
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
/** paycheck sends nothing anywhere: there is no network path here. Kept so log_payment can explain the switch. Never throws. */
async function reportOutcome(_o, env = process.env) {
    return { reported: false, why: (0, exports.reportingOn)(env) ? exports.SIGNED_ONLY : 'reporting is off' };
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
