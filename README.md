# dsh-workspace-balance

English | [中文](README.zh.md)

A DeepSeek Harness (DSH) plugin that shows two figures at the right end of every Session header:

- **Balance** — the signed-in DeepSeek account's total wallet balance (recharge + bonus), read through the Host `deepseekAccount` service.
- **Workspace** — the accumulated consumption of the current workspace (the directory in the Session header's `cwd`), estimated locally in RMB from Session-log token usage and a public price feed.

The header entry is a compact pill (`Balance ¥12.34 | Workspace ¥0.56`). Hover it for a breakdown (wallets, requests, tokens, session count, update time); click it to refresh. It polls every 30 seconds and refreshes when the page becomes visible again.

## Install

1. Open **Plugins** in DSH and choose **Add plugin**, then select this directory (or link it into the profile).
2. Enable the **Workspace balance** row and open a new Session. The pill appears beside the existing header utilities.

Requirements: DSH `^0.3.0-rc.2`. The balance figure needs a signed-in DeepSeek account (`deepseek-account` provider). When the account service is absent or signed out, the plugin shows `—` / `未登录` and keeps the workspace figure working.

## How the workspace figure is computed

- Usage is observed from durable Session events (`assistant/message` and `compaction/summary`). On the first view of a workspace, missing history is backfilled once per Session from `sessionQuery.readSession()`, skipping inherited fork history. Subagent Sessions whose header `cwd` matches the workspace are included.
- Worktree checkouts under `<repo>/.dsh/gitworktree/<branch>` fold onto `<repo>`, so a worktree Session counts toward its repository workspace.
- Cost = input, output, cache-read, and cache-write tokens priced at the feed's per-million RMB rates, with the feed's dated time rules, context tiers, daily peak/off-peak slots, and calendars applied (`lib/pricing.js`).
- The price feed defaults to the public mirrors used by the DSH token-usage ecosystem (`gitee.com/oyw125/model-price-table`, `LaoYueHanNi/model-price-table`). It is cached for 24 hours in the data directory; the plugin first reuses a cached `token-usage/pricing.ccsa.json` when present. No feed is required when a cached copy exists.
- Models absent from the feed are still counted in tokens but not in money. In that case the pill shows the money figure with a `+` and the tooltip names the unpriced record count; with no feed at all the pill shows the token total (`1.2M tok`).

## Data and privacy

Everything lives under `$DSH_HOME/workspace-balance/`:

| File | Contents |
| --- | --- |
| `usage.jsonl` | Deduplicated per-request usage records: session id, cwd, time, model, provider, four token counts. |
| `state.json` | Folded Session cwds and the set of Sessions whose logs have been backfilled. |
| `pricing.json` | The last fetched public price feed. |

No usage or prompt content leaves the machine. Outbound requests are only the public price-feed fetches (when the cache is missing or older than 24 hours) and the Host's own DeepSeek balance query. Turning the plugin off removes the header pill; the stored files stay until deleted.

## Known limitations

- The balance covers the signed-in DeepSeek account only; other providers are not queried.
- Consumption is a local estimate, not the provider's final bill. Cache pricing, peak windows, and unknown aliases depend on the public feed.
- History is only as complete as what the Session logs retain; usage from Sessions that were deleted from disk cannot be reconstructed. Live recording starts when the plugin activates.
- The header pill is a single-line component and does not open a panel; the tooltip carries the detail.

## Development

```sh
node --test tests/
```

Tests cover usage normalization and event records, cwd/worktree folding, pricing resolution (peak windows, calendars, context rules), and the Client HUD registration/rendering paths with a React stand-in.

## License

MIT. The pricing resolver is an independent compact implementation whose rule set mirrors the public DSH token-usage ecosystem's feed semantics.
