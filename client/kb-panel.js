window.__ModuleLoader__.load({
  id: 'dsh-aikb',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require('react');
    var ID = 'dsh-aikb';
    var SRC = 'http://127.0.0.1:7341/';
    // Boot trace: the served bundle is composed from several plugins, so a stale copy silently
    // wins without it. One line per revision answers "is the client half running at all?".
    var BUILD = 'aikb-client 2026-12-01r';
    try { console.info('[dsh-aikb] ' + BUILD + ' loaded'); } catch (error) { /* diagnostics only */ }
    var API = '/api/v1/aikb';

    // ---- conversation tab entry ------------------------------------------

    // Keep a crashing page from blanking the main area. The fake React used by
    // the unit tests has no Component, so it falls back to the bare page.
    var KbBoundary = null;
    if (typeof React.Component === 'function') {
      KbBoundary = class KbBoundary extends React.Component {
        constructor(props) { super(props); this.state = { error: null }; }
        static getDerivedStateFromError(error) { return { error: error }; }
        render() {
          if (this.state.error) {
            return React.createElement('div', {
              style: { padding: 24, color: '#c9d1d9', background: '#14161a', fontSize: 13, lineHeight: 1.6 },
            },
              React.createElement('div', { style: { marginBottom: 10 } }, '知识库面板出错'),
              React.createElement('div', { style: { marginBottom: 12, color: '#8b96a8' } }, String(this.state.error && this.state.error.message || this.state.error)),
              React.createElement('button', {
                type: 'button',
                onClick: () => this.setState({ error: null }),
                style: { padding: '5px 10px', borderRadius: 6, border: '1px solid #3a4250', background: '#1f242d', color: '#c9d1d9', cursor: 'pointer' },
              }, '重试'));
          }
          return this.props.children;
        }
      };
    }

    // The host draws one chat input under the conversation area and every view shares it, so a view
    // cannot be given its own composer and cannot take the host's: that bar is a single slot, and
    // claiming a host slot name hands this plugin ownership of it — the host's own conversation entry
    // then fails to activate and the whole View strip, this view included, stops showing up.
    //
    // So the bar is hidden rather than taken, by walking up from this page's own node to the seat the
    // host put beside it. That is one mechanism instead of a stylesheet rule plus a hope: it does not
    // depend on :has() support, on a stylesheet surviving the host's CSP, or on the attribute names a
    // given host build happens to use. It restores the bar when this page unmounts, and it finds the
    // seat through this page, so no other view's bar can ever be touched.
    var SEAT_SELECTOR = '[data-composer-seat]';
    var SEAT_HOST_SELECTOR = '[data-conversation-content]';

    function useHostComposerHidden(shellRef) {
      React.useEffect(function () {
        var node = shellRef && shellRef.current;
        if (!node || typeof node.closest !== 'function') return undefined;
        var host = node.closest(SEAT_HOST_SELECTOR);
        var seat = host && host.querySelector(SEAT_SELECTOR);
        if (!seat) return undefined;
        var before = seat.style.display;
        seat.style.display = 'none';
        try { console.info('[dsh-aikb] host input seat hidden under this view'); } catch (error) { /* diagnostics only */ }
        return function () { seat.style.display = before; };
      }, []);
    }

    // The height the host actually gives a view is not a number a view can read from styles: the
    // scroll container above a view is content-sized, so `height: 100%` under it resolves against
    // auto and the page grows instead of the column scrolling — the whole conversation then scrolls
    // and the column's own scrollbar never appears. So the visible box is measured and pinned, and
    // whatever scrolls is told to stop scrolling while this view owns it.
    function useShellHeight(shellRef) {
      var state = React.useState(0);
      var height = state[0], setHeight = state[1];
      React.useEffect(function () {
        var node = shellRef && shellRef.current;
        if (!node || typeof node.closest !== 'function') return undefined;
        // The scrolling element is not always the one the seat hangs off: some host builds scroll that
        // node, others scroll an ancestor, and some scroll the document itself. Whichever one scrolls
        // holds the visible height, so it is found by its computed overflow instead of by assumption —
        // pinning the wrong node either pins a content-sized box or leaves the document scrolling.
        var host = node.closest(SEAT_HOST_SELECTOR) || node.parentNode;
        var scrolls = false;
        var probe = host;
        var depth = 0;
        while (probe && depth < 8) {
          var overflow = '';
          try {
            var computed = typeof window !== 'undefined' && window.getComputedStyle ? window.getComputedStyle(probe) : null;
            overflow = computed && computed.overflowY ? computed.overflowY : '';
          } catch (error) { overflow = ''; }
          if (overflow === 'auto' || overflow === 'scroll') { host = probe; scrolls = true; break; }
          probe = probe.parentNode;
          depth += 1;
        }
        if (!host || !host.style) return undefined;
        // With no scroll container the document scrolls, so the visible box is the viewport below this
        // node — and the document has to stop scrolling for the column to own its own wheel.
        var root = null;
        var rootBefore = '';
        if (!scrolls && typeof document !== 'undefined' && document.documentElement) {
          root = document.documentElement;
          rootBefore = root.style.overflow;
          root.style.overflow = 'hidden';
        }
        var before = host.style.overflow;
        host.style.overflow = 'hidden';
        var sync = function () {
          var next = 0;
          if (scrolls) next = host.clientHeight;
          else if (typeof window !== 'undefined' && window.innerHeight) {
            var rect = host.getBoundingClientRect ? host.getBoundingClientRect() : null;
            next = rect ? Math.min(window.innerHeight - rect.top, window.innerHeight) : window.innerHeight;
          }
          setHeight(next > 0 ? Math.floor(next) : 0);
        };
        sync();
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null;
        if (observer) observer.observe(host);
        else if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', sync);
        return function () {
          host.style.overflow = before;
          if (root) root.style.overflow = rootBefore;
          if (observer) observer.disconnect();
          else if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('resize', sync);
        };
      }, []);
      return height;
    }

    // One element deep on purpose. The host gives a view's own root the height it hands out, and every
    // wrapper between that root and the page is another box that can collapse — a collapsed page is a
    // blank panel that looks exactly like a page that failed to mount. The floor below is the guarantee
    // that cannot collapse: whatever the chain above does, the page is on screen and diagnosable.
    //
    // The row is the page plus its own chat column. The column is part of this view rather than a host
    // pane because a host pane cannot be told which conversation it belongs to (see the dock above),
    // and a view that opened one blind would show the wrong history or none.
    function KbSurface() {
      var shellRef = React.useRef(null);
      useHostComposerHidden(shellRef);
      var shellHeight = useShellHeight(shellRef);
      var sessionId = useSessionId(shellRef);
      var openState = React.useState(true);
      var open = openState[0], setOpen = openState[1];
      var shell = React.createElement('div', {
        ref: shellRef,
        'data-dsh-aikb-shell': '',
        style: {
          position: 'relative',
          display: 'flex',
          flexDirection: 'row',
          flex: '1 1 auto',
          minHeight: shellHeight > 0 ? 0 : 260,
          height: shellHeight > 0 ? shellHeight + 'px' : '100%',
          overflow: 'hidden',
        },
      },
        React.createElement('div', {
          style: { position: 'relative', display: 'flex', flexDirection: 'column', flex: '1 1 0', minWidth: 0, minHeight: 0, height: '100%', overflow: 'hidden' },
        }, React.createElement(KbPage)),
        open
          ? React.createElement(KbChatDock, { sessionId: sessionId, onClose: function () { setOpen(false); } })
          : React.createElement('button', {
            type: 'button',
            'data-dsh-aikb-dock-open': '',
            onClick: function () { setOpen(true); },
            style: { flex: '0 0 26px', width: 26, border: 0, borderLeft: '1px solid ' + TOK.border, background: TOK.card, color: TOK.sub, fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', writingMode: 'vertical-rl' },
          }, '对话'));
      if (KbBoundary) return React.createElement(KbBoundary, null, shell);
      return shell;
    }

    function KbPage() {
      var attemptState = React.useState(0);
      var attempt = attemptState[0], setAttempt = attemptState[1];
      var loadedState = React.useState(false);
      var loaded = loadedState[0], setLoaded = loadedState[1];
      React.useEffect(function () {
        if (loaded || attempt >= 2) return undefined;
        if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return undefined;
        var timer = window.setTimeout(function () { setAttempt(attempt + 1); }, 5000);
        return function () { window.clearTimeout(timer); };
      }, [loaded, attempt]);
      var src = attempt ? SRC + '?r=' + attempt : SRC;
      return React.createElement('div', { style: { position: 'relative', display: 'flex', flexDirection: 'column', flex: '1 1 0', minHeight: 0, overflow: 'hidden', scrollbarWidth: 'none' } },
        React.createElement('iframe', {
          key: attempt,
          src: src,
          title: 'dsh-AIkb',
          onLoad: function () { setLoaded(true); },
          onError: function () { if (!loaded && attempt < 2) setAttempt(attempt + 1); },
          style: { flex: 1, width: '100%', minHeight: 0, border: '0', display: 'block', background: '#14161a' },
        }),
        loaded ? null : React.createElement('div', {
          style: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', background: '#14161a', color: '#8b96a8', fontSize: 13 },
        }, attempt >= 2 ? '知识库未载入，请切换页签重试' : '正在载入知识库…'));
    }

    // ---- settings page ---------------------------------------------------
    // Every value comes from the plugin's own host routes (same origin as this
    // page), so nothing here depends on the config file being readable in the
    // browser. Writes go through /config, which validates and returns the new
    // revision; a stale revision is reported instead of silently overwriting.

    var TOK = {
      text: 'var(--dsw-alias-label-primary, #1f2329)',
      sub: 'var(--dsw-alias-label-secondary, #5b6472)',
      faint: 'var(--dsw-alias-label-tertiary, #8b96a8)',
      border: 'var(--dsw-alias-border-l1, #e3e6ea)',
      card: 'var(--dsw-alias-bg-layer-2, #f6f7f9)',
      err: 'var(--dsw-alias-state-error-primary, #b4453c)',
      warn: 'var(--dsw-alias-state-warning-primary, #9a6a12)',
      ok: 'var(--dsw-alias-state-success-primary, #2f7d4f)',
      accent: 'var(--dsw-alias-accent-primary, #2f6fd0)',
    };

    var ROW = { display: 'flex', gap: 8, alignItems: 'center', margin: '6px 0', fontSize: 13, color: TOK.text };
    var LABEL = { flex: '0 0 132px', color: TOK.sub, fontSize: 12 };
    var INPUT = { flex: 1, minWidth: 0, padding: '5px 7px', fontSize: 12, fontFamily: 'inherit', color: TOK.text, background: 'transparent', border: '1px solid ' + TOK.border, borderRadius: 6 };
    var BTN = { padding: '5px 10px', fontSize: 12, fontFamily: 'inherit', color: TOK.text, background: 'transparent', border: '1px solid ' + TOK.border, borderRadius: 6, cursor: 'pointer' };
    var GROUP = { margin: '18px 0 6px', fontSize: 12, color: TOK.faint };
    var CARD = { border: '1px solid ' + TOK.border, borderRadius: 8, padding: 10, margin: '6px 0', background: TOK.card };

    function slugId(name) {
      return String(name || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'vault';
    }

    function readJson(res) {
      return res.json().then(function (body) { return { status: res.status, body: body }; });
    }

    function post(path, body) {
      return fetch(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(readJson);
    }

    function KbSettings() {
      var cfgState = React.useState(null);
      var cfg = cfgState[0], setCfg = cfgState[1];
      var draftState = React.useState(null);
      var draft = draftState[0], setDraft = draftState[1];
      var revState = React.useState('');
      var rev = revState[0], setRev = revState[1];
      var msgState = React.useState({ text: '读取配置…', kind: 'sub' });
      var msg = msgState[0], setMsg = msgState[1];
      var sheetState = React.useState({ text: '', loaded: false, exists: false });
      var sheet = sheetState[0], setSheet = sheetState[1];
      var fbsState = React.useState([]);
      var fbs = fbsState[0], setFbs = fbsState[1];
      var busyState = React.useState(false);
      var busy = busyState[0], setBusy = busyState[1];
      var newState = React.useState({ dir: '', name: '', template: 'notes' });
      var fresh = newState[0], setFresh = newState[1];

      var say = function (text, kind) { setMsg({ text: text, kind: kind || 'sub' }); };

      var adopt = function (body) {
        setCfg(body);
        setRev(body.revision || '');
        setDraft({
          vaults: (body.vaults || []).map(function (v) { return { id: v.id, name: v.name, dir: v.dir, exists: v.exists }; }),
          activeIndex: Math.max(0, (body.vaults || []).findIndex(function (v) { return v.id === body.activeVault; })),
          packDir: body.config.packDir || '',
          toolchainDir: body.config.toolchainDir || '',
          promoteDir: body.config.promoteDir || '',
          allowWrites: !!body.config.allowWrites,
          ocrEnabled: !!body.config.ocrEnabled,
          embedEnabled: !!body.config.embedEnabled,
          embedOnIngest: !!body.config.embedOnIngest,
          rerankEnabled: !!body.config.rerankEnabled,
          notesLayer: body.config.notesLayer !== false,
          ocrWorkers: Number(body.config.ocrWorkers) || 4,
        });
      };

      var loadSheet = function (address) {
        return fetch(API + '/schema?address=' + encodeURIComponent(address || ''))
          .then(readJson)
          .then(function (res) {
            if (res.status !== 200 || !res.body.ok) { setSheet({ text: '', loaded: false, exists: false }); return; }
            setSheet({ text: res.body.exists ? res.body.text : (res.body.template || ''), loaded: true, exists: !!res.body.exists, allowWrites: !!res.body.allowWrites });
          })
          .catch(function () { setSheet({ text: '', loaded: false, exists: false }); });
      };

      var loadFeedback = function () {
        return fetch(API + '/feedback')
          .then(readJson)
          .then(function (res) { if (res.status === 200 && res.body.ok) { setFbs(res.body.rows || []); } })
          .catch(function () { setFbs([]); });
      };

      React.useEffect(function () {
        var alive = true;
        fetch(API + '/config').then(readJson).then(function (res) {
          if (!alive) return;
          if (res.status === 200 && res.body.ok) {
            adopt(res.body);
            var missing = (res.body.missing || []).join(', ');
            say(missing === '' ? '配置就绪。' : '还缺：' + missing, missing === '' ? 'ok' : 'warn');
            var active = (res.body.vaults || [])[res.body.vaults.findIndex(function (v) { return v.active; })];
            return loadSheet(active ? active.dir : '');
          }
          say('读取配置失败：' + ((res.body && res.body.error && res.body.error.message) || '接口未就绪'), 'err');
        }).catch(function (error) { if (alive) say('读取配置失败：' + error, 'err'); });
        loadFeedback();
        return function () { alive = false; };
      }, []);

      var reload = function () {
        return fetch(API + '/config').then(readJson).then(function (res) {
          if (res.status === 200 && res.body.ok) { adopt(res.body); return res.body; }
          return null;
        });
      };

      var patchDraft = function (key, value) {
        setDraft(function (prev) { if (!prev) return prev; var next = Object.assign({}, prev); next[key] = value; return next; });
      };

      var patchVault = function (index, key, value) {
        setDraft(function (prev) {
          if (!prev) return prev;
          var vaults = prev.vaults.slice();
          vaults[index] = Object.assign({}, vaults[index], { [key]: value });
          return Object.assign({}, prev, { vaults: vaults });
        });
      };

      var activeDir = function () {
        if (!draft || !draft.vaults.length) return '';
        var v = draft.vaults[Math.min(draft.activeIndex, draft.vaults.length - 1)];
        return v ? v.dir : '';
      };

      var save = function (source) {
        var d = source || draft;
        if (!d) return Promise.resolve();
        var vaults = d.vaults
          .filter(function (v) { return v && (v.name || v.dir); })
          .map(function (v) { return { id: v.id || slugId(v.name || v.dir), name: v.name || v.dir, dir: v.dir }; });
        if (!vaults.length) { say('至少配置一个知识库。', 'err'); return Promise.resolve(); }
        var body = {
          patch: {
            vaults: vaults,
            activeVault: vaults[Math.min(d.activeIndex, vaults.length - 1)].id,
            packDir: d.packDir.trim(),
            toolchainDir: d.toolchainDir.trim(),
            promoteDir: d.promoteDir.trim(),
            allowWrites: d.allowWrites,
            ocrEnabled: d.ocrEnabled,
            embedEnabled: d.embedEnabled,
            embedOnIngest: d.embedOnIngest,
            rerankEnabled: d.rerankEnabled,
            notesLayer: d.notesLayer,
            ocrWorkers: d.ocrWorkers,
          },
          expectRevision: rev,
        };
        setBusy(true);
        var send = function (revision, retried) {
          return post('/config', Object.assign({}, body, { expectRevision: revision })).then(function (res) {
            if (res.status === 409 && !retried) {
              return fetch(API + '/config').then(readJson).then(function (fresh) {
                if (fresh.status === 200 && fresh.body.ok) return send(fresh.body.revision, true);
                return res;
              });
            }
            return res;
          });
        };
        return send(rev, false).then(function (res) {
          if (res.status === 200 && res.body.ok) {
            adopt(res.body);
            say('已保存（revision ' + (res.body.revision || '') + '）。', 'ok');
            var active = (res.body.vaults || []).filter(function (v) { return v.active; })[0];
            return loadSheet(active ? active.dir : '');
          }
          if (res.status === 409) {
            say('保存失败：配置在别处改过了，已重新读取，请再改一次。', 'warn');
            return reload();
          }
          var problems = (res.body && res.body.problems) || [];
          var detail = problems.length
            ? problems.map(function (p) { return p.field + '：' + p.message; }).join(String.fromCharCode(10))
            : ((res.body && res.body.error && res.body.error.message) || '未知原因');
          say('保存失败：' + detail, 'err');
        }).catch(function (error) { say('保存失败：' + error, 'err'); }).then(function () { setBusy(false); });
      };

      var addVault = function () {
        setDraft(function (prev) {
          if (!prev) return prev;
          return Object.assign({}, prev, { vaults: prev.vaults.concat([{ id: '', name: '', dir: '', exists: false }]) });
        });
        say('填上名称与绝对路径后点保存。', 'sub');
      };

      var removeVault = function (index) {
        setDraft(function (prev) {
          if (!prev) return prev;
          var vaults = prev.vaults.slice();
          vaults.splice(index, 1);
          return Object.assign({}, prev, { vaults: vaults, activeIndex: Math.max(0, Math.min(prev.activeIndex, vaults.length - 1)) });
        });
      };

      var createVault = function () {
        var dir = fresh.dir.trim();
        if (dir === '') { say('新建知识库需要目录的绝对路径。', 'err'); return; }
        setBusy(true);
        post('/vault/init', { dir: dir, name: fresh.name.trim(), template: fresh.template, activate: true })
          .then(function (res) {
            if (res.status === 200 && res.body.ok) {
              var reg = res.body.registered || {};
              setFresh({ dir: '', name: '', template: 'notes' });
              say('已新建 ' + (res.body.vault && res.body.vault.dir) + '，并' + (reg.alreadyRegistered ? '复用同目录条目' : '注册为知识库 ' + (reg.name || '')) + '。', 'ok');
              return reload().then(function (body) {
                var active = body && (body.vaults || []).filter(function (v) { return v.active; })[0];
                return loadSheet(active ? active.dir : '');
              });
            }
            say('新建失败：' + ((res.body && res.body.error && res.body.error.message) || '未知原因'), 'err');
          })
          .catch(function (error) { say('新建失败：' + error, 'err'); })
          .then(function () { setBusy(false); });
      };

      var saveSheet = function () {
        setBusy(true);
        post('/schema', { text: sheet.text, address: activeDir() }).then(function (res) {
          if (res.status === 200 && res.body.ok) { say('库约定已保存（' + res.body.bytes + ' 字节）。', 'ok'); setSheet(Object.assign({}, sheet, { exists: true })); return; }
          say('库约定保存失败：' + ((res.body && res.body.error && res.body.error.message) || '未知原因'), 'err');
        }).catch(function (error) { say('库约定保存失败：' + error, 'err'); }).then(function () { setBusy(false); });
      };

      var markDone = function (index) {
        post('/feedback/done', { index: index }).then(function (res) {
          if (res.status === 200 && res.body.ok) { setFbs(res.body.rows || []); return; }
          say('标记失败：' + ((res.body && res.body.error && res.body.error.message) || '未知原因'), 'err');
        }).catch(function (error) { say('标记失败：' + error, 'err'); });
      };

      if (!draft) {
        return React.createElement('div', { style: { padding: 16, fontSize: 13, color: msg.kind === 'err' ? TOK.err : TOK.sub } }, msg.text);
      }

      var vaultRows = draft.vaults.map(function (v, i) {
        return React.createElement('div', { key: i, style: Object.assign({}, CARD, { display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0' }) },
          React.createElement('input', {
            type: 'radio', name: 'kb-active', checked: i === draft.activeIndex,
            onChange: function () { patchDraft('activeIndex', i); },
            title: '设为当前库',
          }),
          React.createElement('input', {
            style: Object.assign({}, INPUT, { flex: '0 0 170px' }), value: v.name, placeholder: '名称',
            onChange: function (e) { patchVault(i, 'name', e.target.value); },
          }),
          React.createElement('input', {
            style: INPUT, value: v.dir, placeholder: '绝对路径，例如 D:/notes',
            onChange: function (e) { patchVault(i, 'dir', e.target.value); },
          }),
          v.exists === false ? React.createElement('span', { style: { color: TOK.err, fontSize: 11, flex: 'none' } }, '目录不存在') : null,
          React.createElement('button', { style: BTN, onClick: function () { removeVault(i); }, type: 'button' }, '移除'));
      });

      var toggle = function (key, label) {
        return React.createElement('label', { style: ROW, key: key },
          React.createElement('span', { style: LABEL }, label),
          React.createElement('input', {
            type: 'checkbox', checked: !!draft[key],
            onChange: function (e) {
              var next = Object.assign({}, draft);
              next[key] = e.target.checked;
              setDraft(next);
              save(next);
            },
          }));
      };

      // A settings page renders in every panel the host gives it — the Settings window and a
      // conversation tab — so it stays out of the way while its slot is off screen, the same rule
      // the conversation tab follows.
      var quiet = hideWhenOffscreen();
      return React.createElement('div', { style: { padding: '14px 16px 24px', fontSize: 13, color: TOK.text, maxWidth: 760, ...quiet } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10 } },
          React.createElement('div', { style: { fontSize: 15, fontWeight: 600 } }, '知识库'),
          React.createElement('div', { style: { fontSize: 12, color: TOK.faint, marginLeft: 'auto' } }, '配置文件 ' + (cfg && cfg.configPath ? cfg.configPath : '-')),
          React.createElement('div', { style: { fontSize: 11, color: TOK.faint } }, rev ? 'r' + rev : '')),
        React.createElement('div', { style: { fontSize: 12, color: TOK.sub, marginTop: 4 } },
          '这些设置决定 dsh-AIkb 用哪个库、把工具链与知识包装到哪里，以及是否允许写回库内文件。'),

        React.createElement('div', { style: GROUP }, '知识库（单选决定当前库；保存后生效）'),
        vaultRows,
        React.createElement('div', { style: { display: 'flex', gap: 8, marginTop: 6 } },
          React.createElement('button', { style: BTN, onClick: addVault, type: 'button' }, '添加知识库'),
          React.createElement('button', { style: BTN, onClick: function () { save(); }, type: 'button', disabled: busy }, '保存配置')),

        React.createElement('div', { style: GROUP }, '新建知识库（空目录；会写入 .obsidian、.dsh-aikb/schema.md、README 与 index）'),
        React.createElement('div', { style: CARD },
          React.createElement('label', { style: ROW },
            React.createElement('span', { style: LABEL }, '目录'),
            React.createElement('input', { style: INPUT, value: fresh.dir, placeholder: '/absolute/path/MyBase', onChange: function (e) { setFresh(Object.assign({}, fresh, { dir: e.target.value })); } })),
          React.createElement('label', { style: ROW },
            React.createElement('span', { style: LABEL }, '名称'),
            React.createElement('input', { style: INPUT, value: fresh.name, placeholder: '留空用目录名', onChange: function (e) { setFresh(Object.assign({}, fresh, { name: e.target.value })); } })),
          React.createElement('label', { style: ROW },
            React.createElement('span', { style: LABEL }, '模板'),
            React.createElement('select', {
              style: Object.assign({}, INPUT, { flex: '0 0 180px' }), value: fresh.template,
              onChange: function (e) { setFresh(Object.assign({}, fresh, { template: e.target.value })); },
            },
              React.createElement('option', { value: 'notes' }, 'notes（笔记 + sources）'),
              React.createElement('option', { value: 'books' }, 'books（书 + sources）'),
              React.createElement('option', { value: 'both' }, 'both（笔记 + 书 + sources）'),
              React.createElement('option', { value: 'blank' }, 'blank（只有约定与索引）'))),
          React.createElement('div', { style: { display: 'flex', gap: 8, marginTop: 6 } },
            React.createElement('button', { style: BTN, onClick: createVault, type: 'button', disabled: busy || !draft.allowWrites }, '新建并注册'),
            React.createElement('span', { style: { fontSize: 11, color: draft.allowWrites ? TOK.faint : TOK.warn, alignSelf: 'center' } },
              draft.allowWrites ? '写入已允许。' : '需要先打开「允许写入」并保存。'))),

        React.createElement('div', { style: GROUP }, '目录'),
        React.createElement('label', { style: ROW },
          React.createElement('span', { style: LABEL }, '知识包目录'),
          React.createElement('input', { style: INPUT, value: draft.packDir, placeholder: '例如 D:/knowledge/packs；留空用 ~/.dsh-aikb', onChange: function (e) { patchDraft('packDir', e.target.value); } })),
        React.createElement('label', { style: ROW },
          React.createElement('span', { style: LABEL }, '工具链目录'),
          React.createElement('span', { style: Object.assign({}, LABEL, { flex: 'none' }) }, '')),
        React.createElement('label', { style: ROW },
          React.createElement('span', { style: LABEL }, ''),
          React.createElement('input', { style: INPUT, value: draft.toolchainDir, placeholder: '留空用 ~/.dsh-aikb/toolchain（venv、OCR 与向量模型都在这里）', onChange: function (e) { patchDraft('toolchainDir', e.target.value); } })),
        React.createElement('label', { style: ROW },
          React.createElement('span', { style: LABEL }, '草稿提升目录'),
          React.createElement('input', { style: INPUT, value: draft.promoteDir, placeholder: '相对库根，例如 学习/笔记', onChange: function (e) { patchDraft('promoteDir', e.target.value); } })),

        React.createElement('div', { style: GROUP }, '开关（勾选即保存）'),
        toggle('allowWrites', '允许写入'),
        toggle('ocrEnabled', '扫描版 PDF 走 OCR'),
        toggle('embedEnabled', '向量检索'),
        toggle('embedOnIngest', '入库时顺带建向量'),
        toggle('rerankEnabled', '交叉编码重排'),
        toggle('notesLayer', '同时检索笔记'),
        React.createElement('label', { style: ROW },
          React.createElement('span', { style: LABEL }, 'OCR 并发'),
          React.createElement('input', {
            style: Object.assign({}, INPUT, { flex: '0 0 90px' }), type: 'number', min: 1, max: 32, value: draft.ocrWorkers,
            onChange: function (e) { patchDraft('ocrWorkers', Number(e.target.value) || 1); },
          })),

        React.createElement('div', { style: GROUP }, '库约定（页面规范 / 目录用途 / 加工流程；写在库内 .dsh-aikb/schema.md）'),
        React.createElement('textarea', {
          style: { width: '100%', boxSizing: 'border-box', minHeight: 160, padding: 8, fontSize: 12, lineHeight: 1.6, fontFamily: 'inherit', color: TOK.text, background: 'transparent', border: '1px solid ' + TOK.border, borderRadius: 6 },
          value: sheet.text,
          placeholder: sheet.loaded ? '' : '读取中…',
          onChange: function (e) { setSheet(Object.assign({}, sheet, { text: e.target.value })); },
        }),
        React.createElement('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 } },
          React.createElement('button', { style: BTN, onClick: saveSheet, type: 'button', disabled: busy || sheet.allowWrites === false }, '保存库约定'),
          React.createElement('span', { style: { fontSize: 11, color: TOK.faint } },
            sheet.allowWrites === false ? '只读模式：先打开写入并保存配置。' : (sheet.exists ? '已存在，保存会覆盖。' : '还没有这个文件，保存会按模板创建。'))),

        React.createElement('div', { style: GROUP }, '页面反馈（inbox/feedback.md；最多显示最近 20 条）'),
        (fbs.length === 0
          ? React.createElement('div', { style: { fontSize: 12, color: TOK.faint } }, '没有反馈。')
          : fbs.slice(-20).reverse().map(function (row) {
            return React.createElement('div', { key: row.index, style: Object.assign({}, CARD, { display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0' }) },
              React.createElement('span', { style: { fontSize: 11, color: row.done ? TOK.ok : TOK.warn, flex: '0 0 48px' } }, row.done ? '已处理' : '待处理'),
              React.createElement('span', { style: { fontSize: 12, flex: 1 } }, row.note + ' — ' + row.text),
              React.createElement('span', { style: { fontSize: 11, color: TOK.faint } }, String(row.at || '').slice(0, 10)),
              row.done ? null : React.createElement('button', { style: BTN, type: 'button', onClick: function () { markDone(row.index); } }, '标为已处理'));
          })),

        React.createElement('div', {
          style: { marginTop: 16, padding: '8px 10px', fontSize: 12, whiteSpace: 'pre-wrap', borderRadius: 6, border: '1px solid ' + TOK.border, color: msg.kind === 'err' ? TOK.err : msg.kind === 'warn' ? TOK.warn : msg.kind === 'ok' ? TOK.ok : TOK.sub },
        }, msg.text));
    }

    // ---- chat docked beside the knowledge page ---------------------------
    // The host gives a conversation view neither its session id nor a composer of its own, so this
    // page cannot embed the host's conversation. It shares that conversation's history instead: the
    // dock polls the session's own event log through this plugin's host route and posts through the
    // stock agent inbox, the same path the composer takes. The column and the conversation tab are
    // therefore one history, not two.

    var CHAT = API + '/chat';
    // A turn commits its message when it lands, so a fast tick keeps the column close behind it
    // without holding a stream open for a page that is only a mirror.
    var CHAT_POLL_MS = 1200;
    var MAX_TEXT = 8000;
    // The column is resizable, so its width is a value and not a constant: 360 is what it opens at
    // and what a double-click on its edge restores.
    var DOCK_WIDTH = 360;
    var DOCK_MIN_WIDTH = 280;
    // 720 was reachable in one fast pull, and past it the column simply stopped under the pointer:
    // that reads as a broken drag, not as a limit. The ceiling is still a share of the window.
    var DOCK_MAX_WIDTH = 960;
    var DOCK_WIDTH_KEY = 'dsh-aikb:dock-width';

    // The ceiling is read at clamp time rather than at load time: a width stored on a wide screen
    // must not leave the column wider than the page once the window is narrow.
    function dockWidthCeiling() {
      var viewport = 0;
      try { viewport = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 0; } catch (error) { viewport = 0; }
      return viewport > 0 ? Math.min(DOCK_MAX_WIDTH, Math.round(viewport * 0.8)) : DOCK_MAX_WIDTH;
    }

    // The live width is a custom property, not the React style: a drag then writes one string on one
    // node per pointer move — the way the host's own column resizes — instead of re-rendering the
    // transcript for every pixel. State only records where a drag ended, so the width survives a reload.
    var DOCK_WIDTH_VAR = '--dsh-aikb-dock-width';

    function applyDockWidth(node, value) {
      if (!node || !node.style || typeof node.style.setProperty !== 'function') return;
      node.style.setProperty(DOCK_WIDTH_VAR, value + 'px');
    }

    function dockWidthCss(fallback) {
      return 'var(' + DOCK_WIDTH_VAR + ', ' + fallback + 'px)';
    }

    function clampDockWidth(value) {
      var next = Number(value);
      if (!isFinite(next)) return DOCK_WIDTH;
      var ceiling = Math.max(DOCK_MIN_WIDTH, dockWidthCeiling());
      return Math.max(DOCK_MIN_WIDTH, Math.min(ceiling, Math.round(next)));
    }

    // Storage is optional. A browser that refuses it costs the width its memory, not the drag, so a
    // failure here leaves the column usable instead of taking the view down with it.
    function readDockWidth() {
      try {
        var raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(DOCK_WIDTH_KEY);
        if (raw === null || raw === '') return DOCK_WIDTH;
        return clampDockWidth(raw);
      } catch (error) {
        return DOCK_WIDTH;
      }
    }

    function writeDockWidth(value) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(DOCK_WIDTH_KEY, String(clampDockWidth(value)));
      } catch (error) { /* the width lasts for this view only */ }
    }

    function useDockWidth() {
      var state = React.useState(readDockWidth);
      var width = state[0], setWidth = state[1];
      React.useEffect(function () {
        if (typeof window === 'undefined' || !window.addEventListener) return undefined;
        var sync = function () { setWidth(function (current) { return clampDockWidth(current); }); };
        window.addEventListener('resize', sync);
        return function () { if (window.removeEventListener) window.removeEventListener('resize', sync); };
      }, []);
      return { width: width, setWidth: setWidth };
    }

    // A drag writes the width once per frame. Without a memo that is also one full re-render of the
    // transcript per frame — every answer re-parsed as markdown, once per pixel — which is what makes a
    // drag feel like it is sinking instead of following the pointer. The test renderer has no useMemo,
    // so the fallback recomputes rather than taking the page down.
    var useMemo = typeof React.useMemo === 'function'
      ? React.useMemo
      : function (factory) { return factory(); };

    function chatUrl(sessionId) {
      return CHAT + '/events?sessionId=' + encodeURIComponent(sessionId);
    }

    function chatPost(path, body) {
      return fetch(CHAT + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then(readJson);
    }

    function describe(status, body) {
      var error = body && body.error;
      if (status === 200 && body && body.ok) return null;
      if (error && error.message) return String(error.message);
      if (status === 404) return '宿主还没有注册知识库对话接口：重启 DSH 后再试。';
      return '请求失败（HTTP ' + status + '）。';
    }

    // A view component cannot see its own place in the host layout, so it looks for the pane it was
    // rendered into. A tab the host opened but never revealed is not on screen; drawing its content
    // anywhere off stage (a settings page behind an open conversation) puts a stray frame in that
    // conversation's lower right corner.
    function hideWhenOffscreen() {
      var refState = React.useState(null);
      var node = refState[0], setNode = refState[1];
      var offState = React.useState(false);
      var off = offState[0], setOff = offState[1];
      React.useEffect(function () {
        if (!node || typeof document === 'undefined' || typeof window === 'undefined' || !window.getComputedStyle) return undefined;
        var hidden = function (el) {
          for (var cur = el; cur && cur !== document.body; cur = cur.parentElement) {
            var style = window.getComputedStyle(cur);
            if (style.display === 'none' || style.visibility === 'hidden' || cur.hidden) return true;
          }
          return !node.isConnected;
        };
        var sync = function () { setOff(hidden(node)); };
        sync();
        if (typeof MutationObserver !== 'function') return undefined;
        var observer = new MutationObserver(sync);
        for (var cur = node; cur && cur !== document.body; cur = cur.parentElement) {
          observer.observe(cur, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
        }
        return function () { observer.disconnect(); };
      }, [node]);
      return off
        ? { position: 'absolute', left: -9999, top: 0, width: 1, height: 1, overflow: 'hidden', pointerEvents: 'none' }
        : { position: 'relative' };
    }

    // The host stamps the session id on the conversation root and hands a view no props at all, so
    // the id is read from the tree this page was mounted into. The retry covers the first paint,
    // where the attribute can land one commit after the view itself.
    function useSessionId(shellRef) {
      var state = React.useState('');
      var id = state[0], setId = state[1];
      React.useEffect(function () {
        var node = shellRef && shellRef.current;
        if (!node || typeof node.closest !== 'function') return undefined;
        var read = function () {
          var root = node.closest('[data-conversation-session]');
          var next = root && typeof root.getAttribute === 'function' ? String(root.getAttribute('data-conversation-session') || '') : '';
          if (next) setId(next);
        };
        read();
        if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return undefined;
        var timer = window.setTimeout(read, 400);
        return function () { window.clearTimeout(timer); };
      }, []);
      return id;
    }

    // One poll loop per open column. The host answers with the tail of the session log, so a turn
    // that is still running shows up on the next tick without a stream to keep alive, and a failed
    // poll keeps the messages already on screen instead of blanking the column.
    function useChatLog(sessionId, version) {
      var state = React.useState({ messages: [], error: '' });
      var log = state[0], setLog = state[1];
      React.useEffect(function () {
        if (!sessionId) return undefined;
        var stopped = false;
        var pull = function () {
          fetch(chatUrl(sessionId))
            .then(readJson)
            .then(function (res) {
              if (stopped) return;
              if (res.status === 200 && res.body && res.body.ok) {
                setLog({ messages: Array.isArray(res.body.messages) ? res.body.messages : [], error: '' });
                return;
              }
              setLog(function (prev) { return { messages: prev.messages, error: describe(res.status, res.body) }; });
            })
            .catch(function (error) {
              if (stopped) return;
              setLog(function (prev) { return { messages: prev.messages, error: String(error && error.message || error) }; });
            });
        };
        pull();
        var timer = typeof window !== 'undefined' && window.setInterval ? window.setInterval(pull, CHAT_POLL_MS) : null;
        return function () {
          stopped = true;
          if (timer !== null) window.clearInterval(timer);
        };
      }, [sessionId, version]);
      return log;
    }



    // Typing here is typing in the conversation: the composer is a service-backed draft, not a DOM
    // input, and this page hides the host's own editor while its column is on screen. Writing through
    // `conversation.input` reaches the same draft the conversation tab shows, with no focus and no
    // synthetic key events.
    var clientCtx = null;

    function composerInput(sessionId) {
      if (clientCtx === null || typeof clientCtx.get !== 'function' || !sessionId) return null;
      try {
        var conversation = clientCtx.get('conversation');
        var sessions = clientCtx.get('sessions');
        if (!conversation || !sessions || !conversation.input || typeof conversation.input.for !== 'function') return null;
        if (typeof sessions.scope !== 'function') return null;
        var scoped = sessions.scope(sessionId);
        if (!scoped) return null;
        var input = conversation.input.for(scoped);
        if (!input || !input.state || typeof input.state.getSnapshot !== 'function' || typeof input.insertText !== 'function') return null;
        return input;
      } catch (error) {
        // A host build without the input service keeps the two boxes separate; the column still sends.
        return null;
      }
    }

    function composerDraft(input) {
      try {
        var snapshot = input.state.getSnapshot();
        return snapshot && typeof snapshot.draft === 'string' ? snapshot : null;
      } catch (error) {
        return null;
      }
    }

    // The span covers the whole draft and carries the revision it was read at, so a write fails instead
    // of landing on top of an edit made in the conversation in between.
    function writeComposer(input, text) {
      var snapshot = composerDraft(input);
      if (!snapshot) return false;
      if (snapshot.draft === text) return true;
      try {
        return input.insertText(text, { start: 0, end: snapshot.draft.length, draftRev: snapshot.draftRev }) === true;
      } catch (error) {
        return false;
      }
    }

    // A mirror, not an owner: an empty box and a box this column wrote are fair game. Anything else was
    // typed in the conversation itself and stays until that person sends or clears it.
    function useComposerMirror(sessionId, draft, setDraft) {
      var wrote = React.useRef(null);
      var opened = React.useRef(false);
      var sharedState = React.useState(false);
      var shared = sharedState[0], setShared = sharedState[1];
      React.useEffect(function () {
        var input = composerInput(sessionId);
        setShared(input !== null);
        if (input === null) return;
        if (!opened.current) {
          opened.current = true;
          var opening = composerDraft(input);
          if (opening && opening.draft !== '') {
            wrote.current = opening.draft;
            setDraft(opening.draft);
            return;
          }
        }
        var snapshot = composerDraft(input);
        if (!snapshot) return;
        if (snapshot.draft !== '' && wrote.current !== null && snapshot.draft !== wrote.current) return;
        if (writeComposer(input, draft)) wrote.current = draft;
      }, [sessionId, draft]);
      return {
        shared: shared,
        clear: function () {
          var input = composerInput(sessionId);
          if (input === null) return;
          writeComposer(input, '');
          wrote.current = '';
        },
      };
    }


    // The column itself: the same conversation, shown where the vault work happens. Its input is the
    // host's own draft, so a thought can be typed here and finished in the conversation tab.
    var DOCK_BTN = { padding: '0 10px', height: 26, fontSize: 12, fontFamily: 'inherit', color: TOK.text, background: 'transparent', border: '1px solid ' + TOK.border, borderRadius: 6, cursor: 'pointer' };
    var DOCK_FIELD = { width: '100%', boxSizing: 'border-box', resize: 'none', minHeight: 62, padding: '6px 8px', fontFamily: 'inherit', fontSize: 12, lineHeight: 1.55, color: TOK.text, background: 'transparent', border: '1px solid ' + TOK.border, borderRadius: 6 };
    var DOCK_SEND = { padding: '5px 10px', fontSize: 12, fontFamily: 'inherit', color: TOK.text, background: 'transparent', border: '1px solid ' + TOK.border, borderRadius: 6, cursor: 'pointer' };

    // One foldable row. Thinking and tool calls are the road, not the answer, so they start closed;
    // the label says what is inside without opening it.
    function DockFold(props) {
      var openState = React.useState(false);
      var open = openState[0], setOpen = openState[1];
      var items = Array.isArray(props.items) ? props.items : [{ label: '', text: props.body }];
      return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
        React.createElement('button', {
          type: 'button',
          onClick: function () { setOpen(function (value) { return !value; }); },
          'data-dsh-aikb-fold': '',
          style: { display: 'flex', alignItems: 'baseline', gap: 6, width: '100%', padding: '1px 0', border: 'none', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, lineHeight: 1.6, color: TOK.faint, textAlign: 'left' },
        },
          React.createElement('span', { style: { width: 8, flex: 'none' } }, open ? '▾' : '▸'),
          React.createElement('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, props.label)),
        open
          ? React.createElement('div', {
            style: { margin: '2px 0 4px 8px', paddingLeft: 8, borderLeft: '1px solid ' + TOK.border, color: TOK.sub, maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 },
          }, items.map(function (item, itemIndex) {
            return React.createElement('div', { key: 'i' + itemIndex, style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
              item.label ? React.createElement('div', { style: { fontSize: 11, color: TOK.faint } }, item.label) : null,
              React.createElement('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.6 } }, item.text));
          }))
          : null);
    }

    // The first line is the label: it is what tells thinking from a tool call at a glance.
    function dockHeadline(text) {
      var line = String(text == null ? '' : text).split('\n')[0].trim();
      return line.length > 48 ? line.slice(0, 48) + '…' : line;
    }

    // One step, not one call. Thinking and the calls made because of it belong together, so the
    // column counts blocks the way the transcript does: a run of reasoning and tool calls between two
    // pieces of prose is one closed row, and the answer stays the answer.
    function dockBlocks(parts) {
      var blocks = [];
      (parts || []).forEach(function (part) {
        if (part && (part.kind === 'reasoning' || part.kind === 'tool')) {
          var last = blocks[blocks.length - 1];
          if (last && last.kind === 'steps') { last.items.push(part); return; }
          blocks.push({ kind: 'steps', items: [part] });
          return;
        }
        blocks.push({ kind: 'text', text: String(part && part.text == null ? '' : part.text) });
      });
      return blocks;
    }

    function dockStepsLabel(items) {
      var calls = 0;
      items.forEach(function (part) { if (part && part.kind === 'tool') calls += 1; });
      if (calls === 0) return '思考过程 · ' + items.length + ' 段';
      return '思考与工具调用 · ' + items.length + ' 步';
    }

    // ---- the answer, rendered -------------------------------------------
    // The column carries the same history as the transcript above it, so the answer has to read the
    // same way: headings, lists, code and links are drawn, not printed as source. This is small on
    // purpose — no dependency, and it builds elements instead of an HTML string, so nothing a message
    // says can ever arrive in the page as markup.
    var DOCK_CODE = { margin: '4px 0', padding: '6px 8px', background: TOK.card, border: '1px solid ' + TOK.border, borderRadius: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 11.5, lineHeight: 1.55, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', overflowX: 'auto' };
    var DOCK_MONO = { padding: '0 3px', background: TOK.card, border: '1px solid ' + TOK.border, borderRadius: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '0.94em' };
    var DOCK_INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|\*[^*\n]+\*|_[^_\n]+_)/g;

    // Inline spans only: bold, code, link, emphasis. Anything else stays the text it was.
    function dockInline(text) {
      var source = String(text == null ? '' : text);
      var out = [];
      var last = 0;
      var match;
      DOCK_INLINE.lastIndex = 0;
      while ((match = DOCK_INLINE.exec(source)) !== null) {
        if (match.index > last) out.push(source.slice(last, match.index));
        var token = match[1];
        var key = 's' + out.length;
        if (token.slice(0, 2) === '**') {
          out.push(React.createElement('strong', { key: key, style: { fontWeight: 600 } }, token.slice(2, -2)));
        } else if (token.charAt(0) === '`') {
          out.push(React.createElement('code', { key: key, style: DOCK_MONO }, token.slice(1, -1)));
        } else if (token.charAt(0) === '[') {
          var cut = token.indexOf('](');
          out.push(React.createElement('a', { key: key, href: token.slice(cut + 2, -1), target: '_blank', rel: 'noreferrer', style: { color: TOK.text, textDecoration: 'underline' } }, token.slice(1, cut)));
        } else {
          out.push(React.createElement('em', { key: key, style: { fontStyle: 'italic' } }, token.slice(1, -1)));
        }
        last = match.index + token.length;
      }
      if (last < source.length) out.push(source.slice(last));
      return out;
    }

    // Block level: fences, headings, rules, lists, quotes, paragraphs. Lines inside a paragraph stay
    // on their own line, because a model that wrote two lines meant two lines.
    function dockMarkdown(text) {
      var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
      var blocks = [];
      var paragraph = [];
      var list = null;
      var fence = null;
      var flushParagraph = function () {
        if (paragraph.length === 0) return;
        var children = [];
        paragraph.forEach(function (line, index) {
          if (index > 0) children.push(React.createElement('br', { key: 'b' + index }));
          children.push.apply(children, dockInline(line));
        });
        blocks.push(React.createElement('div', { key: 'p' + blocks.length, style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, children));
        paragraph = [];
      };
      var flushList = function () {
        if (list === null) return;
        var tag = list.ordered ? 'ol' : 'ul';
        var style = { margin: '2px 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 1, listStyleType: list.ordered ? 'decimal' : 'disc' };
        blocks.push(React.createElement(tag, { key: 'l' + blocks.length, style: style },
          list.items.map(function (item, index) {
            return React.createElement('li', { key: 'i' + index, style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, dockInline(item));
          })));
        list = null;
      };
      lines.forEach(function (line) {
        if (fence !== null) {
          if (/^\s*```/.test(line)) {
            blocks.push(React.createElement('pre', { key: 'c' + blocks.length, style: DOCK_CODE }, fence.join('\n')));
            fence = null;
          } else {
            fence.push(line);
          }
          return;
        }
        if (/^\s*```/.test(line)) { flushParagraph(); flushList(); fence = []; return; }
        if (/^\s*$/.test(line)) { flushParagraph(); flushList(); return; }
        var heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
          flushParagraph(); flushList();
          var size = heading[1].length <= 2 ? 13.5 : 12.5;
          blocks.push(React.createElement('div', { key: 'h' + blocks.length, style: { margin: heading[1].length <= 2 ? '6px 0 2px' : '4px 0 1px', fontSize: size, fontWeight: 600, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, dockInline(heading[2])));
          return;
        }
        if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
          flushParagraph(); flushList();
          blocks.push(React.createElement('hr', { key: 'r' + blocks.length, style: { margin: '6px 0', border: 'none', borderTop: '1px solid ' + TOK.border } }));
          return;
        }
        var ordered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
        var bullet = ordered ? null : /^\s*[-*+]\s+(.*)$/.exec(line);
        if (ordered || bullet) {
          flushParagraph();
          var wantsOrdered = !!ordered;
          if (list !== null && list.ordered !== wantsOrdered) flushList();
          if (list === null) list = { ordered: wantsOrdered, items: [] };
          list.items.push(ordered ? ordered[2] : bullet[1]);
          return;
        }
        var quote = /^\s*>\s?(.*)$/.exec(line);
        if (quote) {
          flushParagraph(); flushList();
          blocks.push(React.createElement('div', { key: 'q' + blocks.length, style: { margin: '2px 0', paddingLeft: 8, borderLeft: '2px solid ' + TOK.border, color: TOK.sub, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, dockInline(quote[1])));
          return;
        }
        paragraph.push(line);
      });
      if (fence !== null) blocks.push(React.createElement('pre', { key: 'c' + blocks.length, style: DOCK_CODE }, fence.join('\n')));
      flushParagraph();
      flushList();
      return blocks;
    }

    function dockParts(message) {
      return Array.isArray(message.parts) && message.parts.length > 0 ? message.parts : null;
    }

    function KbChatDock(props) {
      var sessionId = props.sessionId;
      // A send is acknowledged before the host commits the turn, so the column pulls again the moment
      // the input clears instead of showing a gap until the next tick.
      var versionState = React.useState(0);
      var version = versionState[0], bumpVersion = versionState[1];
      var log = useChatLog(sessionId, version);
      var messages = log.messages;
      var draftState = React.useState('');
      var draft = draftState[0], setDraft = draftState[1];
      var failState = React.useState('');
      var fail = failState[0], setFail = failState[1];
      var busyState = React.useState(false);
      var busy = busyState[0], setBusy = busyState[1];
      var mirror = useComposerMirror(sessionId, draft, setDraft);
      var listRef = React.useRef(null);
      // Following the tail is what makes the column usable while a turn runs: the newest message is
      // the one being watched, and it is at the bottom by definition.
      React.useEffect(function () {
        var node = listRef.current;
        if (node) node.scrollTop = node.scrollHeight;
      }, [messages.length, busy]);
      var submit = function () {
        var text = String(draft == null ? '' : draft).trim();
        if (text === '' || busy || !sessionId) return;
        if (text.length > MAX_TEXT) { setFail('一条消息最多 ' + MAX_TEXT + ' 字。'); return; }
        setBusy(true);
        setFail('');
        chatPost('/send', { sessionId: sessionId, text: text })
          .then(function (res) {
            var error = describe(res.status, res.body);
            setBusy(false);
            if (error) { setFail(sessionId ? error + '（会话 ' + sessionId + '）' : error); return; }
            setDraft('');
            mirror.clear();
            bumpVersion(function (count) { return count + 1; });
          })
          .catch(function (error) {
            setBusy(false);
            setFail(String(error && error.message || error));
          });
      };
      var onKey = function (event) {
        if (!event || event.key !== 'Enter') return;
        // An IME confirms the word being composed with Enter; sending there would swallow it.
        if (event.isComposing || event.keyCode === 229) return;
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        submit();
      };
      var rows = useMemo(function () {
        return messages.map(function (message, index) {
        var mine = message.role === 'user';
        // The road folds once per answer: every reasoning and tool call between two pieces of prose
        // shares one closed row, and what is left is the answer itself, rendered instead of printed.
        var parts = mine ? null : dockParts(message);
        var body = mine
          ? message.text
          : (parts === null
            ? dockMarkdown(message.text)
            : dockBlocks(parts).map(function (block, blockIndex) {
              var key = 'b' + blockIndex;
              if (block.kind === 'steps') {
                return React.createElement(DockFold, {
                  key: key,
                  label: dockStepsLabel(block.items),
                  items: block.items.map(function (part) {
                    return {
                      label: part.kind === 'reasoning' ? '思考 · ' + dockHeadline(part.text) : '工具调用 · ' + String(part.name || 'tool'),
                      text: String(part.text == null ? '' : part.text),
                    };
                  }),
                });
              }
              return React.createElement('div', { key: key, style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } }, dockMarkdown(block.text));
            }));
        return React.createElement('div', {
          key: String(message.seq) + '-' + index,
          style: {
            alignSelf: mine ? 'flex-end' : 'stretch',
            maxWidth: mine ? '92%' : '100%',
            padding: mine ? '7px 9px' : '2px 0',
            borderRadius: 8,
            border: mine ? '1px solid ' + TOK.border : 'none',
            background: mine ? TOK.card : 'transparent',
            fontSize: 12,
            lineHeight: 1.6,
            color: TOK.text,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          },
        }, body);
        });
      }, [messages]);
      var asideRef = React.useRef(null);
      var dockWidth = useDockWidth();
      var width = dockWidth.width;
      var setWidth = dockWidth.setWidth;
      // The node is told the width whenever state changes — mount, a resize clamp, and once at the end
      // of a drag. Everything in between is written by the drag itself.
      React.useEffect(function () {
        applyDockWidth(asideRef.current, width);
      }, [width]);
      var grabbingState = React.useState(false);
      var grabbing = grabbingState[0], setGrabbing = grabbingState[1];
      // A sampled width is painted once per animation frame, not once per pointer event. A fast pull
      // arrives far quicker than a transcript can be laid out at the new width, so a write per sample
      // queues that work up: the column trails the hand and, once the backlog is a second deep, it
      // looks frozen. Only the newest sample is ever laid out, so it can lag a frame but never stall.
      var nextFrame = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? function (run) { return window.requestAnimationFrame(run); }
        : function (run) { return setTimeout(run, 16); };
      var dropFrame = typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
        ? function (id) { window.cancelAnimationFrame(id); }
        : function (id) { clearTimeout(id); };
      // The edge between the page and the column is the handle. The column hangs off the right of the
      // page, so dragging left has to widen it: the delta is inverted here instead of by which side the
      // handle claims.
      //
      // The pointer is captured for the length of the drag. Watching moves on the document is not
      // enough on its own: a fast pull can release the button outside the window and then no mouseup
      // ever reaches the page — the drag stays live at its last width, which is the other way this
      // column used to stop dead under the pointer.
      var startDrag = function (event) {
        if (!event || (typeof event.button === 'number' && event.button !== 0)) return;
        if (typeof document === 'undefined' || !document.addEventListener) return;
        event.preventDefault();
        var handle = event.currentTarget || null;
        var pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
        if (pointerId !== null && handle && typeof handle.setPointerCapture === 'function') {
          try { handle.setPointerCapture(pointerId); } catch (error) { /* moves still arrive on the document */ }
        }
        var startX = event.clientX;
        var startWidth = asideRef.current && asideRef.current.getBoundingClientRect
          ? Math.round(asideRef.current.getBoundingClientRect().width) || width
          : width;
        var latest = startWidth;
        var frame = 0;
        var done = false;
        var root = typeof document !== 'undefined' ? document.body : null;
        var selectBefore = root && root.style ? root.style.userSelect : '';
        var cursorBefore = root && root.style ? root.style.cursor : '';
        if (root && root.style) { root.style.userSelect = 'none'; root.style.cursor = 'col-resize'; }
        setGrabbing(true);
        var flush = function () {
          frame = 0;
          if (!done) applyDockWidth(asideRef.current, latest);
        };
        var mine = function (sample) {
          return pointerId === null || !sample || typeof sample.pointerId !== 'number' || sample.pointerId === pointerId;
        };
        var onMove = function (moveEvent) {
          if (!moveEvent || !mine(moveEvent)) return;
          latest = clampDockWidth(startWidth + (startX - moveEvent.clientX));
          // One write per frame; the samples this one overtook are never laid out at all.
          if (!frame) frame = nextFrame(flush);
        };
        var detach = function () {
          document.removeEventListener('pointermove', onMove, true);
          document.removeEventListener('pointerup', endDrag, true);
          document.removeEventListener('pointercancel', endDrag, true);
          document.removeEventListener('mousemove', onMove, true);
          document.removeEventListener('mouseup', endDrag, true);
          if (typeof window !== 'undefined' && window.removeEventListener) window.removeEventListener('blur', endDrag, true);
        };
        var endDrag = function (endEvent) {
          if (done || !mine(endEvent)) return;
          done = true;
          if (frame) { dropFrame(frame); frame = 0; }
          detach();
          if (pointerId !== null && handle && typeof handle.releasePointerCapture === 'function') {
            try { handle.releasePointerCapture(pointerId); } catch (error) { /* already released */ }
          }
          if (root && root.style) { root.style.userSelect = selectBefore; root.style.cursor = cursorBefore; }
          // The last sample is painted here even when its frame never ran, so a release never leaves
          // the column a frame behind where the pointer was let go.
          applyDockWidth(asideRef.current, latest);
          setWidth(latest);
          setGrabbing(false);
          writeDockWidth(latest);
        };
        document.addEventListener('pointermove', onMove, true);
        document.addEventListener('pointerup', endDrag, true);
        document.addEventListener('pointercancel', endDrag, true);
        document.addEventListener('mousemove', onMove, true);
        document.addEventListener('mouseup', endDrag, true);
        if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('blur', endDrag, true);
      };
      var resetWidth = function () {
        setWidth(DOCK_WIDTH);
        writeDockWidth(DOCK_WIDTH);
      };
      // Pointer events where the host has them, the mouse pair where it does not; both land in
      // startDrag, so there is a single drag to reason about.
      var dockGrabProps = {
        'data-dsh-aikb-dock-grab': '',
        onDoubleClick: resetWidth,
        title: '拖动调整宽度，双击恢复默认',
        style: {
          position: 'absolute', top: 0, bottom: 0, left: 0, width: 6,
          cursor: 'col-resize', zIndex: 3, touchAction: 'none',
          background: grabbing ? TOK.accent : 'transparent',
        },
      };
      if (typeof window !== 'undefined' && typeof window.PointerEvent === 'function') dockGrabProps.onPointerDown = startDrag;
      else dockGrabProps.onMouseDown = startDrag;
      var empty = sessionId === ''
        ? '正在定位当前会话…'
        : (messages.length === 0 ? '这个会话还没有消息。' : '');
      return React.createElement('aside', {
        ref: asideRef,
        'data-dsh-aikb-dock': '',
        // Both readings come from one custom property so a drag never has to re-render to take effect;
        // the fallback is the default width for the first paint, before the effect has run.
        style: { position: 'relative', flex: '0 0 ' + dockWidthCss(DOCK_WIDTH), width: dockWidthCss(DOCK_WIDTH), minWidth: 0, minHeight: 0, height: '100%', display: 'flex', flexDirection: 'column', borderLeft: '1px solid ' + TOK.border, overflow: 'hidden' },
      },
        // Overhangs the border by its own width so the pointer can find it without a visible track:
        // the column shows its edge, the handle is only the thing that is grabbable there.
        React.createElement('div', dockGrabProps),
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px 6px 12px', borderBottom: '1px solid ' + TOK.border } },
          React.createElement('span', { style: { flex: 1, fontSize: 12, color: TOK.faint } }, '对话 · 与本会话同一条历史'),
          React.createElement('button', { type: 'button', onClick: props.onClose, style: DOCK_BTN }, '收起')),
        React.createElement('div', {
          ref: listRef,
          'data-dsh-aikb-dock-log': '',
          style: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', display: 'flex', flexDirection: 'column', gap: 6, padding: 10 },
        },
          empty ? React.createElement('div', { style: { color: TOK.faint, fontSize: 12 } }, empty) : null,
          rows),
        log.error ? React.createElement('div', { style: { padding: '0 10px 6px', color: TOK.err, fontSize: 12 } }, log.error) : null,
        fail ? React.createElement('div', { style: { padding: '0 10px 6px', color: TOK.err, fontSize: 12 } }, fail) : null,
        React.createElement('div', { style: { borderTop: '1px solid ' + TOK.border, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 } },
          React.createElement('textarea', {
            value: draft,
            onChange: function (event) { setDraft(event.target.value); },
            onKeyDown: onKey,
            placeholder: '写点什么，Enter 发送',
            rows: 3,
            'data-dsh-aikb-dock-input': '',
            style: DOCK_FIELD,
          }),
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            React.createElement('span', { style: { flex: 1, fontSize: 11, color: TOK.faint } },
              busy ? '发送中…' : (mirror.shared ? '与对话页同一个输入框' : 'Shift+Enter 换行')),
            React.createElement('button', {
              type: 'button',
              onClick: submit,
              disabled: busy || sessionId === '',
              style: Object.assign({}, DOCK_SEND, { opacity: busy || sessionId === '' ? 0.5 : 1 }),
            }, busy ? '发送中…' : '发送'))));
    }



    // `slots` is declared in inject, so it is read directly: a call is the one operation that
    // reports its own absence instead of taking the whole apply() down.
    function slotHost(ctx) {
      try {
        return ctx && ctx.slots ? ctx.slots : undefined;
      } catch (error) {
        return undefined;
      }
    }

    function apply(ctx) {
      clientCtx = ctx;
      var slots = slotHost(ctx);
      if (!slots || typeof slots.inject !== 'function') return;
      // Exactly one host slot, and it is the view itself. Claiming any other host slot name (the
      // conversation factory, the input bar) makes ownership of that slot ambiguous, the host's own
      // ui-conversation entry fails to activate, and the whole View strip — this view included —
      // stops showing up. Everything else this plugin renders lives inside that view, its chat
      // column included: a dock needs no host name at all.
      //
      // The page owns its own dock; the host supplies no session id to a view, so the surface finds
      // the conversation it belongs to from the tree it was mounted into.
      function KbView() {
        return React.createElement(KbSurface);
      }
      slots.inject('conversation.view', () => slots.register({
        name: 'conversation.view',
        id: ID,
        order: 40,
        label: () => '知识库',
      }, KbView));
      // One page inside DSH Settings (the shell declares the slot; late mount is handled by inject).
      slots.inject('settings.section', () => slots.register({
        name: 'settings.section',
        id: 'dsh-aikb-settings',
        order: 120,
        label: () => '知识库',
      }, () => React.createElement(KbSettings)));
    }

    exports.name = 'dsh-aikb';
    // Only services the plugin actually touches: the host answers `ctx.get` for exactly these and
    // rejects every other read, so a service is never reached by name alone. No slot-owning service
    // beyond 'slots' is declared: see the note above the view registration.
    exports.inject = ['slots'];
    exports.apply = apply;
    return module.exports;
  },
});
