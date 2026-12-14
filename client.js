window.__ModuleLoader__.load({
  id: 'dsh-workspace-balance',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'workspaceBalance';
    const SUMMARY_PATH = '/workspace-balance/summary';
    const REFRESH_MS = 30_000;

    //#region locale
    const zh = {
      'hud.balance': '余额',
      'hud.workspace': '本区',
      'hud.loading': '…',
      'hud.unknown': '—',
      'hud.signedOut': '未登录',
      'hud.tokens': 'tok',
      'hud.refresh': '点击刷新',
      'hud.balanceTitle': 'DeepSeek 账户余额',
      'hud.workspaceTitle': '当前工作区（本会话所属目录）的累计消费',
      'hud.tooltipBalance': 'DeepSeek 账户余额',
      'hud.tooltipRecharge': '充值余额',
      'hud.tooltipBonus': '赠送余额',
      'hud.tooltipWorkspace': '当前工作区累计消费（估算，人民币）',
      'hud.tooltipRequests': '请求数',
      'hud.tooltipTokens': 'Token 总数',
      'hud.tooltipSessions': '工作区会话数',
      'hud.tooltipUnpriced': '条记录暂无法计价',
      'hud.tooltipUpdated': '更新于',
      'hud.tooltipError': '刷新失败',
      'hud.aria': '账户余额与当前工作区消费，点击刷新',
    };
    const en = {
      'hud.balance': 'Balance',
      'hud.workspace': 'Workspace',
      'hud.loading': '…',
      'hud.unknown': '—',
      'hud.signedOut': 'Signed out',
      'hud.tokens': 'tok',
      'hud.refresh': 'Click to refresh',
      'hud.balanceTitle': 'DeepSeek account balance',
      'hud.workspaceTitle': 'Accumulated consumption of this workspace (the session directory)',
      'hud.tooltipBalance': 'DeepSeek account balance',
      'hud.tooltipRecharge': 'Recharge wallet',
      'hud.tooltipBonus': 'Bonus wallet',
      'hud.tooltipWorkspace': 'Current workspace consumption (estimated, RMB)',
      'hud.tooltipRequests': 'Requests',
      'hud.tooltipTokens': 'Total tokens',
      'hud.tooltipSessions': 'Workspace sessions',
      'hud.tooltipUnpriced': 'records currently unpriced',
      'hud.tooltipUpdated': 'Updated',
      'hud.tooltipError': 'Refresh failed',
      'hud.aria': 'Account balance and current workspace consumption; click to refresh',
    };
    //#endregion

    //#region styles
    const CSS = [
      '.wsbal{flex:none;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:24px;margin:0;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;white-space:nowrap;cursor:pointer;appearance:none;transition:border-color .15s ease,color .15s ease;}',
      '.wsbal:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);}',
      '.wsbal:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;}',
      '.wsbal-k{flex:none;font-size:11px;opacity:.75;}',
      '.wsbal-v{flex:none;font-variant-numeric:tabular-nums;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.wsbal-v-dim{color:var(--dsw-alias-label-secondary);font-weight:500;}',
      '.wsbal-sep{flex:none;width:1px;height:10px;background:var(--dsw-alias-border-l2);}',
      '@media (max-width:560px){.wsbal-k{display:none;}.wsbal{gap:4px;padding:0 8px;}}',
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
      const symbol = currency === 'USD' ? '$' : '¥';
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
    //#endregion

    //#region data hook
    function useSummary(sessionId, nonce) {
      const [state, setState] = React.useState({ phase: 'loading', data: undefined, error: undefined });
      const inFlight = React.useRef(undefined);

      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined;
        let alive = true;

        const load = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          if (inFlight.current !== undefined) {
            try { inFlight.current.abort(); } catch { /* ignore */ }
          }
          const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
          inFlight.current = controller;
          const url = `${SUMMARY_PATH}?session=${encodeURIComponent(sessionId)}`;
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
              setState({ phase: 'ready', data, error: undefined });
            })
            .catch((error) => {
              if (!alive || controller?.signal?.aborted === true) return;
              setState((previous) => ({
                phase: 'error',
                data: previous.data,
                error: error instanceof Error ? error.message : String(error),
              }));
            })
            .finally(() => {
              if (inFlight.current === controller) inFlight.current = undefined;
            });
        };

        load();
        const timer = setInterval(load, REFRESH_MS);
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') load();
        };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onVisible);
        return () => {
          alive = false;
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
          window.removeEventListener('focus', onVisible);
          if (inFlight.current !== undefined) {
            try { inFlight.current.abort(); } catch { /* ignore */ }
            inFlight.current = undefined;
          }
        };
      }, [sessionId, nonce]);

      return state;
    }
    //#endregion

    //#region component
    function makeComponent(translate) {
      return function WorkspaceBalanceHud(props) {
        const sessionId = props?.sessionId;
        const [nonce, setNonce] = React.useState(0);
        const state = useSummary(sessionId, nonce);

        if (typeof sessionId !== 'string' || sessionId === '') return null;

        const data = state.data;
        const balance = data?.balance;
        const consumption = data?.consumption;

        let balanceText = translate('hud.loading');
        let balanceDim = true;
        if (state.phase === 'error') {
          balanceText = translate('hud.unknown');
        } else if (data !== undefined) {
          if (balance?.status === 'ready' && typeof balance.total === 'number') {
            balanceText = formatMoney(balance.total, balance.currency) ?? translate('hud.unknown');
            balanceDim = false;
          } else if (balance?.status === 'signed-out') {
            balanceText = translate('hud.signedOut');
          } else {
            balanceText = translate('hud.unknown');
          }
        }

        let spendText = translate('hud.loading');
        let spendDim = true;
        if (state.phase === 'error') {
          spendText = translate('hud.unknown');
        } else if (data !== undefined) {
          if (consumption?.costState === 'ready' || consumption?.costState === 'partial') {
            const money = formatMoney(consumption.cost, consumption.currency);
            if (money !== null) {
              spendText = consumption.costState === 'partial' ? `${money}+` : money;
              spendDim = false;
            }
          } else if (consumption !== undefined) {
            // Pricing unavailable: still show the workspace's token total.
            spendText = `${formatTokens(consumption.tokens?.total)} ${translate('hud.tokens')}`;
          }
        }

        const lines = [];
        if (data !== undefined) {
          const balanceParts = [translate('hud.tooltipBalance'), balanceText];
          if (balance?.status === 'ready') {
            const recharge = formatMoney(balance.recharge, balance.currency);
            const bonus = formatMoney(balance.bonus, balance.currency);
            if (recharge !== null) balanceParts.push(`· ${translate('hud.tooltipRecharge')} ${recharge}`);
            if (bonus !== null && balance.bonus > 0) balanceParts.push(`· ${translate('hud.tooltipBonus')} ${bonus}`);
          }
          lines.push(balanceParts.join(' '));

          const spendParts = [
            `${translate('hud.tooltipWorkspace')}: ${spendText}`,
            `· ${translate('hud.tooltipRequests')} ${consumption?.requests ?? 0}`,
            `· ${translate('hud.tooltipTokens')} ${formatTokens(consumption?.tokens?.total)}`,
          ];
          if ((consumption?.unpricedRecords ?? 0) > 0) {
            spendParts.push(`· ${consumption.unpricedRecords} ${translate('hud.tooltipUnpriced')}`);
          }
          if ((consumption?.sessionCount ?? 0) > 0) {
            spendParts.push(`· ${translate('hud.tooltipSessions')} ${consumption.sessionCount}`);
          }
          lines.push(spendParts.join(' '));

          const clock = formatClock(data.asOf);
          if (clock !== '') lines.push(`${translate('hud.tooltipUpdated')} ${clock}`);
        }
        if (state.phase === 'error') {
          lines.push(`${translate('hud.tooltipError')}: ${state.error}`);
        }
        lines.push(translate('hud.refresh'));

        const title = lines.join('\n');

        return h('button', {
          type: 'button',
          className: 'wsbal',
          title,
          'aria-label': title,
          'data-workspace-balance': 'hud',
          onClick: () => setNonce((value) => value + 1),
        },
          h('style', { 'data-workspace-balance': 'style' }, CSS),
          h('span', { className: 'wsbal-k' }, translate('hud.balance')),
          h('span', { className: balanceDim ? 'wsbal-v wsbal-v-dim' : 'wsbal-v' }, balanceText),
          h('span', { className: 'wsbal-sep', 'aria-hidden': true }),
          h('span', { className: 'wsbal-k' }, translate('hud.workspace')),
          h('span', { className: spendDim ? 'wsbal-v wsbal-v-dim' : 'wsbal-v' }, spendText),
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
