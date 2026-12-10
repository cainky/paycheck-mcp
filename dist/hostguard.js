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
    const v4 = parseV4(h);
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
function privateV4([a, b, c]) {
    return a === 0 || a === 10 || a === 127 || a >= 224
        || (a === 100 && b >= 64 && b <= 127)
        || (a === 169 && b === 254)
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 0 && (c === 0 || c === 2))
        || (a === 192 && b === 168)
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
    if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0)
        return v4of(g[6], g[7]); // ::ffff:0:a.b.c.d (IPv4-translated)
    if (g.slice(0, 5).every((x) => x === 0)) {
        if (g[5] === 0xffff)
            return v4of(g[6], g[7]); // ::ffff:a.b.c.d (IPv4-mapped)
        if (g[5] === 0)
            return true; // ::, ::1 and the deprecated ::a.b.c.d
    }
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
        return v4of(g[6], g[7]); // NAT64
    if (g[0] === 0x2002)
        return v4of(g[1], g[2]); // 6to4
    if (g[0] === 0x2001 && g[1] === 0)
        return true; // Teredo
    if ((g[0] & 0xfe00) === 0xfc00)
        return true; // fc00::/7 unique local
    if ((g[0] & 0xffc0) === 0xfe80)
        return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0)
        return true; // fec0::/10 deprecated site-local, still unsafe to probe
    if ((g[0] & 0xff00) === 0xff00)
        return true; // multicast
    if (g[0] === 0x2001 && g[1] === 0xdb8)
        return true; // documentation
    return false;
}
