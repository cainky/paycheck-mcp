const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { verifyPayment } = require('../dist/verify');

const owner = '11111111111111111111111111111111';
const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const input = { network: 'solana', txHash: '1'.repeat(88), payTo: owner };
const balance = (amount, uiAmount, decimals = 6) => ({
    owner, mint, uiTokenAmount: { amount, uiAmount, decimals },
});
const rpcFor = (pre, post) => ({ post: async () => ({
    result: { slot: 42, meta: { err: null, preTokenBalances: pre, postTokenBalances: post } },
}) });

for (const [before, after, minimum] of [
    ['400000', '700000', 0.3],
    ['100000', '300000', 0.2],
    ['1000000', '1000001', 0.000001],
]) {
    test(`exact Solana base units: ${before} -> ${after}`, async () => {
        const r = await verifyPayment({ ...input, minAmountUsd: minimum }, rpcFor(
            [balance(before, Number(before) / 1e6)],
            [balance(after, Number(after) / 1e6)],
        ));
        assert.equal(r.verdict, 'settled');
        assert.equal(r.facts.usdToPayTo, minimum);
    });
}

test('Solana verification uses integer amounts when uiAmount is null', async () => {
    const r = await verifyPayment({ ...input, minAmountUsd: 1 }, rpcFor([], [balance('1000000', null)]));
    assert.equal(r.verdict, 'settled');
});

test('rounded display balance cannot disguise an underpayment', async () => {
    const r = await verifyPayment({ ...input, minAmountUsd: 2 }, rpcFor([], [balance('1000000', 2)]));
    assert.equal(r.verdict, 'mismatch');
});

for (const amount of [undefined, 'garbage', '-1', '1.5', '1e9', '9'.repeat(300)]) {
    test(`malformed Solana amount cannot settle: ${String(amount).slice(0, 20)}`, async () => {
        const r = await verifyPayment({ ...input, minAmountUsd: 1 }, rpcFor([], [balance(amount, 'garbage')]));
        assert.notEqual(r.verdict, 'settled');
        assert.ok(Object.values(r.facts).every(v => typeof v !== 'number' || Number.isFinite(v)));
    });
}

test('wrong USDC decimals cannot settle', async () => {
    const r = await verifyPayment({ ...input, minAmountUsd: 1 }, rpcFor([], [balance('1000000', 1, 9)]));
    assert.notEqual(r.verdict, 'settled');
});

for (const minimum of [NaN, Infinity, -1, '1']) {
    test(`invalid minimum rejected before RPC: ${String(minimum)}`, async () => {
        let calls = 0;
        const r = await verifyPayment({ ...input, minAmountUsd: minimum }, {
            post: async () => { calls++; throw new Error('must not contact RPC'); },
        });
        assert.equal(calls, 0);
        assert.equal(r.verdict, 'invalid');
    });
}

test('fractional base-unit minimum is rounded up, never down', async () => {
    const r = await verifyPayment({ ...input, minAmountUsd: 0.0000011 }, rpcFor([], [balance('1', 0.000001)]));
    assert.equal(r.verdict, 'mismatch');
});

test('valid transfer to another owner cannot settle', async () => {
    const b = { ...balance('1000000', 1), owner: 'another-owner' };
    const r = await verifyPayment(input, rpcFor([], [b]));
    assert.equal(r.verdict, 'mismatch');
});

test('MCP rejects a string minimum instead of silently dropping it', () => {
    const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'verify_payment', arguments: {
            network: 'unsupported', tx_hash: 'irrelevant', pay_to: owner, min_amount_usd: '100',
        },
    } };
    const r = spawnSync(process.execPath, [path.join(__dirname, '../dist/server.js')], {
        input: JSON.stringify(request) + '\n', encoding: 'utf8', timeout: 3000, windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
    const response = JSON.parse(r.stdout.trim());
    assert.equal(response.result.isError, true);
    assert.match(response.result.content[0].text, /min_amount_usd/);
});

