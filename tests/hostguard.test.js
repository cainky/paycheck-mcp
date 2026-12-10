const test = require('node:test');
const assert = require('node:assert/strict');
const { privateHost } = require('../dist/hostguard');
const { checkEndpoint } = require('../dist/check');

for (const host of ['fec0::1', '[fec0::1]', 'feff:ffff::1', '::ffff:0:127.0.0.1', '::ffff:0:a00:1']) {
    test(`refuse local IPv6 address: ${host}`, () => assert.equal(privateHost(host), true));
}

for (const host of ['8.8.8.8', '2606:4700:4700::1111', '::ffff:0:8.8.8.8', 'example.com']) {
    test(`ordinary public host remains usable: ${host}`, () => assert.equal(privateHost(host), false));
}

for (const address of ['fec0::1', '::ffff:0:127.0.0.1']) {
    for (const viaDns of [false, true]) {
        test(`endpoint refuses ${address} ${viaDns ? 'from DNS' : 'as a literal'} before fetch`, async () => {
            let calls = 0;
            const r = await checkEndpoint(viaDns ? 'https://probe.example/' : `https://[${address}]/`, {
                resolveHost: async () => [address],
                fetchImpl: async () => { calls++; return new Response('free', { status: 200 }); },
            });
            assert.equal(calls, 0);
            assert.equal(r.verdict, 'do_not_pay');
            assert.ok(r.findings.some(f => f.code === 'private_host'));
        });
    }
}
