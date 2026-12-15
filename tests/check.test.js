const test = require('node:test');
const assert = require('node:assert/strict');
const { checkEndpoint, liveRpc } = require('../dist/check');
const safeFetchModule = require('../dist/safefetch');

const challenge = {
    x402Version: 2,
    accepts: [{
        scheme: 'exact', network: 'eip155:8453', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        amount: '10000', payTo: '0x' + '12'.repeat(20),
    }],
};
function fakeFetch(getStatus, postStatus = 402) {
    const seen = [];
    const fetchImpl = async (_url, init) => {
        seen.push({ method: init.method, body: init.body, headers: init.headers });
        const status = init.method === 'POST' ? postStatus : getStatus;
        return new Response(JSON.stringify(challenge), { status });
    };
    return { fetchImpl, seen };
}

test('fixed chain RPC calls do not follow redirects', async () => {
    const requests = [];
    const rpc = liveRpc(async (_url, init) => {
        requests.push(init);
        return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/' } });
    });

    await assert.rejects(rpc.post('https://rpc.example/', {}), /rpc 302/);
    await assert.rejects(rpc.get('https://rpc.example/'), /rpc 302/);
    assert.deepEqual(requests.map(x => x.redirect), ['manual', 'manual']);
});

test('default chain RPC transport uses the guarded fetch', async () => {
    const original = safeFetchModule.safeFetch;
    const requests = [];
    safeFetchModule.safeFetch = async (url, init) => {
        requests.push({ url, init });
        return new Response('{}');
    };
    try {
        const rpc = liveRpc();
        await rpc.post('https://rpc.example/', {});
        await rpc.get('https://rpc.example/');
    }
    finally {
        safeFetchModule.safeFetch = original;
    }
    assert.equal(requests.length, 2);
    assert.ok(requests.every(x => x.init.redirect === 'manual'));
});

test('URL credentials and normalized private IPv4 literals are refused before fetch', async () => {
    for (const url of [
        'https://user:secret@seller.example/paid',
        'http://127.1/paid',
        'http://0x7f000001/paid',
        'http://2130706433/paid',
    ]) {
        let fetched = false;
        const report = await checkEndpoint(url, { fetchImpl: async () => { fetched = true; return new Response('', { status: 402 }); } });
        assert.equal(fetched, false, url);
        assert.equal(report.verdict, 'do_not_pay', url);
    }
});

test('DNS preflight is time-bounded and fails closed', async () => {
    let fetched = false;
    const report = await checkEndpoint('https://slow.example/paid', {
        timeoutMs: 20,
        resolveHost: () => new Promise(() => {}),
        fetchImpl: async () => { fetched = true; return new Response('', { status: 402 }); },
    });
    assert.equal(fetched, false);
    assert.equal(report.verdict, 'do_not_pay');
    assert.ok(report.findings.some(x => x.code === 'dns_timeout'));
});

test('checkEndpoint does not send an application POST unless explicitly enabled', async () => {
    const { fetchImpl, seen } = fakeFetch(405);
    const report = await checkEndpoint('https://seller.example/paid', { fetchImpl, allowLocal: true });
    assert.equal(report.status, 405);
    assert.deepEqual(seen.map(x => x.method), ['GET']);
});

test('an explicit JSON POST probe can reveal a challenge without payment headers', async () => {
    const { fetchImpl, seen } = fakeFetch(405);
    const body = JSON.stringify({ role: 'buyer', document: { lines: [{ item_code: 'A1' }] }, agreed_prices: [{ item_code: 'A1', price: '1.00' }] });
    const report = await checkEndpoint('https://seller.example/paid', { fetchImpl, allowLocal: true, probePost: true, probePostBody: body });
    assert.equal(report.status, 402);
    assert.ok(report.offers.some(x => x.usable));
    assert.ok(report.findings.some(x => x.code === 'probed_with_post'));
    assert.equal(seen[1].body, body);
    assert.equal(seen[1].headers['payment-signature'], undefined);
});

test('oversized explicit POST probe bodies are not sent', async () => {
    const { fetchImpl, seen } = fakeFetch(405);
    const body = JSON.stringify({ value: 'x'.repeat(65_536) });
    const report = await checkEndpoint('https://seller.example/paid', { fetchImpl, allowLocal: true, probePost: true, probePostBody: body });
    assert.deepEqual(seen.map(x => x.method), ['GET']);
    assert.ok(report.findings.some(x => x.code === 'post_probe_too_large'));
});

test('zero and over-width base-unit amounts are not usable', async () => {
    for (const amount of ['0', '000000', '9'.repeat(79)]) {
        const body = { ...challenge, accepts: [{ ...challenge.accepts[0], amount }] };
        const report = await checkEndpoint('https://seller.example/paid', {
            allowLocal: true,
            fetchImpl: async () => new Response(JSON.stringify(body), { status: 402 }),
        });
        assert.equal(report.verdict, 'do_not_pay', amount);
        assert.equal(report.offers[0].usable, false, amount);
        assert.ok(report.findings.some(x => x.code === 'bad_amount'), amount);
    }
});

test('a seller challenge cannot trigger unbounded payee RPC lookups', async () => {
    const offers = Array.from({ length: 20 }, (_, i) => ({
        ...challenge.accepts[0],
        payTo: `0x${(i < 12 ? i % 4 : i).toString(16).padStart(40, '0')}`,
    }));
    let rpcCalls = 0;
    const report = await checkEndpoint('https://seller.example/paid', {
        allowLocal: true,
        fetchImpl: async () => new Response(JSON.stringify({ ...challenge, accepts: offers }), { status: 402 }),
        rpc: { post: async () => { rpcCalls++; return { result: '0x1' }; } },
    });

    assert.equal(rpcCalls, 8, 'four unique payees should receive the two EVM lookups each');
    assert.ok(report.findings.some(x => x.code === 'payee_lookup_limit'));
    assert.equal(report.verdict, 'caution');
});