const evmPayee = '0x' + '1'.repeat(40);
const evmInput = { network: 'base', txHash: '0x' + 'a'.repeat(64), payTo: evmPayee };
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const evmRpc = (data, blockNumber = '0x1') => ({ post: async (_url, body) => ({
    result: body.method === 'eth_blockNumber' ? '0x2' : {
        status: '0x1', blockNumber, logs: [{
            address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
            topics: [transfer, '0x' + '0'.repeat(64), '0x' + '0'.repeat(24) + '1'.repeat(40)],
            data: `0x${data.replace(/^0x/, '').padStart(64, '0')}`,
        }],
    },
}) });

test('valid EVM receipt still settles', async () => {
    const r = await verifyPayment({ ...evmInput, minAmountUsd: 0.3 }, evmRpc('0x493e0'));
    assert.equal(r.verdict, 'settled');
    assert.equal(r.facts.usdToPayTo, 0.3);
});

test('EVM receipt in the current head block is not settled before a later block', async () => {
    const r = await verifyPayment({ ...evmInput, minAmountUsd: 0.3 }, evmRpc('0x493e0', '0x2'));
    assert.equal(r.verdict, 'not_found');
    assert.equal(r.facts.confirmations, 0);
    assert.match(r.findings.find(x => x.code === 'not_confirmed').message, /no subsequent block confirmation yet/);
});

test('noncanonical EVM recipient topic cannot settle', async () => {
    const rpc = evmRpc('0xf4240');
    const post = rpc.post;
    rpc.post = async (url, body) => {
        const response = await post(url, body);
        if (body.method === 'eth_getTransactionReceipt')
            response.result.logs[0].topics[2] = `0x${'1'.repeat(24)}${'1'.repeat(40)}`;
        return response;
    };
    const r = await verifyPayment({ ...evmInput, minAmountUsd: 1 }, rpc);
    assert.equal(r.verdict, 'invalid');
    assert.ok(r.findings.some(x => x.code === 'malformed_rpc'));
});

test('EVM amount comparison stays exact above the safe integer range', async () => {
    // Number(9007199254740999n) rounds up; it cannot prove the full expected amount.
    const r = await verifyPayment({ ...evmInput, minAmountUsd: 9007199254.741 },
        evmRpc('0x' + 9007199254740999n.toString(16)));
    assert.equal(r.verdict, 'mismatch');
});

test('malformed EVM confirmation metadata cannot settle', async () => {
    const rpc = evmRpc('0xf4240', 'not-a-block');
    assert.notEqual((await verifyPayment(evmInput, rpc)).verdict, 'settled');
});

const algoInput = {
    network: 'algorand', txHash: 'A'.repeat(52),
    payTo: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ',
};
const algoRpc = (amount, round = 42) => ({ get: async () => ({ transaction: {
    'confirmed-round': round, 'tx-type': 'axfer', 'asset-transfer-transaction': {
        'asset-id': 31566704, receiver: algoInput.payTo, amount,
    },
} }) });

test('valid Algorand transfer still settles', async () => {
    const r = await verifyPayment({ ...algoInput, minAmountUsd: 0.3 }, algoRpc(300000));
    assert.equal(r.verdict, 'settled');
});

for (const amount of [undefined, 'garbage', Infinity, -1, Number.MAX_SAFE_INTEGER + 1]) {
    test(`malformed Algorand amount cannot settle: ${String(amount)}`, async () => {
        const r = await verifyPayment({ ...algoInput, minAmountUsd: 1 }, algoRpc(amount));
        assert.notEqual(r.verdict, 'settled');
        assert.ok(Object.values(r.facts).every(v => typeof v !== 'number' || Number.isFinite(v)));
    });
}

test('non-finite confirmation round cannot settle', async () => {
    assert.notEqual((await verifyPayment(algoInput, algoRpc(1000000, Infinity))).verdict, 'settled');
});

test('Solana missing confirmation metadata cannot settle', async () => {
    const rpc = { post: async () => ({ result: {
        slot: 42, meta: { preTokenBalances: [], postTokenBalances: [balance('1000000', 1)] },
    } }) };
    assert.notEqual((await verifyPayment(input, rpc)).verdict, 'settled');
});
