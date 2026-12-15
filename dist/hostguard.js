"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.privateHost = privateHost;
/**
 * Is this host or address one a public service should never be made to call?
 * Covers loopback, private, link-local, carrier-grade NAT (also Tailscale's 100.64/10), documentation and reserved
 * ranges, and IPv6 forms that carry an IPv4 address (::ffff:127.0.0.1, NAT64, 6to4), plus internal-looking names.
 * Accepts a URL hostname (IPv6 in brackets) or a bare address from DNS.
 */
function privateHost(input) {
    let h = input.trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']'))
        h = h.slice(1, -1);
    h = h.replace(/%.*$/, ''); // IPv6 zone id
    if (h.endsWith('.'))
        h = h.slice(0, -1);
    if (!h)
        return true;
    if (h.includes(':'))
        return privateV6(h);
    const v4 = parseV4Host(h);
    if (v4)
        return privateV4(v4);
    // a name: internal-looking suffixes and single-label names resolve inside someone's network
    if (!h.includes('.'))
        return true;
    return /(^|\.)(localhost|local|internal|localdomain|lan|home|corp|intranet|home\.arpa)$/.test(h);
}
function parseV4(h) {
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m)
        return null;
    const p = m.slice(1).map(Number);
    return p.every((n) => n <= 255) ? p : null;
}
/** WHATWG URLs accept legacy numeric IPv4 forms such as 127.1 and 0x7f000001. */
function parseV4Host(h) {
    const direct = parseV4(h);
    if (direct)
        return direct;
    if (!/^[0-9a-fx.]+$/i.test(h))
        return null;
    try {
        const normalized = new URL(`http://${h}`).hostname;
        return normalized !== h ? parseV4(normalized) : null;
    }
    catch {
        return null;
    }
}
function privateV4([a, b, c]) {
    return a === 0 || a === 10 || a === 127 || a >= 224
        || (a === 100 && b >= 64 && b <= 127)
        || (a === 169 && b === 254)
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 0 && (c === 0 || c === 2))
        || (a === 192 && b === 168)
        || (a === 192 && b === 88 && c === 99)
        || (a === 198 && (b === 18 || b === 19))
        || (a === 198 && b === 51 && c === 100)
        || (a === 203 && b === 0 && c === 113);
}
/** Expand an IPv6 literal to eight 16-bit groups, or null if it is not valid. */
function expandV6(h) {
    let s = h;
    const tail = s.match(/^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/); // ::ffff:1.2.3.4
    if (tail) {
        const v = parseV4(tail[2]);
        if (!v)
            return null;
        s = tail[1] + ((v[0] << 8) | v[1]).toString(16) + ':' + ((v[2] << 8) | v[3]).toString(16);
    }
    const halves = s.split('::');
    if (halves.length > 2)
        return null;
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
    if (fill < 0 || (halves.length === 1 && left.length !== 8))
        return null;
    const groups = [...left, ...Array(fill).fill('0'), ...right];
    if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)))
        return null;
    return groups.map((g) => parseInt(g, 16));
}
function privateV6(h) {
    const g = expandV6(h);
    if (!g)
        return true; // unparseable: refuse
    const v4of = (hi, lo) => privateV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
    if (g.slice(0, 5).every((x) => x === 0)) {
        if (g[5] === 0xffff)
            return v4of(g[6], g[7]); // ::ffff:a.b.c.d (IPv4-mapped)
        if (g[5] === 0)
            return true; // ::, ::1 and the deprecated ::a.b.c.d
    }
    if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1)
        return true; // RFC 8215 local-use NAT64 prefix
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
        return v4of(g[6], g[7]); // NAT64
    if (g[0] === 0x2002)
        return v4of(g[1], g[2]); // 6to4
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] <= 1)
        return true; // discard-only and dummy prefixes
    if (g[0] === 0x2001 && g[1] <= 0x01ff) {
        const publicAssignment = (g[1] === 1 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && [1, 2, 3].includes(g[7]))
            || g[1] === 3
            || (g[1] === 4 && g[2] === 0x0112)
            || ((g[1] === 0x20 || g[1] === 0x30) && (g[2] & 0xfff0) === 0);
        return !publicAssignment; // RFC 2928 protocol-assignment block; only registered global suballocations pass
    }
    if ((g[0] & 0xfe00) === 0xfc00)
        return true; // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80)
        return true; // fe80::/10 link-local
    if ((g[0] & 0xff00) === 0xff00)
        return true; // multicast
    if (g[0] === 0x2001 && g[1] === 0xdb8)
        return true; // documentation
    if (g[0] === 0x3fff && (g[1] & 0xf000) === 0)
        return true; // RFC 9637 documentation
    if (g[0] === 0x5f00)
        return true; // RFC 9602 SRv6 SIDs are not globally reachable
    if ((g[0] & 0xe000) !== 0x2000)
        return true; // only 2000::/3 is assignable global-unicast space
    if (g[0] === 0x2001) {
        const allocatedSecondGroups = [
            [0x0200, 0x03ff], [0x0400, 0x05ff], [0x0600, 0x07ff], [0x0800, 0x0bff],
            [0x0c00, 0x0dff], [0x0e00, 0x0fff], [0x1200, 0x13ff], [0x1400, 0x17ff],
            [0x1800, 0x19ff], [0x1a00, 0x1bff], [0x1c00, 0x1fff], [0x2000, 0x3fff],
            [0x4000, 0x41ff], [0x4200, 0x43ff], [0x4400, 0x45ff], [0x4600, 0x47ff],
            [0x4800, 0x49ff], [0x4a00, 0x4bff], [0x4c00, 0x4dff], [0x5000, 0x5fff],
            [0x8000, 0x9fff], [0xa000, 0xafff], [0xb000, 0xbfff],
        ];
        return !allocatedSecondGroups.some(([start, end]) => g[1] >= start && g[1] <= end);
    }
    if (g[0] === 0x2003)
        return g[1] >= 0x4000; // IANA allocation is 2003::/18
    const allocatedFirstGroups = [
        [0x2400, 0x240f], [0x2410, 0x241f], [0x2600, 0x260f], [0x2610, 0x2611],
        [0x2620, 0x2621], [0x2630, 0x263f], [0x2800, 0x280f], [0x2a00, 0x2a0f],
        [0x2a10, 0x2a1f], [0x2c00, 0x2c0f],
    ];
    return !allocatedFirstGroups.some(([start, end]) => g[0] >= start && g[0] <= end);
}
