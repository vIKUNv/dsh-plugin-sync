window.__ModuleLoader__.load({
  id: 'dsh-plugin-sync',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const PANEL_KEY = 'dsh-sync';

    const box = {
      padding: '24px 28px',
      maxWidth: 860,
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
    const btnSm = { ...btn, padding: '4px 10px', fontSize: 12 };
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
    const qbtn = {
      width: 20, height: 20, lineHeight: '18px', padding: 0, marginLeft: 6,
      borderRadius: '50%', border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.2))',
      background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12,
      verticalAlign: 'middle',
    };
    const tip = {
      marginTop: 8, padding: '10px 12px', borderRadius: 8,
      background: 'var(--dsw-alias-surface-strong, rgba(0,0,0,.04))',
      ...dim, lineHeight: 1.65,
    };
    const warn = { color: '#c0392b' };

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

    function ago(iso) {
      if (!iso) return '没连过';
      const t = new Date(iso).getTime();
      if (Number.isNaN(t)) return '没连过';
      const m = Math.round((Date.now() - t) / 60000);
      if (m < 1) return '刚刚';
      if (m < 60) return m + ' 分钟前';
      const hr = Math.round(m / 60);
      if (hr < 24) return hr + ' 小时前';
      return Math.round(hr / 24) + ' 天前';
    }

    /** 小问号：点一下展开更细的说明 */
    function Info({ children }) {
      const [open, setOpen] = React.useState(false);
      return h('span', null,
        h('button', {
          style: { ...qbtn, ...(open ? { background: 'var(--dsw-alias-surface-strong, rgba(0,0,0,.08))' } : null) },
          title: open ? '收起说明' : '点开看说明',
          onClick: () => setOpen(!open),
        }, '?'),
        open ? h('div', { style: tip }, children) : null);
    }

    function Section({ title, info, right, children }) {
      return h('div', { style: card },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
          h('div', null, h('b', null, title), info ? h(Info, null, info) : null),
          right || null),
        children);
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

    const ACTION_TEXT = {
      idle: '空闲（还没动过）',
      packed: '刚导出（包已生成）',
      installed: '刚恢复（数据已替换）',
    };

    function SyncPage() {
      const [st, setSt] = React.useState(null);
      const [busy, setBusy] = React.useState('');
      const [msg, setMsg] = React.useState('');
      const [loadedAt, setLoadedAt] = React.useState(null);
      const [pairId, setPairId] = React.useState('');
      const [keepDraft, setKeepDraft] = React.useState('');
      const [mem, setMem] = React.useState(null);
      const [noteDraft, setNoteDraft] = React.useState('');
      const [transitDraft, setTransitDraft] = React.useState('');
      const [restorePick, setRestorePick] = React.useState('');
      const [extraPath, setExtraPath] = React.useState('');
      const [extraLabel, setExtraLabel] = React.useState('');

      const loadMem = React.useCallback(() => {
        fetch('/api/dsh-sync/memory', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((d) => setMem(d))
          .catch(() => {});
      }, []);

      const load = React.useCallback(() => {
        fetch('/api/dsh-sync/status', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((d) => { setSt(d); setLoadedAt(new Date()); loadMem(); })
          .catch(() => {});
      }, [loadMem]);

      React.useEffect(() => {
        load();
      }, [load]);

      // 自动刷新：只在「双端接力」这一页开着的时候跑，每 1 秒一次；
      // 离开这一页（组件卸载）或窗口切到后台就停。刷新只读状态，不重复拉记忆。
      const inflight = React.useRef(false);
      React.useEffect(() => {
        const tick = () => {
          if (document.hidden || inflight.current) return;
          inflight.current = true;
          fetch('/api/dsh-sync/status', { headers: { accept: 'application/json' } })
            .then((r) => r.json())
            .then((d) => { setSt(d); setLoadedAt(new Date()); })
            .catch(() => {})
            .finally(() => { inflight.current = false; });
        };
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
      }, []);

      // 选中的恢复包不在了（被清理 / 刷新后列表变了）→ 回落到最新的那个；
      // 另外只要有「新的最新包」出现（比如刚点完导出）→ 自动改选最新，免得手滑恢复成上一个
      const newestRef = React.useRef(null);
      React.useEffect(() => {
        const names = ((st && st.packages) || []).map((p) => p.name);
        if (!names.length) { if (restorePick) setRestorePick(''); newestRef.current = null; return; }
        const newest = names[0];
        const newestChanged = newestRef.current !== null && newestRef.current !== newest;
        newestRef.current = newest;
        if (!names.includes(restorePick) || newestChanged) setRestorePick(newest);
      }, [st]);

      const post = (name, body) => fetch('/api/dsh-sync/' + name, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then((r) => r.json());

      const conn = (st && st.conn) || { running: false, peers: [], peerConnected: false };
      const state = (st && st.state) || {};
      const packs = (st && st.packages) || [];
      const pair = (st && st.pair) || { selfId: '', devices: [] };
      const limits = (st && st.limits) || { packages: 5, backups: 3 };
      const idleMin = st && st.idleMs ? Math.round(st.idleMs / 60000) : 0;
      const actionText = ACTION_TEXT[state.lastAction] || String(state.lastAction || 'idle');
      const known = pair.devices || [];
      const extrasList = (st && st.settings && st.settings.extras) || [];

      const doConnect = (on) => {
        setBusy(on ? 'connect' : 'disconnect');
        setMsg(on ? '正在启动同步…' : '正在停止同步…');
        post(on ? 'connect' : 'disconnect')
          .then((j) => {
            if (!j.ok) setMsg('失败：' + (j.error || '未知错误'));
            else if (on) setMsg(j.conn && j.conn.peerConnected ? '已连接' : '本机起来了，等另一台也点「开始连接」');
            else setMsg('已断开，同步停了');
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); load(); });
      };

      const doPair = (body) => {
        setBusy('pair');
        setMsg('');
        post('pair', body)
          .then((j) => {
            if (!j.ok) setMsg('失败：' + (j.error || '配对没成功'));
            else if (body.remove) setMsg('已取消配对');
            else setMsg(j.shared ? '配对好了，两台互认了' : '这台已经认识它了（对方也要认识你一次）');
            setPairId('');
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); load(); });
      };

      const doExport = () => {
        setBusy('export');
        setMsg('');
        post('export')
          .then((j) => {
            if (!j.ok) setMsg('失败：' + (j.error || j.step || '未知错误'));
            else {
              let t = '已导出并校验通过';
              if (j.pruned) t += `，顺手清掉了 ${j.pruned} 个旧包`;
              if (j.skippedExtras && j.skippedExtras.length) t += `；跳过不存在的附加目录：${j.skippedExtras.join('、')}`;
              if (j.peerOnline === false) t += '（另一台现在不在线，等它开了才能收到）';
              setMsg(t);
            }
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); load(); });
      };

      const doImport = (pick, force) => {
        const target = pick || restorePick || ((packs[0] && packs[0].name) || '');
        if (!target) { setMsg('中转盘里还没有包'); return; }
        const p = packs.find((x) => x.name === target) || { name: target };
        if (!force) {
          const ok = window.confirm(
            '将用这个包恢复本机的鱼社存档 + 记忆：\n  ' + p.name + '\n  ' +
            '打包时间：' + (p.at ? fmtTime(p.at) : '未知') +
            (p.host ? '；来自 ' + p.host : '') +
            (p.olderThanLocal ? '；⚠ 比本机旧' : '') + '\n\n' +
            '本机现在的存档会先自动备份（不满意能倒回去）；建议先把鱼设成「歇着」再恢复。\n继续吗？');
          if (!ok) return;
        }
        setBusy('import');
        setMsg('');
        post('import', force ? { package: target, force: true } : { package: target })
          .then((j) => {
            if (j.needForce) {
              setBusy('');
              if (window.confirm('这个包比你本机现在的数据还旧，恢复会盖掉较新的进度。\n真的要用这个包吗？')) doImport(target, true);
              return;
            }
            if (!j.ok) setMsg('失败：' + (j.error || j.step || '未知错误'));
            else setMsg('已恢复：' + (j.package ? String(j.package).split(/[\\/]/).pop() : p.name) + '（原数据已备份）');
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); load(); });
      };

      const CLOUD_RE = /(onedrive|坚果云|nutstore|百度网盘|baidunetdisk|dropbox|icloud|google\s?drive|googledrive|微云|weiyun|阿里云盘|aliyundrive|夸克|quark|天翼云|115网盘)/i;

      const saveTransit = () => {
        const v = String(transitDraft || (st && st.transitPath) || '').trim();
        if (!v) { setMsg('先填个目录'); return; }
        const risky = CLOUD_RE.test(v);
        const ok = window.confirm(
          (risky ? '⚠ 这个目录看起来会被云盘自动上传：\n' + v + '\n\n包里有你的记忆和存档，放到云盘同步夹等于传上网。\n确定还要换吗？\n\n' : '') +
          '把中转盘换到：\n' + v + '\n\n旧目录里的包会复制过去（不删原文件）。\n' +
          '同步开着的话，Syncthing 的文件夹路径会一起改；没开的话下次点「开始连接」自动改。');
        if (!ok) return;
        setBusy('transit');
        post('settings', { transit: v, keepPackages: limits.packages, keepBackups: limits.backups })
          .then((j) => {
            if (!j.ok) { setMsg('失败：' + (j.error || '未知错误')); return; }
            const t = j.transit || {};
            let m = `中转盘已改为 ${t.to || v}`;
            if (t.moved) m += `，复制了 ${t.moved} 个文件`;
            if (t.folderUpdate && t.folderUpdate.ok === false) m += `；Syncthing 还没改（${t.folderUpdate.reason}）`;
            setMsg(m);
            setTransitDraft('');
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); load(); });
      };

      const saveExtras = (list) => {
        setBusy('extras');
        post('settings', { keepPackages: limits.packages, keepBackups: limits.backups, extras: list })
          .then((j) => {
            if (!j.ok) { setMsg('失败：' + (j.error || '未知错误')); return; }
            setMsg('附加目录已保存');
            setExtraPath('');
            setExtraLabel('');
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); load(); });
      };

      const memAction = (action, text) => {
        setBusy('mem');
        setMsg('');
        fetch('/api/dsh-sync/memory', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, text }),
        })
          .then((r) => r.json())
          .then((j) => {
            if (!j.ok) { setMsg('失败：' + (j.error || '未知错误')); return; }
            setMsg(action === 'sync' ? '已把她的状态写进接力笔记'
              : action === 'note' ? '已记下这一条'
                : '接力笔记准备好了');
            setNoteDraft('');
          })
          .catch((e) => setMsg('失败：' + e.message))
          .finally(() => { setBusy(''); loadMem(); });
      };

      const copyText = (text, okMsg) => {
        const fallback = () => {
          try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            setMsg(ok ? okMsg : '这台浏览器不让复制，请长按下面那串手动选中');
          } catch {
            setMsg('复制不了，请长按下面那串手动选中');
          }
        };
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(() => setMsg(okMsg)).catch(fallback);
        } else {
          fallback();
        }
      };

      const connColor = conn.peerConnected ? '#2d7d46' : (conn.running ? '#b8860b' : '#c0392b');
      const connText = conn.peerConnected ? '已连接' : (conn.running ? '本机已开，等另一台' : '未连接');

      return h('div', { style: { ...box, height: '100%', overflowY: 'auto', boxSizing: 'border-box' } },
        h('h2', { style: { margin: '0 0 4px', fontSize: 20 } }, '双端接力'),
        h('div', { style: dim }, '两件事：①把鱼社存档在电脑和手机之间搬来搬去；②留一份「她现在怎么样、最近聊了啥」的接力笔记，让 QQ 里的她也接得上。'),

        // ── 一句话状态 + 刷新
        h('div', { style: { ...card, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
          h('div', null,
            h('div', null,
              h('b', null, '状态：'), actionText,
              h('span', { style: { marginLeft: 12, color: connColor } }, '· 同步' + connText)),
            h('div', { style: { ...dim, marginTop: 2 } },
              '最后刷新 ', loadedAt ? fmtClock(loadedAt) : '…', '（开着这一页时每 1 秒自动刷新，离开就停；也可以点右边「刷新全部」）',
              idleMin ? `；闲置 ${idleMin} 分钟会自动断同步` : '')),
          h('button', {
            style: btn,
            disabled: !!busy,
            onClick: () => { setMsg(''); load(); },
            title: '把所有内容重新读一遍（状态、连接、配对、包）',
          }, '刷新全部')),

        msg ? h('div', {
          style: { marginTop: 10, color: msg.startsWith('失败') ? '#c0392b' : '#2d7d46' },
        }, msg) : null,

        // ── 连接
        h(Section, {
          title: '连接（同步进程）',
          info: h('span', null,
            '同步进程平时**不跑**，也不会在后台偷偷开。你打开这一页只会「看」，点了「开始连接」它才启动；',
            '手点「断开」，或者这一页闲置太久没人看，它就自己停。',
            h('br'),
            h('b', null, '为什么点进来才开：'), '不占内存、不耗电、不在后台连网。'),
          right: h('div', { style: { display: 'flex', gap: 8 } },
            h('button', {
              style: btn, disabled: !!busy || conn.running,
              onClick: () => doConnect(true),
            }, busy === 'connect' ? '连接中…' : '开始连接'),
            h('button', {
              style: btn, disabled: !!busy || !conn.running,
              onClick: () => doConnect(false),
            }, busy === 'disconnect' ? '断开中…' : '断开')),
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { color: connColor, fontWeight: 600 } }, connText),
            conn.running && conn.selfShort ? h('span', { style: dim }, '本机 ' + conn.selfShort) : null),
          conn.peers && conn.peers.length
            ? h('div', { style: { ...hint, marginTop: 6 } },
              '对端：', conn.peers.map((p, i) => h('span', { key: p.id },
                (i ? '，' : ''), p.short, p.connected ? '（在线' + (p.address ? ' ' + p.address : '') + '）' : '（离线）')))
            : h('div', { style: { ...hint, marginTop: 6 } }, '还没配对过任何机器。'),

          h('div', { style: { ...hint, marginTop: 8, ...warn } },
            '同一个鱼池只能在一台机器上「活着」：搬完记得让原来那台把鱼社停掉，别两边同时开。')),

        // ── 中转盘位置
        h(Section, {
          title: '中转盘位置',
          info: h('span', null,
            '中转盘 = 两台设备之间放包的地方，默认在各台的 ',
            h('span', { style: code }, '.dsh/sync-transit'),
            '。两台可以不一样，只要 Syncthing 认同一个文件夹就行。',
            h('br'),
            h('b', null, '换位置时会：'), '建好目录（带 .stfolder 标记）→ 把旧包复制过去（不删原文件）→ 把 Syncthing 的文件夹路径也改过去。同步没开着的话，下次点「开始连接」会自动改。'),
        },
          h('div', { style: dim }, '现在：', h('span', { style: code }, (st && st.transitPath) || '…')),
          h('div', { style: hint },
            st && st.transitMismatch
              ? h('span', { style: warn }, '⚠ 插件和 Syncthing 指的不是同一个目录，点一次「开始连接」会自动纠正')
              : (st && st.syncthingFolderPath
                ? ('Syncthing 那边：' + st.syncthingFolderPath + '（一致）')
                : '同步没在跑，暂时看不到 Syncthing 那边的路径')),
          h('div', { style: { marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('input', {
              style: {
                flex: '1 1 320px', minWidth: 0, padding: '8px 10px', borderRadius: 8,
                border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))',
                background: 'transparent', color: 'inherit', fontSize: 13,
                fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
              },
              placeholder: '例如 D:\\dsh-sync',
              value: transitDraft !== '' ? transitDraft : ((st && st.transitPath) || ''),
              onChange: (e) => setTransitDraft(e.target.value),
            }),
            h('button', {
              style: btn,
              disabled: busy === 'transit',
              onClick: saveTransit,
            }, busy === 'transit' ? '保存中…' : '保存位置')),
          CLOUD_RE.test(String(transitDraft || (st && st.transitPath) || ''))
            ? h('div', { style: { ...hint, ...warn } }, '⚠ 这个路径看起来会被云盘同步（记忆和存档会传上网）')
            : null),

        // ── 配对
        h(Section, {
          title: '两台机器互相认识（配对）',
          info: h('span', null,
            h('b', null, '做一次就够，以后都记得。'), 'A 把本机 ID 给 B，B 粘进去点「配对」；两边各做一次就互认，中转盘文件夹也会自动共享。',
            h('br'),
            '配对要同步在跑着，所以顺序是：先「开始连接」，再配对。'),
        },
          h('div', { style: { ...dim, marginBottom: 4 } },
            h('b', null, '本机 ID：'),
            h('div', { style: { marginTop: 6, display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h('textarea', {
                readOnly: true,
                value: pair.selfId || '',
                placeholder: pair.selfId ? '' : '先点一次「开始连接」，之后本机 ID 就记住了',
                rows: pair.selfId ? 2 : 1,
                style: {
                  flex: '1 1 320px', minWidth: 0, padding: '8px 10px', borderRadius: 8,
                  border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))',
                  background: 'transparent', color: 'inherit', fontSize: 12,
                  fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', resize: 'vertical',
                },
              }),
              h('button', { style: btn, disabled: !pair.selfId, onClick: () => copyText(pair.selfId, '本机 ID 已复制') }, '复制本机 ID'))),

          h('div', { style: { marginTop: 14, display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('input', {
              style: {
                flex: '1 1 320px', minWidth: 0, padding: '8px 10px', borderRadius: 8,
                border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))',
                background: 'transparent', color: 'inherit', fontSize: 13,
                fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
              },
              placeholder: '粘贴另一台机器的设备 ID',
              value: pairId,
              onChange: (e) => setPairId(e.target.value),
            }),
            h('button', {
              style: btn,
              disabled: busy === 'pair' || !pairId.trim(),
              onClick: () => doPair({ deviceId: pairId.trim() }),
            }, busy === 'pair' ? '配对中…' : '配对')),

          known.length
            ? h('div', { style: { marginTop: 12 } },
              h('div', { style: dim }, h('b', null, '已认识：')),
              known.map((d) => h('div', {
                key: d.id,
                style: { display: 'flex', justifyContent: 'space-between', gap: 10, padding: '6px 0', alignItems: 'center', flexWrap: 'wrap' },
              },
                h('div', { style: { minWidth: 0 } },
                  h('div', { style: { fontFamily: 'ui-monospace, monospace', fontSize: 12, wordBreak: 'break-all' } },
                    d.short + '…', d.name ? h('span', { style: { marginLeft: 8, fontFamily: 'inherit' } }, d.name) : null),
                  h('div', { style: dim }, '上次连上：' + ago(d.lastConnectedAt))),
                h('button', {
                  style: { ...btnSm, color: '#c0392b' },
                  disabled: busy === 'pair',
                  onClick: () => {
                    if (window.confirm('取消和这台机器的配对？\n（对方那台也要取消，否则它还会一直等你）')) doPair({ deviceId: d.id, remove: true });
                  },
                }, '取消配对'))))
            : h('div', { style: { ...hint, marginTop: 10 } }, '还没认识别的机器。')),

        // ── 搬运
        h(Section, {
          title: '搬鱼（导出 / 恢复）',
          info: h('span', null,
            h('b', null, '导出：'), '把本机存档打包、校验，放进中转盘。只读，不改本机，随时可以点。',
            h('br'),
            h('b', null, '恢复：'), '用中转盘里的包覆盖本机存档。开始前会自动备份，不满意能回滚。'),
        },
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 24 } },
            h('div', { style: { flex: '1 1 300px' } },
              h('button', { style: btn, disabled: !!busy, onClick: doExport },
                busy === 'export' ? '导出中…' : '导出到中转盘'),
              h('div', { style: hint },
                '只读操作。包里装的是「鱼社存档 + 记忆」，一次搬全；',
                `本地只留最近 ${limits.packages} 个包。`)),
            h('div', { style: { flex: '1 1 300px' } },
              h('button', { style: { ...btn, ...warn }, disabled: !!busy || !packs.length, onClick: () => doImport(restorePick, false) },
                busy === 'import' ? '恢复中…' : '从所选包恢复'),
              h('div', { style: hint },
                packs.length
                  ? h('span', null, '选的是：', h('b', null, restorePick || packs[0].name), '（在下面的包列表里点圆点换）')
                  : '中转盘里还没有包，先点「导出到中转盘」。'),
              h('div', { style: hint },
                h('span', { style: warn }, '会覆盖本机的鱼社存档和记忆'),
                '，开始前自动备份到 ',
                h('span', { style: code }, (st && st.config && st.config.backup) || '-'),
                `；只留最近 ${limits.backups} 份备份。`)))),

        // ── 包列表
        h(Section, {
          title: '中转盘里的包',
          info: h('span', null,
            '中转盘里的包会自动按「本机保留几个」清理，太老的会被删掉；',
            '另一台机器没收到之前别手动删包。'),
          right: h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            h('span', { style: dim }, '本地保留'),
            h('input', {
              type: 'number', min: 1, max: 20,
              value: keepDraft !== '' ? keepDraft : String(limits.packages),
              onChange: (e) => setKeepDraft(e.target.value),
              style: {
                width: 68, padding: '4px 6px', borderRadius: 8,
                border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))',
                background: 'transparent', color: 'inherit', fontSize: 13,
              },
            }),
            h('span', { style: dim }, '个'),
            h('button', {
              style: btnSm,
              disabled: busy === 'settings',
              onClick: () => {
                setBusy('settings');
                const n = Number(keepDraft !== '' ? keepDraft : limits.packages);
                post('settings', { keepPackages: n, keepBackups: limits.backups })
                  .then((j) => {
                    setMsg(j.ok ? `已设置：本地保留 ${j.settings.keepPackages} 个包` : ('失败：' + (j.error || '未知错误')));
                    setKeepDraft('');
                  })
                  .catch((e) => setMsg('失败：' + e.message))
                  .finally(() => { setBusy(''); load(); });
              },
            }, '保存')),
        },
          packs.length === 0
            ? h('div', { style: { ...dim, marginTop: 6 } }, '还没有包。点上面的「导出到中转盘」就会有一个。')
            : packs.map((p, i) => {
              const picked = restorePick === p.name;
              return h('div', {
                key: p.name,
                onClick: () => { if (!busy) setRestorePick(p.name); },
                style: {
                  display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 6px',
                  borderTop: '1px solid var(--dsw-alias-border, rgba(0,0,0,.08))', flexWrap: 'wrap',
                  cursor: busy ? 'default' : 'pointer', borderRadius: 8,
                  background: picked ? 'var(--dsw-alias-surface-strong, rgba(0,0,0,.06))' : 'transparent',
                },
              },
                h('div', { style: { minWidth: 0, display: 'flex', gap: 8, alignItems: 'flex-start' } },
                  h('input', {
                    type: 'radio', name: 'dsh-sync-restore-pick', checked: picked, disabled: !!busy,
                    onChange: () => setRestorePick(p.name),
                    style: { marginTop: 4 },
                  }),
                  h('div', { style: { minWidth: 0 } },
                    h('div', { style: { wordBreak: 'break-all' } },
                      p.name,
                      i === 0 ? h('span', { style: { marginLeft: 8, color: '#2d7d46', fontSize: 12 } }, '← 最新') : null,
                      p.self ? h('span', { style: { marginLeft: 8, fontSize: 12, color: '#2d7d46' } }, '本机导出') : null,
                      p.host ? h('span', { style: { marginLeft: 8, fontSize: 12, ...dim } }, '来自 ' + p.host) : null,
                      p.olderThanLocal ? h('span', { style: { marginLeft: 8, fontSize: 12, ...warn } }, '比本机旧') : null,
                      picked ? h('span', { style: { marginLeft: 8, fontSize: 12, color: '#2d7d46' } }, '✓ 已选') : null),
                    h('div', { style: dim }, '打包时间：' + fmtTime(p.at)))),
                h('div', { style: { ...dim, whiteSpace: 'nowrap' } }, fmtBytes(p.size)));
            })),

        h('div', { style: { ...hint, marginTop: 10 } },
          '这边有、另一台没有？先等十几秒再点「刷新全部」；还不出现就是另一台的同步没开，让它点一下「开始连接」。'),

        // ── 附加目录（自建表情库等）
        h(Section, {
          title: '附加目录（跟着包一起搬）',
          info: h('span', null,
            '给「包里除了鱼社存档 + 记忆之外，还想带上的文件夹」用——比如你自己建的表情库（手机上的 fish-gallery 之类）。',
            h('br'),
            h('b', null, '标签：'), '两台设备要写成一样的（字母、数字、下划线、连字符）。',
            h('br'),
            h('b', null, '打包：'), '这个目录存在就带进包；不存在就跳过并在结果里说一声。',
            h('br'),
            h('b', null, '恢复：'), '把包里的这个目录整个换到本机的路径（换之前先备份）。',
            h('br'),
            '官方表情包插件（dsh-nekowhale-stickers）那 286 张是它自己联网下的，不用加在这儿。'),
        },
          extrasList.length
            ? extrasList.map((ex) => h('div', {
              key: ex.label,
              style: { display: 'flex', justifyContent: 'space-between', gap: 10, padding: '6px 0', borderTop: '1px solid var(--dsw-alias-border, rgba(0,0,0,.08))', flexWrap: 'wrap' },
            },
              h('div', { style: { minWidth: 0 } },
                h('b', null, ex.label),
                h('div', { style: { ...dim, wordBreak: 'break-all' } }, ex.path)),
              h('button', { style: btnSm, disabled: !!busy, onClick: () => saveExtras(extrasList.filter((x) => x.label !== ex.label)) }, '移除')))
            : h('div', { style: { ...dim, marginTop: 6 } }, '还没有附加目录。'),
          h('div', { style: { marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('input', {
              style: { width: 170, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))', background: 'transparent', color: 'inherit', fontSize: 13 },
              placeholder: '标签，如 fish-gallery',
              value: extraLabel,
              onChange: (e) => setExtraLabel(e.target.value),
            }),
            h('input', {
              style: { flex: '1 1 280px', minWidth: 0, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))', background: 'transparent', color: 'inherit', fontSize: 13 },
              placeholder: '这个目录在本机的完整路径，例如 /root/.dsh/fish-gallery',
              value: extraPath,
              onChange: (e) => setExtraPath(e.target.value),
            }),
            h('button', {
              style: btn,
              disabled: !!busy || !extraPath.trim(),
              onClick: () => {
                const raw = extraLabel.trim() || (extraPath.trim().split(/[\\/]/).filter(Boolean).pop() || '');
                const label = String(raw).replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '');
                if (!label) { setMsg('失败：标签只能用字母、数字、下划线、连字符'); return; }
                if (label === 'memories' || label === 'yushe') { setMsg('失败：标签不能叫 memories 或 yushe'); return; }
                if (extrasList.some((x) => x.label === label)) { setMsg('失败：已经有同名的标签了'); return; }
                saveExtras([...extrasList, { label, path: extraPath.trim() }]);
              },
            }, '添加')),
        ),

        // ── 记忆接力
        h(Section, {
          title: '记忆接力笔记（最近动态）',
          info: h('span', null,
            '中转盘里的一份共享便签，给人看的：一眼知道最近聊了啥、她现在怎么样。',
            '它', h('b', null, '不是记忆本体'), '——QQ 那边记得同一份事，靠的是记忆桥（自动注入），不靠这份笔记。',
            h('br'),
            h('b', null, '「最近聊的」：'), '最多 10 条；本工作区的助手每聊完一轮有实质内容就自动追加一行，也可以手写。',
            h('br'),
            h('b', null, '「她的近况」：'), '心情、最近发生的事、最近一篇日记；点「现在刷新状态」才更新，不自动。',
            h('br'),
            h('b', null, '「一键准备好」：'), '建好文件夹和笔记模板（已经有的不会覆盖）。'),
        },
          h('div', { style: dim },
            '笔记：',
            h('span', { style: code }, (mem && mem.path) || '…')),
          h('div', { style: { ...dim, marginTop: 2 } },
            mem && mem.exists
              ? ('最近更新：' + (mem.updatedAt ? fmtTime(mem.updatedAt) : '未知') + '；最近聊的 ' + (mem.recent ? mem.recent.length : 0) + ' 条')
              : '还没有这份笔记，点「一键准备好」'),
          h('div', { style: { marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('button', { style: btn, disabled: !!busy, onClick: () => memAction('init') }, '一键准备好'),
            h('button', { style: btn, disabled: !!busy, onClick: () => memAction('sync') }, '现在刷新状态')),
          h('div', { style: { marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('input', {
              style: {
                flex: '1 1 320px', minWidth: 0, padding: '8px 10px', borderRadius: 8,
                border: '1px solid var(--dsw-alias-border, rgba(0,0,0,.16))',
                background: 'transparent', color: 'inherit', fontSize: 13,
              },
              placeholder: '刚才聊了啥？一句话，比如「主人说明天去爬山」',
              value: noteDraft,
              onChange: (e) => setNoteDraft(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter' && noteDraft.trim()) memAction('note', noteDraft.trim()); },
            }),
            h('button', {
              style: btn,
              disabled: busy === 'mem' || !noteDraft.trim(),
              onClick: () => memAction('note', noteDraft.trim()),
            }, '记一条')),
          mem && mem.recent && mem.recent.length
            ? h('div', { style: { marginTop: 12 } },
              h('div', { style: dim }, h('b', null, '最近聊的：')),
              mem.recent.map((r, i) => h('div', {
                key: 'r' + i,
                style: { ...dim, padding: '3px 0', borderTop: i ? '1px solid var(--dsw-alias-border, rgba(0,0,0,.06))' : 'none' },
              }, r)))
            : null),

        // ── 它管什么
        h(Section, { title: '它管什么' },
          h('div', { style: hint },
            h('b', null, '包里带：'), '鱼社存档（', h('span', { style: code }, '~/.dsh/storages/dsh-yushe'), '：鱼池、当前这条鱼、她的记忆、日记草稿、足迹、零花钱、上网习惯、B站互动缓存）、长期记忆（', h('span', { style: code }, '~/.dsh/memories'), '），以及你在「附加目录」里加的自定义文件夹（比如自建表情库）。'),
          h('div', { style: hint },
            h('b', null, '不管：'), '插件本体（两台各自装；官方表情包插件那 286 张也是它自己联网下）、QQ 机器人的配置与密钥、聊天记录原文、B站登录凭证——这些不跟着包走。'),
          h('div', { style: hint },
            h('b', null, '和邻居的分工：'), '鱼社（dsh-plugin-yushe）负责养鱼，本插件负责把鱼搬走、让鱼社与 QQ 记得同一份事；插件本体从 GitHub 安装，不用存档搬。')),

        // ── 四步
        h(Section, { title: '怎么用（四步）' },
          h('ol', { style: ol },
            h('li', null, '两台都点「开始连接」，等状态变成「已连接」。'),
            h('li', null, '在「你现在用的那台」点「导出到中转盘」。'),
            h('li', null, '在「你要接手的那台」，先在鱼社里让鱼「歇着」，再点「从中转盘恢复」。'),
            h('li', null, '搬完点「断开」；原来那台把鱼社停掉，别两边同时开。')),
          h('div', { style: { ...hint, marginTop: 10 } },
            h('b', null, '举例：'), '手机 → 电脑 = 手机点「导出」、电脑点「恢复」；电脑 → 手机就反过来。'),
          h('div', { style: { ...hint, marginTop: 6 } },
            '数据线不需要——包是靠同步走网络的（同一 WiFi 几秒，异地走中继）。数据线只在「第一次把插件装到手机」时用一下。')),

        h('div', { style: { ...dim, marginTop: 12 } },
          '包的内容：鱼社存档（不含 B站 登录凭证），带每个文件的校验值。中转盘和备份目录都在 .dsh 下。'));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_KEY }, SyncPage));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_KEY, order: 5, label: () => '双端接力',
        }, SyncGlyph));
      },
    };
  },
});
