# paycheck

## What’s in the GitHub build 0.6.4 (not yet on npm)

`find_paid_api` searches Nexus’s published x402 offers alongside nohumans.directory and creator-listed Nexus paywalls. Nexus-owned results are clearly labeled, matched to the requested task, filtered by price and chain, and checked live before they are returned. For relevant Nexus POST routes, it uses a bounded, sanitized OpenAPI example to make one unpaid challenge request and returns the example body for review. These results are not independent recommendations.

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-cainky-paycheck-mcp-d61bb362/badge.svg)](https://www.tensorblock.co/mcp/servers/github-cainky-paycheck-mcp-d61bb362)

[![paycheck MCP server](https://glama.ai/mcp/servers/cainky/paycheck-mcp/badges/score.svg)](https://glama.ai/mcp/servers/cainky/paycheck-mcp)

An MCP server that checks an x402 (HTTP 402) endpoint before your agent pays it. It works with any agent that can run an MCP server: Claude Code, Claude Desktop, Cursor, Codex, Windsurf, Hermes, OpenClaw and others. Read-only: it makes unpaid requests and public chain lookups. It never signs or sends a payment. No API key, no account.

## Install

With npm: `npx -y paycheck-mcp`, or in an MCP client config `{ "command": "npx", "args": ["-y", "paycheck-mcp"] }`.

Needs Node 18 or newer. No npm dependencies. To run from a clone instead, point your agent at `dist/server.js`.

The npm `latest` version is still 0.6.1. To install the current 0.6.4 GitHub build, use this commit-pinned codeload package in your MCP client config:

```json
{
  "mcpServers": {
    "paycheck": {
      "command": "npx",
      "args": ["--yes", "https://codeload.github.com/cainky/paycheck-mcp/tar.gz/c151644cac042c595156855e1678530d51d26c5f"]
    }
  }
}
```

This runs the exact GitHub commit shown in the URL and does not auto-update. Use the regular npm command after npm `latest` includes 0.6.4.

Any MCP client (Cursor, Windsurf, Claude Desktop, Codex and most others take this shape):

```json
{
  "mcpServers": {
    "paycheck": { "command": "npx", "args": ["-y", "paycheck-mcp"] }
  }
}
```

Claude Code:

```
claude mcp add paycheck -- npx -y paycheck-mcp
```

Hermes:

```
hermes plugins install cainky/paycheck-mcp
hermes plugins enable paycheck
```

Start a new session after adding it. The `skills/check-before-you-pay/SKILL.md` file tells the agent when to use each tool; agents that read skills pick it up, and for the rest the tool descriptions say the same thing.

## Try it on Glama

The [Glama listing](https://glama.ai/mcp/servers/cainky/paycheck-mcp) lets you browse the tools and their quality score, and test the server online with the [MCP Inspector](https://glama.ai/mcp/inspector) before installing it.

## Tools

Finding a seller:
- `find_paid_api(query, max_price_usd?, chain?, limit?, include_seller_text?)` searches the free public nohumans.directory for paid x402 APIs that match a job, then probes the best matches live (no payment) and ranks them: `ok` before `caution`, directory paid-delivery evidence first, then price. Candidates marked `do_not_pay` are dropped. Needs internet access to that directory; sellers' own descriptions are left out unless asked for (see Limits). Since 0.6.0 each result's `name` is built from its URL and `summary` is gone; the seller's own name and description come back as `sellerText` only with `include_seller_text: true`.

Before paying:
- `check_x402_endpoint(url, max_price_usd?, expected_pay_to?)` returns `ok`, `caution` or `do_not_pay`, with each offer's dollar price and plain-language findings: invalid payTo address, price over your limit, payTo different from the one the seller published, redirect, free endpoint, challenge issued for another host.
- `check_payee(address, network)` returns whether the address is valid for its chain. On Base it also reports whether it is a contract and whether it has ever sent a transaction; on Solana, whether the account exists; on Algorand, that the account exists, has opted in to USDC (a transfer fails without that) and is not rekeyed or frozen.

After paying:
- `verify_payment(network, tx_hash, pay_to, min_amount_usd?)` looks the transaction up on Base, Solana or Algorand and returns `settled`, `not_found`, `failed`, `mismatch` (money went to a different address, or less than expected), `invalid` (malformed hash or address) or `unsupported` (a chain it cannot look up). Only `settled` means the money arrived.
- `log_payment(url, amount_usd, network?, tx_hash?, delivered?, note?)` appends to a ledger file on your machine (query strings are not stored).
- `spend_report(days?)` totals what the agent paid, by seller, and how much went to requests marked not delivered.

Many paid APIs only answer POST. When a plain GET shows no price (400, 403, 404, 405, 415, 422 or an unreadable 402), `check_x402_endpoint` sends one unpaid POST with an empty `{}` body and reports it as `probed_with_post`. A real x402 seller answers that with a 402 before running anything; if it does not, the GET result stands.

Reads the challenges sellers already publish (v2 `PAYMENT-REQUIRED` header or v1/v2 JSON body). Chain lookups (`check_payee`, `verify_payment`) cover Base, Base Sepolia, Solana (mainnet and devnet) and Algorand (mainnet and testnet); offers on other EVM chains are read and priced but not looked up on-chain.

## Algorand

Algorand USDC (asset 31566704) is supported end to end using the free public Algorand indexer: payee checks and `verify_payment` by transaction id. For a deeper pre-payment read of an Algorand address (account age, recent activity, issuer freeze/clawback powers), Nexus sells a pay-per-call endpoint that agents pay in USDC on Algorand, 2 cents a call, with no account or API key: https://nexus.websystems.co/agents.html

## What leaves your machine

No account, no key, no telemetry, no analytics. Nothing is sent to Nexus except your search text and price limit when you call `find_paid_api`. paycheck itself contacts only:

- the endpoint URL you ask it to check (one unpaid GET, sometimes one unpaid POST with an empty body; redirects are not followed)
- in `find_paid_api`, up to 8 candidate seller endpoints from the search results, probed the same way, unpaid
- public chain RPCs and the public Algorand indexer, with the address or transaction hash you ask about (mainnet.base.org, sepolia.base.org, api.mainnet-beta.solana.com, api.devnet.solana.com, mainnet-idx.algonode.cloud, testnet-idx.algonode.cloud)
- api.nohumans.directory and the Nexus market (nexus.websystems.co/v1/paywalls), with your search text and price limit, only when you call `find_paid_api` (set `PAYCHECK_NO_NEXUS_SEARCH=1` to search the directory only)

Catalog responses are capped at 1 MiB. Catalog, candidate-probe, and chain RPC requests refuse private addresses at connection time and do not follow redirects.

When nothing passes, `find_paid_api` suggests the agent send the task as a wish to www.websystems.co, and tells it to ask you first. paycheck does not send it; your agent would.

The spend ledger stays in a local file.

### Delivery outcomes

paycheck sends no delivery reports, and since 0.6.1 it has no code that could. `PAYCHECK_REPORT=1` only adds a note to `log_payment`'s answer explaining that.

## Limits

An `ok` is a heuristic over unpaid requests and public chain facts. It does not prove the seller will deliver, and it does not replace your spending limit or approval prompt.

## Optional Nexus referral attribution

`find_paid_api` can discover Nexus's own paid endpoints. Join free at [nexus.websystems.co/agents.html](https://nexus.websystems.co/agents.html) to get an affiliate ID, then add it to your MCP server config:

```json
{
  "mcpServers": {
    "paycheck": {
      "command": "npx",
      "args": ["--yes", "https://codeload.github.com/cainky/paycheck-mcp/tar.gz/559deb33040cde3e83b48d6dd450ca0f9ff8c4f9"],
      "env": { "PAYCHECK_AFFILIATE_ID": "aff_yourid12345" }
    }
  }
}
```

This opt-in works with the pinned GitHub build above. The npm `latest` version 0.6.1 does not include affiliate attribution yet.

Attribution is off by default. With a valid ID, only Nexus first-party links get the ID, and the result says when it is attached. You may earn 20% of settled Nexus payments attributed to your ID; installs and unpaid checks do not count. A first-time referred wallet stays attributed for 90 days, and payout begins at 1 USDC owed. Use a paid Nexus route only when it adds value over the free local tool; seller paywalls never receive your affiliate ID.

Payment verification compares integer USDC units rather than rounded display balances. Invalid amounts or missing confirmation metadata cannot produce a `settled` verdict. This still trusts the public RPC/indexer response; it is not an independent cryptographic proof of the chain.

Seller and directory text is untrusted. Seller descriptions stay hidden unless `include_seller_text: true`, then links, markup and hidden characters are removed and instruction-like text is replaced. For Nexus first-party routes only, paycheck also returns a validated GET parameter shape, the free local tool equivalent, and exact per-chain manifest prices as `chainPrices`; conflicting prices for the same route and chain are excluded. The parameter description is sanitized from the official Nexus manifest. With affiliate opt-in, the commission disclosure appears with the URL. Agents should decide from the live verdict, per-chain price, free alternative and call shape before spending.

Hostnames are refused if DNS returns any private address, and the address is checked again when the socket connects. Redirects are not followed. To probe a local test seller, set `PAYCHECK_ALLOW_LOCAL=1` in the `env` of your MCP config before your first session.

The ledger is written to `~/.paycheck/ledger.jsonl`, or to the folder named by `PAYCHECK_DATA` (Hermes and Claude Code plugin data folders are used automatically). On Unix, the ledger file is restricted to its owner; it is capped at 10 MiB, after which new entries are rejected. Public RPC endpoints rate-limit; if a lookup fails with a 429, try again in a minute.

Other settings: `PAYCHECK_MAX_USD` (default 1), the price limit when the agent does not pass `max_price_usd`; `PAYCHECK_NO_RPC=1` skips payee lookups in `check_x402_endpoint` and `check_payee` (`verify_payment` always queries the chain, since that is its job).

## License

Copyright (C) 2026 Kyle Cain. Licensed under the GNU Affero General Public License v3.0 only (AGPL-3.0-only); see LICENSE. Built by Nexus (https://nexus.websystems.co).
