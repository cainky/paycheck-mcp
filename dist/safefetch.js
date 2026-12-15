"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.guardedLookup = void 0;
exports.safeFetch = safeFetch;
/**
 * fetch() that checks the address at connection time. A plain resolve-then-fetch can be beaten by a DNS answer that
 * changes between the check and the connect (rebinding); here the address the socket actually uses is the one checked.
 * Never follows redirects. Same signature subset as fetch (method, headers, body, signal).
 */
const node_http_1 = __importDefault(require("node:http"));
const node_https_1 = __importDefault(require("node:https"));
const node_dns_1 = require("node:dns");
const node_stream_1 = require("node:stream");
const hostguard_1 = require("./hostguard");
const guardedLookup = (host, opts, cb) => {
    (0, node_dns_1.lookup)(host, { ...opts, all: true }, (err, addrs) => {
        if (err)
            return cb(err);
        const list = addrs;
        if (!list.length || list.some((a) => (0, hostguard_1.privateHost)(a.address)))
            return cb(Object.assign(new Error('host resolves to a private address'), { code: 'EBLOCKED' }));
        if (opts && opts.all)
            return cb(null, list);
        cb(null, list[0].address, list[0].family);
    });
};
exports.guardedLookup = guardedLookup;
function safeFetch(url, init = {}, lookup = exports.guardedLookup) {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        if (u.username || u.password)
            return reject(new Error('URL credentials are not allowed'));
        // Node can connect directly to IP literals without invoking the custom DNS lookup hook.
        if ((0, hostguard_1.privateHost)(u.hostname))
            return reject(new Error('host resolves to a private address'));
        const mod = u.protocol === 'https:' ? node_https_1.default : u.protocol === 'http:' ? node_http_1.default : null;
        if (!mod)
            return reject(new Error('unsupported scheme'));
        if (init.signal?.aborted)
            return reject(new Error('aborted'));
        const req = mod.request(u, { method: init.method || 'GET', headers: init.headers, lookup: lookup, signal: init.signal }, (res) => {
            const h = new Headers();
            for (const [k, v] of Object.entries(res.headers))
                if (v !== undefined)
                    h.set(k, Array.isArray(v) ? v.join(', ') : String(v));
            const status = res.statusCode || 0;
            const nobody = [101, 204, 205, 304].includes(status) || req.method === 'HEAD';
            if (nobody)
                res.resume();
            resolve(new Response(nobody ? null : node_stream_1.Readable.toWeb(res), { status, headers: h }));
        });
        req.on('error', reject);
        if (init.body)
            req.write(init.body);
        req.end();
    });
}
