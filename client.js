window.__ModuleLoader__.load({
  id: 'dsh-plugin-sync',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const PANEL_KEY = 'dsh-sync';

    const box = {
      padding: '24px 28px',
      maxWidth: 760,
      color: 'var(--dsw-alias-text-primary, #1f2328)',
      font: '14px/1.7 system-ui, -apple-system, "Segoe UI", sans-serif',
    };
    const card = {
      border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.12))',
      borderRadius: 12,
      padding: '16px 18px',
      marginTop: 16,
      background: 'var(--dsw-alias-surface, transparent)',
    };
    const btn = {
      padding: '8px 16px',
      borderRadius: 8,
      border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))',
      background: 'var(--dsw-alias-surface-strong, transparent)',
      color: 'inherit',
      cursor: 'pointer',
      fontSize: 14,
    };
    const dim = { color: 'var(--dsw-alias-text-secondary, #6b7280)', fontSize: 13 };
    const hint = { ...dim, marginTop: 4, lineHeight: 1.6 };
    const ol = { margin: '8px 0 0', paddingLeft: 20, ...dim };
    const code = {
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      fontSize: 12,
      background: 'var(--dsw-alias-surface-strong, rgba(0,0,0,.05))',
      padding: '1px 5px',
      borderRadius: 4,
      wordBreak: 'break-all',
    };

    const ACTION_TEXT = {
      idle: '空闲（还没动过）',
      packed: '刚导出（包已生成）',
      installed: '刚恢复（数据已替换）',
    };

    function fmtBytes(n) {
      if (!n && n !== 0) return '-';
      if (n > 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
      if (n > 1024) return (n / 1024).toFixed(1) + ' KB';
      return n + ' B';
    }

    function fmtTime(iso) {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const p = (n) => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    function fmtClock(d) {
      if (!d) return '';
      const p = (n) => String(n).padStart(2, '0');
      return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
    }

    function SyncGlyph() {
      return h('svg', {
        viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': true,
        style: { display: 'block' },
      },
        h('path', {
          d: 'M4 7h11l-2.5-2.5M20 17H9l2.5 2.5',
          fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        }));
    }

    function SyncPage() {
      const [st, setSt] = React.useState(null);
      const [busy, setBusy] = React.useState('');
      const [msg, setMsg] = React.useState('');
      const [loadedAt, setLoadedAt] = React.useState(null);
      const [connBusy, setConnBusy] = React.useState('');

      const load = React.useCallback(() => {
        fetch('/api/dsh-sync/status', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((d) => { setSt(d); setLoadedAt(new Date()); })
          .catch(() => {});
      }, []);

      React.useEffect(() => {
        load();
        const t = setInterval(load, 5000);
        return () => clearInterval(t);
      }, [load]);

      const act = (name) => {
        if (name === 'import' && !window.confirm(
          '「从中转盘恢复」会用包里的数据覆盖这台机器现在的鱼社存档。\n' +
          '旧数据会先自动备份，不满意可以回滚。\n\n' +
          '建议先把鱼设成「歇着」，再点恢复。继续吗？')) return;
        setBusy(name);
        setMsg('');
        fetch('/api/dsh-sync/' + name, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
          .then((r) => r.json())
          .then((j) => setMsg(j.ok
            ? (name === 'export' ? '已导出并校验通过，包在中转盘里' : '已恢复，原数据已备份')
            : ('失败：' + (j.error || j.step || '未知错误'))))
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); load(); });
      };

      const conn = (st && st.conn) || {};
      const connAction = (name) => {
        setConnBusy(name);
        setMsg('');
        fetch('/api/dsh-sync/' + name, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
          .then((r) => r.json())
          .then((j) => {
            if (!j.ok) setMsg('失败：' + (j.error || '连接没起来'));
            else if (name === 'connect') setMsg(j.conn && j.conn.peerConnected ? '已连接' : '本机起来了，等另一台也点「开始连接」');
            else setMsg('已断开');
            load();
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => setConnBusy(''));
      };

      const state = (st && st.state) || {};
      const packs = (st && st.packages) || [];
      const cfg = (st && st.config) || {};
      const actionText = ACTION_TEXT[state.lastAction] || String(state.lastAction || 'idle');

      return h('div', { style: { ...box, height: '100%', overflowY: 'auto', boxSizing: 'border-box' } },
        h('h2', { style: { margin: '0 0 4px', fontSize: 20 } }, '双端同步'),
        h('div', { style: dim }, '把「这台机器的鱼社存档」打包寄出去，或者把「另一台机器寄来的存档」收到这台机器。两台机器不能同时养鱼，所以用导出/恢复来交接。'),

        h('div', { style: card },
          h('b', null, '它管什么'),
          h('div', { style: hint },
            '只打包鱼社存档（', h('span', { style: code }, '~/.dsh/storages/dsh-yushe'), '，19 个文件）：鱼池、当前这条鱼、鱼社里的记忆、日记草稿、足迹、零花钱、上网习惯、B站互动缓存。'),
          h('div', { style: hint },
            h('b', null, '不管：'), 'DSH 长期记忆（', h('span', { style: code }, '~/.dsh/memories'), '）、插件本体、大飞鱼/QQ 网关的配置、聊天记录、B站登录凭证——这些不跟着包走，两台各自装、各自配。'),
          h('div', { style: hint },
            h('b', null, '和邻居的分工：'), '鱼社（dsh-plugin-yushe）负责养鱼，本插件负责把鱼搬走；插件本体从 GitHub 安装，不用存档搬。')),

        h('div', { style: card },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('b', null, '连接：'),
            h('span', { style: { color: conn.peerConnected ? '#2d7d46' : (conn.running ? '#b8860b' : '#c0392b') } },
              conn.peerConnected ? '已连接' : (conn.running ? '本机已开，等另一台' : '未连接'))),
          h('div', { style: hint },
            '同步进程只在你要搬运时才启动，平时不跑、不占电。',
            h('br'), '两端都点「开始连接」，互相连上变「已连接」，就能转包了。'),
          conn.running && conn.peers && conn.peers.length
            ? h('div', { style: hint },
              '对端：', conn.peers.map((p, i) => h('span', { key: p.id },
                (i ? '，' : ''), p.short, p.connected ? '（在线' + (p.address ? ' ' + p.address : '') + '）' : '（离线）')))
            : null,
          h('div', { style: { marginTop: 12, display: 'flex', gap: 10, flexWrap: 'wrap' } },
            h('button', {
              style: btn,
              disabled: !!connBusy,
              onClick: () => connAction('connect'),
            }, connBusy === 'connect' ? '连接中…' : '开始连接'),
            h('button', {
              style: btn,
              disabled: !!connBusy || !conn.running,
              onClick: () => connAction('disconnect'),
            }, connBusy === 'disconnect' ? '断开中…' : '断开')),
          h('div', { style: { ...hint, marginTop: 8 } },
            '连上以后：先「导出到中转盘」，等包传到对面，再到对面点「从中转盘恢复」。')),

        h('div', { style: card },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
            h('div', null,
              h('div', null, h('b', null, '当前状态：'), actionText),
              h('div', { style: { ...dim, marginTop: 2 } },
                '最后刷新：', loadedAt ? fmtClock(loadedAt) : '…', '（每 5 秒自动刷一次）')),
            h('button', {
              style: btn,
              disabled: !!busy,
              onClick: () => { setMsg(''); load(); },
            }, '刷新')),
          h('div', { style: hint },
            '状态含义：', h('b', null, '空闲'), ' = 还没动过；', h('b', null, '刚导出'), ' = 刚打好包；', h('b', null, '刚恢复'), ' = 刚把包换进来。'),
          h('div', { style: hint },
            'epoch ', String(state.epoch || 0), ' = 这台机器「累计导出过几次」（只是编号，用来对包和备份，不是鱼的数据；两台各算各的，对不上是正常的）。'),
          h('div', { style: { ...dim, marginTop: 6 } }, h('b', null, '本机存档：'), h('span', { style: code }, cfg.source || '-')),
          h('div', { style: { ...dim, marginTop: 2 } }, h('b', null, '中转盘：'), h('span', { style: code }, cfg.transit || '-')),

          h('div', { style: { marginTop: 16, display: 'flex', flexWrap: 'wrap', gap: 24 } },
            h('div', { style: { flex: '1 1 300px' } },
              h('button', { style: btn, disabled: !!busy, onClick: () => act('export') },
                busy === 'export' ? '导出中…' : '导出到中转盘'),
              h('div', { style: hint },
                h('b', null, '做什么：'), '把本机存档打包、校验，放进中转盘，等另一台机器来收。',
                h('br'), h('b', null, '会改数据吗：'), '不会。只读，随时可以点。',
                h('br'), h('b', null, '什么时候点：'), '「这台机器」是新的、想交给另一台的时候。')),
            h('div', { style: { flex: '1 1 300px' } },
              h('button', { style: btn, disabled: !!busy, onClick: () => act('import') },
                busy === 'import' ? '恢复中…' : '从中转盘恢复'),
              h('div', { style: hint },
                h('b', null, '做什么：'), '拿中转盘里最新的包，覆盖本机存档，让两台变成同一条鱼。',
                h('br'), h('b', null, '会改数据吗：'), '会。覆盖前自动备份到 ', h('span', { style: code }, cfg.backup || '-'), '，不满意能回滚。',
                h('br'), h('b', null, '什么时候点：'), '另一台刚导出、包已经传到本机中转盘的时候。'))),
          msg ? h('div', { style: { marginTop: 14, color: msg.startsWith('失败') ? '#c0392b' : '#2d7d46' } }, msg) : null),

        h('div', { style: card },
          h('b', null, '怎么用（四步）'),
          h('ol', { style: ol },
            h('li', null, '在「你现在用的那台」点「导出到中转盘」——把当前存档寄出去。只读，那台自己不会变。'),
            h('li', null, '等包同步到另一台（两边都开着 Syncthing，同一个 WiFi 下几秒钟）。'),
            h('li', null, '在「你要接手的那台」，先在鱼社里让鱼「歇着」，再点「从中转盘恢复」。'),
            h('li', null, '接手的那台成为活的；原来那台把鱼社停掉（或让鱼歇着），别两边同时开。')),
          h('div', { style: { ...hint, marginTop: 10 } },
            h('b', null, '举例：'), '手机 → 电脑 = 手机点「导出」、电脑点「恢复」；电脑 → 手机就反过来。'),
          h('div', { style: { ...hint, marginTop: 6 } },
            '数据线不需要——包是靠 Syncthing 走网络的（同一 WiFi 或中转服务器）。数据线只在「第一次把插件装到手机」时用一下。')),

        h('div', { style: card },
          h('b', null, '中转盘里的包'),
          packs.length === 0
            ? h('div', { style: { ...dim, marginTop: 6 } }, '还没有包。点上面的「导出到中转盘」就会有一个。')
            : packs.map((p, i) => h('div', {
                key: p.name,
                style: { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderTop: '1px solid var(--dsw-alias-border, rgba(0,0,0,.08))' },
              },
                h('div', { style: { minWidth: 0 } },
                  h('div', { style: { wordBreak: 'break-all' } },
                    p.name,
                    i === 0 ? h('span', { style: { marginLeft: 8, color: '#2d7d46', fontSize: 12 } }, '← 最新') : null),
                  h('div', { style: dim }, '打包时间：' + fmtTime(p.at))),
                h('div', { style: { ...dim, whiteSpace: 'nowrap' } }, fmtBytes(p.size))))),

        h('div', { style: { ...hint, marginTop: 10 } },
          '这边有、另一台没有？先等十几秒再点「刷新」；还不出现就是另一台的 Syncthing 没在跑，把它开起来再等。'),

        h('div', { style: { ...dim, marginTop: 12 } },
          '包的内容：鱼社存档（不含 B站 登录凭证），带每个文件的校验值。中转盘和备份目录都在 .dsh 下。'));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_KEY }, SyncPage));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_KEY, order: 5, label: () => '双端同步',
        }, SyncGlyph));
      },
    };
  },
});
