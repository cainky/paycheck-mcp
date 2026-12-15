const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { logPayment, spendReport, ledgerPath } = require('../dist/verify');

test('MCP initialize reports the package and plugin release version', () => {
    const pkg = require('../package.json');
    const plugin = require('../plugin.json');
    const claudePlugin = require('../.claude-plugin/plugin.json');
    const server = require('../server.json');
    const r = spawnSync(process.execPath, [path.join(__dirname, '../dist/server.js')], {
        input: '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n', encoding: 'utf8', timeout: 5000, windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
    const response = JSON.parse(r.stdout.trim());
    assert.equal(response.result.serverInfo.version, pkg.version);
    assert.equal(response.result.serverInfo.version, plugin.version);
    assert.equal(response.result.serverInfo.version, claudePlugin.version);
    assert.equal(response.result.serverInfo.version, server.version);
    assert.equal(response.result.serverInfo.version, server.packages[0].version);
});

test('server drops oversized newline-terminated requests and keeps reading', () => {
    const oversized = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', padding: 'x'.repeat(1_000_001) });
    const valid = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' });
    const r = spawnSync(process.execPath, [path.join(__dirname, '../dist/server.js')], {
        input: `${oversized}\n${valid}\n`, encoding: 'utf8', timeout: 5000, windowsHide: true,
    });
    assert.equal(r.status, 0, r.stderr);
    const responses = r.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(responses.map(x => x.id), [2]);
});

test('ledger file is private and an existing permissive file is hardened', async t => {
    if (process.platform === 'win32')
        return t.skip('POSIX file mode bits are not Windows ACLs');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'paycheck-ledger-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const env = { PAYCHECK_DATA: dir };
    const ledger = ledgerPath(env);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(ledger, '', { mode: 0o666 });
    await fs.chmod(ledger, 0o666);

    await logPayment({ url: 'https://seller.example/pay?token=secret', amount_usd: 0.25 }, env);

    const mode = (await fs.stat(ledger)).mode & 0o777;
    assert.equal(mode, 0o600);
    const contents = await fs.readFile(ledger, 'utf8');
    assert.doesNotMatch(contents, /token=secret/);
});

test('ledger rejects writes and reports when an existing ledger exceeds its size limit', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'paycheck-ledger-limit-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const env = { PAYCHECK_DATA: dir };
    await fs.writeFile(ledgerPath(env), Buffer.alloc(10 * 1024 * 1024 + 1));

    await assert.rejects(
        logPayment({ url: 'https://seller.example/pay', amount_usd: 1 }, env),
        /ledger exceeds the 10 MiB limit/,
    );
    await assert.rejects(spendReport(30, env), /ledger exceeds the 10 MiB limit/);
});

test('concurrent ledger writes cannot race past the size cap', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'paycheck-ledger-race-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const env = { PAYCHECK_DATA: dir };
    const ledger = ledgerPath(env);
    await fs.writeFile(ledger, Buffer.alloc(10 * 1024 * 1024 - 512));

    const writes = await Promise.allSettled(Array.from({ length: 20 }, () =>
        logPayment({ url: 'https://seller.example/pay', amount_usd: 1 }, env)));

    assert.ok(writes.some(x => x.status === 'fulfilled'));
    assert.ok(writes.some(x => x.status === 'rejected'));
    assert.ok((await fs.stat(ledger)).size <= 10 * 1024 * 1024);
});

test('spend report skips valid JSON rows with malformed shapes', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'paycheck-ledger-shape-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const env = { PAYCHECK_DATA: dir };
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(ledgerPath(env), `${JSON.stringify(null)}\n${JSON.stringify({ at: new Date().toISOString(), host: 'seller.example', amountUsd: 1 })}\n`);

    const report = await spendReport(30, env);
    assert.equal(report.payments, 1);
    assert.equal(report.totalUsd, 1);
});

test('spend report refuses a symlinked ledger on platforms with O_NOFOLLOW', async t => {
    if (process.platform === 'win32')
        return t.skip('Windows symlink creation requires separate privileges');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'paycheck-ledger-link-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const env = { PAYCHECK_DATA: dir };
    const target = path.join(dir, 'other.jsonl');
    await fs.writeFile(target, `${JSON.stringify({ at: new Date().toISOString(), host: 'private.example', amountUsd: 42 })}\n`);
    await fs.symlink(target, ledgerPath(env));

    await assert.rejects(spendReport(30, env));
});
