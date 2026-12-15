const test = require('node:test');
const assert = require('node:assert/strict');
const { findPaidApi } = require('../dist/discover');

const manifest = { resources: [
    { url: 'https://nexus.websystems.co/v1/pay-safety', description: 'USDC pay safety address across Algorand Base and Solana. Query: ?address=<wallet address>', amount: '20000', network: 'eip155:8453' },
    { url: 'https://nexus.websystems.co/v1/pay-safety', description: 'USDC pay safety address across Algorand Base and Solana. Query: ?address=<wallet address>', amount: '50000', network: 'solana:mainnet' },
    { url: 'https://nexus.websystems.co/v1/tx-receipt', description: 'Algorand transaction receipt verification. Query: ?txid=<transaction ID>', amount: '10000', network: 'algorand:mainnet' },
    { url: 'https://nexus.websystems.co/v1/ignored-post', description: 'USDC invoice address check', amount: '10000', network: 'eip155:8453', method: 'POST' },
    { url: 'https://evil.example/v1/pay-safety', description: 'USDC pay safety address', amount: '10000', network: 'eip155:8453' },
] };

const fetchImpl = async url => new Response(JSON.stringify(
    String(url).includes('.well-known/x402') ? manifest : { results: [] },
));
const check = async url => ({ url, verdict: 'ok', status: 402, offers: [{ usable: true, network: 'eip155:8453', amountUsd: 0.02 }], findings: [] });

test('findPaidApi returns only relevant, live-checked first-party offers with price and chain disclosure', async () => {
    const result = await findPaidApi({ query: 'USDC pay safety', maxPriceUsd: 0.03 }, { fetchImpl, check });
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].url, 'https://nexus.websystems.co/v1/pay-safety');
    assert.equal(result.results[0].priceUsd, 0.02);
    assert.deepEqual(result.results[0].chains, ['eip155:8453']);
    assert.deepEqual(result.results[0].chainPrices, [{ network: 'eip155:8453', priceUsd: 0.02 }]);
    assert.equal(result.results[0].directory.source, 'Nexus first-party');
    assert.match(result.results[0].localAlternative, /check_payee/);
    assert.deepEqual(result.results[0].call, { method: 'GET', parameter: 'address', description: 'wallet address' });
    assert.match(result.note, /not independent recommendations/);
    assert.equal(result.results[0].live.verdict, 'ok');
});

test('multiword first-party query needs two matching terms and respects price and chain filters', async () => {
    const receipt = await findPaidApi({ query: 'Algorand transaction receipt', chain: 'algorand' }, { fetchImpl, check });
    assert.deepEqual(receipt.results.map(x => x.url), ['https://nexus.websystems.co/v1/tx-receipt']);
    assert.match(receipt.results[0].localAlternative, /verify_payment/);
    assert.deepEqual(receipt.results[0].call, { method: 'GET', parameter: 'txid', description: 'transaction ID' });
    const tooExpensive = await findPaidApi({ query: 'USDC pay safety', maxPriceUsd: 0.01 }, { fetchImpl, check });
    assert.equal(tooExpensive.results.length, 0);
    const solana = await findPaidApi({ query: 'USDC address', chain: 'solana', maxPriceUsd: 0.06 }, { fetchImpl, check });
    assert.equal(solana.results[0].priceUsd, 0.05);
    assert.deepEqual(solana.results[0].chainPrices, [{ network: 'solana:mainnet', priceUsd: 0.05 }]);
    const solanaTooCheap = await findPaidApi({ query: 'USDC address', chain: 'solana', maxPriceUsd: 0.03 }, { fetchImpl, check });
    assert.equal(solanaTooCheap.results.length, 0);
    const conflicted = { resources: [...manifest.resources,
        { url: 'https://nexus.websystems.co/v1/pay-safety', description: 'USDC pay safety address across Algorand Base and Solana. Query: ?address=<wallet address>', amount: '60000', network: 'solana:mainnet' },
    ] };
    const conflictingFetch = async url => new Response(JSON.stringify(
        String(url).includes('.well-known/x402') ? conflicted : { results: [] },
    ));
    const conflictingSolana = await findPaidApi({ query: 'USDC address', chain: 'solana', maxPriceUsd: 1 }, { fetchImpl: conflictingFetch, check });
    assert.equal(conflictingSolana.results.length, 0);
});

test('affiliate attribution is opt-in, first-party-only, and disclosed', async () => {
    const f = async url => new Response(JSON.stringify(String(url).includes('.well-known/x402')
        ? { resources: [{ url: 'https://nexus.websystems.co/v1/pay-safety', description: 'USDC wallet address check. Query: ?address=<wallet address>', amount: '20000', network: 'eip155:8453' }] }
        : { results: [{ endpoint_url: 'https://seller.example/pay?address=x', name: 'USDC wallet address' }] }));
    const result = await findPaidApi({ query: 'USDC wallet address' }, { fetchImpl: f, check, affiliateId: 'aff_012345abcdef' });
    const own = result.results.find(x => x.directory.source === 'Nexus first-party');
    const seller = result.results.find(x => x.directory.source === 'nohumans.directory');
    assert.equal(new URL(own.url).searchParams.get('aff'), 'aff_012345abcdef');
    assert.match(own.affiliateDisclosure, /20%/);
    assert.equal(new URL(seller.url).searchParams.has('aff'), false);
    const invalid = await findPaidApi({ query: 'USDC wallet address' }, { fetchImpl: f, check, affiliateId: 'bad' });
    assert.equal(invalid.results.find(x => x.directory.source === 'Nexus first-party').affiliateDisclosure, undefined);
});
