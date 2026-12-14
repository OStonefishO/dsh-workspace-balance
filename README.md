# dsh-workspace-balance

English | [中文](README.zh.md)

A DeepSeek Harness (DSH) plugin that shows two figures at the right end of every Session header:

- **Balance** — the signed-in DeepSeek account's total wallet balance (recharge + bonus), read through the Host `deepseekAccount` service.
- **Spent** — the accumulated consumption of this one workspace window (the current Session), estimated locally in RMB from **this Session's own** token usage and a public price feed. Other Sessions in the same directory are not included.

The header entry is a compact pill (`Balance ¥12.34 | Spent ¥0.56`). Hover it for a breakdown (wallets, requests, tokens, check time, price-feed date); click it to refresh (which also re-fetches the price feed, throttled to once per 30 seconds). It polls every 30 seconds and refreshes when the page becomes visible or the window regains focus. In narrow layouts (≤560px) the labels shorten to `Bal` / `Spent`.

**The first time a Session window is viewed**, that Session's own history is backfilled in the background (its log only). While that runs the spend figure ends in `…`, the HUD re-polls every 2.5 seconds, and the tooltip says the history is still being backfilled; the figure settles when it finishes. A Session with no history to backfill never shows that state.

## Install

1. Open **Plugins** in DSH and choose **Add plugin**, then select this directory (or link it into the profile).
2. Enable the **Workspace balance** row and open a new Session. The pill appears beside the existing header utilities.

Requirements: DSH `^0.3.0-rc.2`. The balance figure needs a signed-in DeepSeek account (`deepseek-account` provider). When signed out the pill shows `Signed out`; when the balance service is absent or the query fails the pill shows `—` and the tooltip names the reason ("balance service unavailable" or "balance query failed" with the error). The workspace figure keeps working in all those cases.

## How the workspace figure is computed

- Usage comes only from **this one Session's** durable events (`assistant/message` and `compaction/summary`). On its first view that Session's own log is backfilled once from `sessionQuery.readSession()`, skipping inherited fork history. Other Sessions in the same directory are not included; subagent Sessions (different session ids) are not included either.
- The Session header's `cwd` identifies which directory the window belongs to; it does not affect what is counted.
- Cost = input, output, cache-read, and cache-write tokens priced at the feed's per-million RMB rates, with the feed's dated time rules, context tiers, daily peak/off-peak slots, and calendars applied (`lib/pricing.js`).
- The price feed defaults to the public mirrors used by the DSH token-usage ecosystem (`gitee.com/oyw125/model-price-table`, `LaoYueHanNi/model-price-table`). It is cached for 24 hours in the data directory; the plugin first reuses a cached `token-usage/pricing.ccsa.json` when present. No feed is required when a cached copy exists. A missing feed is retried in the background every 60 seconds; the tooltip's "price feed updated" line shows its date.
- Models absent from the feed are still counted in tokens but not in money:
  - some records unpriced → the money figure ends in `+` and the tooltip names the unpriced record count;
  - all records unpriced → the pill shows `unpriced`, never `¥0.00`;
  - no feed at all → the pill shows the token total (`1.2M tok`) and the tooltip says the price feed is not ready.
- A failed refresh (for example a network blip) keeps the last good numbers and appends "refresh failed" / "last successful, may be stale" to the tooltip; only a HUD that never loaded shows `—`.

## Currency and scope

- The balance picks one primary wallet: CNY first, else USD, else the first usable currency. A bonus wallet is added to the total **only when it shares the primary wallet's currency**; a bonus in another currency is listed separately in the tooltip ("bonus (other currency)") and never summed in.
- Workspace spend is always RMB (the feed's currency must be RMB). When the balance currency differs from the spend currency the tooltip says they are not directly comparable.
- "Spent" is the **cumulative estimate** of this one Session (its own backfilled history included) — not the provider's final bill. Other Sessions in the same directory are not included. The tooltip notes that spend covers this one Session only (estimated) while the balance is the DeepSeek account only. "Checked" is when the response was produced; "balance checked" is when the cached balance result was obtained (balance cache 15 seconds).

## Data and privacy

Everything lives under `$DSH_HOME/workspace-balance/`:

| File | Contents |
| --- | --- |
| `usage.jsonl` | Deduplicated per-request usage records: session id, cwd, time, model, provider, four token counts. |
| `state.json` | Folded Session cwds and the set of Sessions whose logs have been backfilled. |
| `pricing.json` | The last fetched public price feed. |

No usage or prompt content leaves the machine. Outbound requests are only the public price-feed fetches (when the cache is missing, older than 24 hours, or triggered by a manual refresh/backoff retry) and the Host's own DeepSeek balance query. Turning the plugin off removes the header pill; the stored files stay until deleted.

## Known limitations

- The balance covers the signed-in DeepSeek account only; other providers are not queried.
- Consumption is a local estimate, not the provider's final bill. Cache pricing, peak windows, and unknown aliases depend on the public feed.
- History is only as complete as what the Session logs retain; usage from Sessions that were deleted from disk cannot be reconstructed. Live recording starts when the plugin activates. With several Sessions in one directory, each window shows its own consumption.
- The header pill is a single-line component and does not open a panel; details live in the native `title` tooltip, which touch and keyboard users cannot fully read (kept out of the header flow intentionally; a popover would be a separate follow-up).
- Rendered appearance (light/dark contrast, narrow-layout spacing) was not visually verified in this environment.

## Development

```sh
node --test tests/
```

Tests cover usage normalization and event records, cwd/worktree folding, pricing resolution (peak windows, calendars, context rules), the Host end-to-end route (live events, backfill, fork skipping, balance aggregation, unpriced state, currency isolation), and the Client HUD with a React stand-in (loading, ready, backfilling, all-unpriced, failure retaining old numbers, narrow labels, session-switch guard).

## License

MIT. The pricing resolver is an independent compact implementation whose rule set mirrors the public DSH token-usage ecosystem's feed semantics.
