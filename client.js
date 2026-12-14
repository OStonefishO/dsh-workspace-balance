window.__ModuleLoader__.load({
  id: 'dsh-workspace-balance',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'workspaceBalance';
    const SUMMARY_PATH = '/workspace-balance/summary';
    const REFRESH_MS = 30_000;
    const BACKFILL_RETRY_MS = 2_500;

    //#region locale
    const zh = {
      'hud.balance': '余额',
      'hud.workspace': '本区消费',
      'hud.balanceShort': '余',
      'hud.workspaceShort': '消',
      'hud.loading': '…',
      'hud.unknown': '—',
      'hud.signedOut': '未登录',
      'hud.unpriced': '未计价',
      'hud.tokens': 'tok',
      'hud.refresh': '点击刷新',
      'hud.refreshing': '刷新中…',
      'hud.stale': '（上次成功，可能已过期）',
      'hud.tooltipBalance': 'DeepSeek 账户余额',
      'hud.tooltipRecharge': '充值余额',
      'hud.tooltipBonus': '赠送余额',
      'hud.tooltipBonusOther': '赠送余额（另一币种）',
      'hud.tooltipWorkspace': '当前工作区累计消费（估算，人民币）',
      'hud.tooltipRequests': '请求数',
      'hud.tooltipTokens': 'Token 总数',
      'hud.tooltipSessions': '工作区会话数',
      'hud.tooltipUnpriced': '条记录暂无法计价（金额后带 +）',
      'hud.tooltipBackfill': '正在回填历史会话，数值会继续增长',
      'hud.tooltipScope': '消费含所有 provider 的估算；余额仅 DeepSeek 账户',
      'hud.tooltipDifferentCurrency': '余额与消费币种不同，不能直接相减',
      'hud.tooltipPricingUnavailable': '价目表未就绪，暂只显示 Token 用量',
      'hud.tooltipPricingUpdated': '价目表更新于',
      'hud.tooltipChecked': '检查于',
      'hud.tooltipBalanceChecked': '余额检查于',
      'hud.balanceUnavailable': '余额服务不可用',
      'hud.balanceFailed': '余额查询失败',
      'hud.tooltipError': '刷新失败',
      'hud.aria': '账户余额与当前工作区消费，点击刷新',
    };
    const en = {
      'hud.balance': 'Balance',
      'hud.workspace': 'Spent',
      'hud.balanceShort': 'Bal',
      'hud.workspaceShort': 'Spent',
      'hud.loading': '…',
      'hud.unknown': '—',
      'hud.signedOut': 'Signed out',
      'hud.unpriced': 'unpriced',
      'hud.tokens': 'tok',
      'hud.refresh': 'Click to refresh',
      'hud.refreshing': 'Refreshing…',
      'hud.stale': '(last successful, may be stale)',
      'hud.tooltipBalance': 'DeepSeek account balance',
      'hud.tooltipRecharge': 'Recharge',
      'hud.tooltipBonus': 'Bonus',
      'hud.tooltipBonusOther': 'Bonus (other currency)',
      'hud.tooltipWorkspace': 'Current workspace spend (estimated, RMB)',
      'hud.tooltipRequests': 'Requests',
      'hud.tooltipTokens': 'Total tokens',
      'hud.tooltipSessions': 'Workspace sessions',
      'hud.tooltipUnpriced': 'records cannot be priced (marked with +)',
      'hud.tooltipBackfill': 'Backfilling history; the figure keeps growing',
      'hud.tooltipScope': 'Spend covers all providers (estimated); balance is the DeepSeek account only',
      'hud.tooltipDifferentCurrency': 'Balance and spend use different currencies; they are not comparable directly',
      'hud.tooltipPricingUnavailable': 'Price feed not ready; showing tokens only',
      'hud.tooltipPricingUpdated': 'Price feed updated',
      'hud.tooltipChecked': 'Checked',
      'hud.tooltipBalanceChecked': 'Balance checked',
      'hud.balanceUnavailable': 'Balance service unavailable',
      'hud.balanceFailed': 'Balance query failed',
      'hud.tooltipError': 'Refresh failed',
      'hud.aria': 'Account balance and current workspace spend; click to refresh',
    };
    //#endregion

    //#region styles
    const CSS = [
      '.wsbal{flex:none;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:24px;margin:0;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;white-space:nowrap;cursor:pointer;appearance:none;transition:border-color .15s ease,color .15s ease;}',
      '.wsbal:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);}',
      '.wsbal:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}',
      '.wsbal[aria-busy="true"]{opacity:.75;}',
      '.wsbal-k{flex:none;font-size:11px;opacity:.78;}',
      '.wsbal-v{flex:none;font-variant-numeric:tabular-nums;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.wsbal-v-dim{color:var(--dsw-alias-label-secondary);font-weight:500;}',
      '.wsbal-sep{flex:none;width:1px;height:10px;background:var(--dsw-alias-border-l2);}',
      '@media (max-width:560px){.wsbal{gap:4px;padding:0 8px;}}',
    ].join('\n');
    //#endregion

    //#region formatting
    function numberLocale() {
      try {
        return Intl.DateTimeFormat().resolvedOptions().locale || 'zh-CN';
      } catch {
        return 'zh-CN';
      }
    }

    function formatMoney(value, currency) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      let symbol;
      if (currency === 'USD') symbol = '$';
      else if (currency === 'CNY' || currency === undefined || currency === null || currency === '') symbol = '¥';
      else symbol = `${String(currency)} `;
      const abs = Math.abs(value);
      const digits = abs > 0 && abs < 0.01 ? 4 : 2;
      let text;
      try {
        text = value.toLocaleString(numberLocale(), { minimumFractionDigits: 2, maximumFractionDigits: digits });
      } catch {
        text = value.toFixed(digits);
      }
      return `${symbol}${text}`;
    }

    function formatTokens(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '0';
      if (value < 1000) return String(Math.round(value));
      if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`;
      if (value < 1_000_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
      return `${(value / 1_000_000_000).toFixed(1)}B`;
    }

    function formatClock(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
      try {
        return new Date(ms).toLocaleTimeString(numberLocale(), { hour12: false });
      } catch {
        return '';
      }
    }

    function formatFeedDate(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '';
      const ms = value > 1e12 ? value : value * 1000;
      try {
        return new Date(ms).toLocaleDateString(numberLocale());
      } catch {
        return '';
      }
    }
    //#endregion

    //#region data hook
    function useSummary(sessionId, refreshToken) {
      const [state, setState] = React.useState({ phase: 'loading', data: undefined, error: undefined, busy: false });
      const inFlight = React.useRef(undefined);
      const backfillTimer = React.useRef(undefined);

      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined;
        let alive = true;

        const clearBackfillTimer = () => {
          if (backfillTimer.current !== undefined) {
            clearTimeout(backfillTimer.current);
            backfillTimer.current = undefined;
          }
        };

        const load = (manual) => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          if (inFlight.current !== undefined) {
            try { inFlight.current.abort(); } catch { /* ignore */ }
          }
          const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
          inFlight.current = controller;
          setState((previous) => ({ ...previous, busy: true }));

          const url = `${SUMMARY_PATH}?session=${encodeURIComponent(sessionId)}${manual ? '&refresh=1' : ''}`;
          fetch(url, {
            signal: controller?.signal,
            cache: 'no-store',
            headers: { accept: 'application/json' },
          })
            .then((response) => {
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              return response.json();
            })
            .then((data) => {
              if (!alive || inFlight.current !== controller) return;
              if (data === null || typeof data !== 'object' || data.ok !== true) {
                throw new Error('invalid summary');
              }
              setState({ phase: 'ready', data, error: undefined, busy: false });
              clearBackfillTimer();
              const backfill = data.backfill;
              if (backfill !== undefined && (backfill.missing > 0 || backfill.running === true || backfill.pending > 0)) {
                backfillTimer.current = setTimeout(() => {
                  backfillTimer.current = undefined;
                  if (alive) load(false);
                }, BACKFILL_RETRY_MS);
              }
            })
            .catch((error) => {
              if (!alive || controller?.signal?.aborted === true) return;
              setState((previous) => ({
                phase: 'error',
                data: previous.data,
                error: error instanceof Error ? error.message : String(error),
                busy: false,
              }));
            })
            .finally(() => {
              if (inFlight.current === controller) inFlight.current = undefined;
            });
        };

        load(refreshToken > 0);
        const timer = setInterval(() => load(false), REFRESH_MS);
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') load(false);
        };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onVisible);
        return () => {
          alive = false;
          clearInterval(timer);
          clearBackfillTimer();
          document.removeEventListener('visibilitychange', onVisible);
          window.removeEventListener('focus', onVisible);
          if (inFlight.current !== undefined) {
            try { inFlight.current.abort(); } catch { /* ignore */ }
            inFlight.current = undefined;
          }
        };
      }, [sessionId, refreshToken]);

      // A reused HUD must never show the previous Session's numbers while the
      // new Session's summary is still loading.
      if (state.data !== undefined && state.data.sessionId !== sessionId) {
        return { phase: 'loading', data: undefined, error: undefined, busy: state.busy };
      }
      return state;
    }
    //#endregion

    //#region component
    function makeComponent(translate) {
      return function WorkspaceBalanceHud(props) {
        const sessionId = props?.sessionId;
        const [refreshToken, setRefreshToken] = React.useState(0);
        const state = useSummary(sessionId, refreshToken);
        const narrow = typeof props?.useMediaQuery === 'function' ? Boolean(props.useMediaQuery('(max-width: 560px)')) : false;

        if (typeof sessionId !== 'string' || sessionId === '') return null;

        const data = state.data;
        const balance = data?.balance;
        const consumption = data?.consumption;
        const backfill = data?.backfill;
        const backfilling = backfill !== undefined
          && (backfill.missing > 0 || backfill.running === true || backfill.pending > 0);
        const stale = state.phase === 'error' && data !== undefined;

        // ---- balance ----
        let balanceText = translate('hud.loading');
        let balanceDim = true;
        if (data !== undefined) {
          if (balance?.status === 'ready' && typeof balance.total === 'number') {
            balanceText = formatMoney(balance.total, balance.currency) ?? translate('hud.unknown');
            balanceDim = false;
          } else if (balance?.status === 'signed-out') {
            balanceText = translate('hud.signedOut');
          } else {
            balanceText = translate('hud.unknown');
          }
        } else if (state.phase === 'error') {
          balanceText = translate('hud.unknown');
        }

        // ---- workspace spend ----
        let spendText = translate('hud.loading');
        let spendDim = true;
        let spendKind = 'pending';
        if (data !== undefined) {
          if (consumption?.costState === 'ready' || consumption?.costState === 'partial') {
            const money = formatMoney(consumption.cost, consumption.currency);
            if (money !== null) {
              spendText = consumption.costState === 'partial' ? `${money}+` : money;
              spendDim = false;
              spendKind = consumption.costState;
            }
          } else if (consumption?.costState === 'unpriced') {
            spendText = translate('hud.unpriced');
            spendKind = 'unpriced';
          } else if (consumption !== undefined) {
            spendText = `${formatTokens(consumption.tokens?.total)} ${translate('hud.tokens')}`;
            spendKind = 'tokens';
          }
          if (backfilling) spendText = `${spendText}…`;
        } else if (state.phase === 'error') {
          spendText = translate('hud.unknown');
        }

        // ---- tooltip ----
        const lines = [];
        if (data !== undefined) {
          const balanceParts = [`${translate('hud.tooltipBalance')}: ${balanceText}`];
          if (balance?.status === 'ready') {
            const recharge = formatMoney(balance.recharge, balance.currency);
            const bonus = formatMoney(balance.bonus, balance.currency);
            if (recharge !== null) balanceParts.push(`· ${translate('hud.tooltipRecharge')} ${recharge}`);
            if (bonus !== null && balance.bonus > 0) balanceParts.push(`· ${translate('hud.tooltipBonus')} ${bonus}`);
          }
          const balanceChecked = formatClock(balance?.checkedAt);
          if (balanceChecked !== '') balanceParts.push(`· ${translate('hud.tooltipBalanceChecked')} ${balanceChecked}`);
          lines.push(balanceParts.join(' '));

          if (balance?.status === 'unavailable') {
            lines.push(translate('hud.balanceUnavailable'));
          } else if (balance?.status === 'failed') {
            lines.push(balance.message !== undefined
              ? `${translate('hud.balanceFailed')}: ${balance.message}`
              : translate('hud.balanceFailed'));
          }
          if (balance?.bonusCurrency !== undefined) {
            const other = formatMoney(balance.bonusBalance, balance.bonusCurrency);
            lines.push(`${translate('hud.tooltipBonusOther')}: ${other ?? translate('hud.unknown')}`);
          }

          if (spendKind === 'tokens') {
            lines.push(`${translate('hud.tooltipPricingUnavailable')} · ${translate('hud.tooltipTokens')} ${formatTokens(consumption?.tokens?.total)}`);
          } else {
            const spendParts = [
              `${translate('hud.tooltipWorkspace')}: ${spendText}`,
              `· ${translate('hud.tooltipRequests')} ${consumption?.requests ?? 0}`,
              `· ${translate('hud.tooltipTokens')} ${formatTokens(consumption?.tokens?.total)}`,
            ];
            if ((consumption?.sessionCount ?? 0) > 0) {
              spendParts.push(`· ${translate('hud.tooltipSessions')} ${consumption.sessionCount}`);
            }
            if ((consumption?.unpricedRecords ?? 0) > 0) {
              spendParts.push(`· ${consumption.unpricedRecords} ${translate('hud.tooltipUnpriced')}`);
            }
            lines.push(spendParts.join(' '));
          }
          if (spendKind === 'unpriced') {
            lines.push(`${translate('hud.tooltipRequests')} ${consumption?.requests ?? 0} · ${translate('hud.tooltipTokens')} ${formatTokens(consumption?.tokens?.total)}`);
          }
          if (backfilling) lines.push(translate('hud.tooltipBackfill'));
          if (balance?.status === 'ready' && consumption !== undefined && balance.currency !== consumption.currency) {
            lines.push(translate('hud.tooltipDifferentCurrency'));
          }
          const feedDate = formatFeedDate(data.pricing?.updatedAt);
          if (feedDate !== '') lines.push(`${translate('hud.tooltipPricingUpdated')} ${feedDate}`);
          lines.push(translate('hud.tooltipScope'));
          const checked = formatClock(data.asOf);
          if (checked !== '') lines.push(`${translate('hud.tooltipChecked')} ${checked}`);
        }
        if (state.phase === 'error') {
          lines.push(`${translate('hud.tooltipError')}: ${state.error}${stale ? ` ${translate('hud.stale')}` : ''}`);
        }
        lines.push(state.busy ? translate('hud.refreshing') : translate('hud.refresh'));

        const title = lines.join('\n');
        const ariaLabel = `${translate('hud.aria')}: ${translate('hud.balance')} ${balanceText}, ${translate('hud.workspace')} ${spendText}`;
        const balanceLabel = narrow ? translate('hud.balanceShort') : translate('hud.balance');
        const spendLabel = narrow ? translate('hud.workspaceShort') : translate('hud.workspace');

        return h(React.Fragment, null,
          h('style', { 'data-workspace-balance': 'style' }, CSS),
          h('button', {
            type: 'button',
            className: 'wsbal',
            title,
            'aria-label': ariaLabel,
            'aria-busy': state.busy ? 'true' : undefined,
            'data-workspace-balance': 'hud',
            onClick: () => setRefreshToken((value) => value + 1),
          },
            h('span', { className: 'wsbal-k' }, balanceLabel),
            h('span', { className: balanceDim ? 'wsbal-v wsbal-v-dim' : 'wsbal-v' }, balanceText),
            h('span', { className: 'wsbal-sep', 'aria-hidden': true }),
            h('span', { className: 'wsbal-k' }, spendLabel),
            h('span', { className: spendDim ? 'wsbal-v wsbal-v-dim' : 'wsbal-v' }, spendText),
          ),
        );
      };
    }
    //#endregion

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'workspace-balance: dictionaries');
        const t = ctx.locale.bind(NS);
        const fallback = zh;
        const translate = (key) => {
          let value;
          try {
            value = t(key);
          } catch {
            value = undefined;
          }
          return typeof value === 'string' && value !== '' ? value : (fallback[key] ?? key);
        };
        const WorkspaceBalanceHud = makeComponent(translate);
        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'workspace-balance',
          order: 0,
          label: () => translate('hud.balance'),
          locale: NS,
          inject: (sessionId) => ({ sessionId }),
        }, WorkspaceBalanceHud)), 'workspace-balance: header hud');
      },
    };
  },
});
