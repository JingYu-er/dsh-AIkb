/* dsh-AIkb Obsidian-style note pane.
   Loaded after the original page script: it reuses byId/current/notes/openNote hooks
   and upgrades the tree + the editor into an edit/split/read workspace. */
(function () {
  'use strict';

  var R = window.KbNoteRender;
  if (!R || typeof byId === 'undefined') return;

  var ids = ['preview', 'nbody', 'nsplit', 'ewrap', 'pwrap', 'modeSeg', 'dirty', 'count', 'expandall', 'collapseall', 'wc'];
  ids.forEach(function (id) { if (!byId[id]) byId[id] = document.getElementById(id); });

  var NOTE_MODES = ['edit', 'split', 'read'];
  var MODE_KEY = 'kb.noteMode';
  var noteMode = 'split';
  try {
    var savedMode = localStorage.getItem(MODE_KEY);
    if (NOTE_MODES.indexOf(savedMode) >= 0) noteMode = savedMode;
  } catch (err) { /* private mode */ }

  var dirty = false;
  var previewTimer = null;
  var mathState = 'idle'; // idle | loading | ready | failed

  function safe(value) { return R.esc(value); }
  function attr(value) { return R.attr(value); }

  function iconFile() {
    return '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M9 1.9v3.1h3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  }
  function iconFolder(open) {
    return '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="' + (open
      ? 'M1.8 6.2h12.4l-1.4 7H3.2z M1.8 6.2V3.4h4l1.3 1.4h4.4v1.4'
      : 'M1.8 3.4h4l1.3 1.4h7.1v8.8H1.8z') + '" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  }

  function renderNode(node, prefix) {
    var html = '';
    var dirs = Object.keys(node.dirs).sort(function (a, b) { return a.localeCompare(b, 'zh'); });
    dirs.forEach(function (dir) {
      var path = prefix === '' ? dir : prefix + '/' + dir;
      var open = expanded[path] === true;
      html += '<div class="tree-row folder-row" data-d="' + attr(path) + '" title="' + attr(path) + '">'
        + '<span class="tw">' + (open ? '▾' : '▸') + '</span>'
        + '<span class="ico-wrap">' + iconFolder(open) + '</span>'
        + '<span class="lbl">' + safe(dir) + '</span></div>';
      if (open) html += '<div class="folder">' + renderNode(node.dirs[dir], path) + '</div>';
    });
    node.files.slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'zh'); }).forEach(function (file) {
      var label = file.name.replace(/\.md$/i, '');
      html += '<div class="tree-row note' + (file.path === current ? ' on' : '') + '" data-p="' + attr(file.path) + '" title="' + attr(file.path) + '">'
        + '<span class="tw"></span><span class="ico-wrap">' + iconFile() + '</span>'
        + '<span class="lbl">' + safe(label) + '</span></div>';
    });
    return html;
  }

  function renderTree() {
    var filter = byId.filter.value.trim().toLowerCase();
    if (filter !== '') {
      var hits = notes.filter(function (note) { return note.toLowerCase().indexOf(filter) >= 0; }).slice(0, 300);
      byId.tree.innerHTML = hits.map(function (note) {
        return '<div class="tree-row note" data-p="' + attr(note) + '" title="' + attr(note) + '">'
          + '<span class="tw"></span><span class="ico-wrap">' + iconFile() + '</span>'
          + '<span class="lbl">' + safe(note.replace(/\.md$/i, '')) + '</span></div>';
      }).join('') || '<div class="tree-empty">没有匹配的笔记</div>';
    } else {
      byId.tree.innerHTML = renderNode(tree, '');
    }
    if (byId.count) byId.count.textContent = notes.length + ' 篇';
  }

  function allFolders(node, prefix, out) {
    Object.keys(node.dirs).forEach(function (dir) {
      var path = prefix === '' ? dir : prefix + '/' + dir;
      out.push(path);
      allFolders(node.dirs[dir], path, out);
    });
    return out;
  }

  function setDirty(next) {
    dirty = next === true;
    if (byId.dirty) {
      byId.dirty.textContent = dirty ? '● 未保存' : '';
      byId.dirty.classList.toggle('on', dirty);
    }
  }

  function updateStats() {
    if (!byId.wc) return;
    var src = byId.editor.value || '';
    var chars = src.replace(/\s+/g, '').length;
    var minutes = Math.max(1, Math.round(chars / 400));
    byId.wc.textContent = chars.toLocaleString('zh-CN') + ' 字 · 约 ' + minutes + ' 分钟';
  }

  function katexRender(tex, display) {
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        return window.katex.renderToString(tex, { displayMode: display === true, throwOnError: false, strict: false, trust: false });
      } catch (err) { return ''; }
    }
    ensureKatex();
    return '';
  }

  function ensureKatex() {
    if (mathState !== 'idle') return;
    mathState = 'loading';
    var css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css';
    css.onerror = function () { mathState = 'failed'; };
    document.head.appendChild(css);
    var script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js';
    script.async = true;
    script.onload = function () { mathState = 'ready'; renderPreview(); };
    script.onerror = function () { mathState = 'failed'; };
    document.head.appendChild(script);
  }

  function assetUrl(name) {
    return '/api/asset?from=' + encodeURIComponent(current || '') + '&name=' + encodeURIComponent(name);
  }

  function renderPreview() {
    if (!byId.preview) return;
    byId.preview.innerHTML = R.render(byId.editor.value, { assetUrl: assetUrl, math: katexRender });
    updateStats();
  }

  function schedulePreview() {
    if (previewTimer !== null) clearTimeout(previewTimer);
    previewTimer = setTimeout(function () { previewTimer = null; renderPreview(); }, 160);
  }

  function applyMode(mode) {
    var next = NOTE_MODES.indexOf(mode) >= 0 ? mode : 'split';
    noteMode = next;
    if (byId.pane) byId.pane.setAttribute('data-mode', next);
    if (byId.modeSeg) {
      Array.prototype.forEach.call(byId.modeSeg.querySelectorAll('button'), function (button) {
        button.classList.toggle('on', button.getAttribute('data-mode') === next);
        button.setAttribute('aria-selected', button.getAttribute('data-mode') === next ? 'true' : 'false');
      });
    }
    try { localStorage.setItem(MODE_KEY, next); } catch (err) { /* private mode */ }
    if (next !== 'edit') renderPreview();
  }

  function resolveWiki(target) {
    var raw = String(target || '').trim().replace(/\\/g, '/');
    if (raw === '') return '';
    var withMd = /\.md$/i.test(raw) ? raw : raw + '.md';
    var exact = notes.indexOf(withMd);
    if (exact >= 0) return withMd;
    var dir = current.indexOf('/') >= 0 ? current.slice(0, current.lastIndexOf('/')) : '';
    if (dir !== '') {
      var rel = dir + '/' + withMd;
      if (notes.indexOf(rel) >= 0) return rel;
    }
    var base = raw.split('/').pop().replace(/\.md$/i, '').toLowerCase();
    var candidates = notes.filter(function (note) {
      return note.split('/').pop().replace(/\.md$/i, '').toLowerCase() === base;
    });
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1 && dir !== '') {
      var same = candidates.filter(function (note) { return note.indexOf(dir + '/') === 0; });
      if (same.length === 1) return same[0];
    }
    return candidates[0] || '';
  }

  async function openNote(p) {
    if (dirty && current && current !== p && !confirm('「' + current + '」还有未保存的修改，确定要换一篇吗？')) return;
    current = p;
    expandAncestors(p);
    renderTree();
    try {
      var response = await fetch('/api/note?path=' + encodeURIComponent(p));
      var data = await response.json();
      if (!data.ok) { byId.status.textContent = '读取失败'; return; }
      byId.path.textContent = p;
      byId.path.title = p;
      byId.editor.value = data.text;
      currentMtime = data.mtime || 0;
      byId.save.disabled = false;
      byId.fb.disabled = false;
      byId.histbtn.disabled = false;
      byId.histrow.style.display = 'none';
      byId.histsel.innerHTML = '';
      byId.histmsg.textContent = '';
      byId.status.textContent = '';
      setDirty(false);
      applyMode(noteMode);
      if (byId.pwrap) byId.pwrap.scrollTop = 0;
      loadLinks(p);
    } catch (err) {
      byId.status.textContent = '读取失败';
    }
  }

  // Sidebar controls.
  if (byId.expandall) byId.expandall.onclick = function () {
    allFolders(tree, '', []).forEach(function (path) { expanded[path] = true; });
    renderTree();
  };
  if (byId.collapseall) byId.collapseall.onclick = function () {
    Object.keys(expanded).forEach(function (path) { delete expanded[path]; });
    renderTree();
  };
  if (byId.modeSeg) byId.modeSeg.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-mode]');
    if (button) applyMode(button.getAttribute('data-mode'));
  });

  // Editor live preview + dirty tracking.
  byId.editor.addEventListener('input', function () {
    setDirty(true);
    schedulePreview();
  });
  byId.editor.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      byId.save.click();
    }
  });
  window.addEventListener('beforeunload', function (event) {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  // Preview click: wikilinks and copy buttons.
  byId.preview.addEventListener('click', function (event) {
    var wiki = event.target.closest('[data-wiki]');
    if (wiki) {
      event.preventDefault();
      var target = resolveWiki(wiki.getAttribute('data-wiki'));
      if (target) openNote(target);
      else byId.status.textContent = '找不到笔记：' + wiki.getAttribute('data-wiki');
      return;
    }
    var copy = event.target.closest('.copycode');
    if (copy) {
      var block = copy.closest('.codeblock');
      var code = block ? block.querySelector('pre code') : null;
      if (code && navigator.clipboard) {
        navigator.clipboard.writeText(code.textContent || '').then(function () {
          copy.textContent = '已复制';
          setTimeout(function () { copy.textContent = '复制'; }, 1200);
        }).catch(function () {});
      }
    }
  });

  // Wrap save/history so every path refreshes the preview and dirty marker.
  var originalSave = byId.save.onclick;
  byId.save.onclick = async function (event) {
    if (typeof originalSave === 'function') await originalSave.call(byId.save, event);
    var text = byId.status.textContent || '';
    if (text.indexOf('已保存') === 0) setDirty(false);
    renderPreview();
  };
  var originalHistLoad = byId.histload.onclick;
  byId.histload.onclick = async function (event) {
    if (typeof originalHistLoad === 'function') await originalHistLoad.call(byId.histload, event);
    setDirty(true);
    renderPreview();
  };
  var originalHistRestore = byId.histrestore.onclick;
  byId.histrestore.onclick = async function (event) {
    if (typeof originalHistRestore === 'function') await originalHistRestore.call(byId.histrestore, event);
    setDirty(false);
    renderPreview();
  };

  // Replace the original renderer/handlers with the tree and note workspace.
  window.render = renderTree;
  window.openNote = openNote;

  // Drag the divider; the width is remembered per browser.
  (function divider() {
    if (!byId.nsplit || !byId.nbody || !byId.ewrap) return;
    var stored = 46;
    try { stored = Number(localStorage.getItem('kb.noteSplit')) || 46; } catch (err) { /* private mode */ }
    byId.ewrap.style.flex = '0 0 ' + stored + '%';
    var dragging = false;
    function move(event) {
      if (!dragging) return;
      var box = byId.nbody.getBoundingClientRect();
      if (box.width < 2) return;
      var pct = Math.max(24, Math.min(76, ((event.clientX - box.left) / box.width) * 100));
      byId.ewrap.style.flex = '0 0 ' + pct.toFixed(2) + '%';
    }
    byId.nsplit.addEventListener('pointerdown', function (event) {
      if (byId.pane.getAttribute('data-mode') !== 'split') return;
      dragging = true;
      byId.nsplit.setPointerCapture(event.pointerId);
      byId.nsplit.classList.add('on');
      event.preventDefault();
    });
    byId.nsplit.addEventListener('pointermove', move);
    byId.nsplit.addEventListener('pointerup', function (event) {
      if (!dragging) return;
      dragging = false;
      byId.nsplit.classList.remove('on');
      try { byId.nsplit.releasePointerCapture(event.pointerId); } catch (err) { /* already released */ }
      var pct = byId.ewrap.style.flex.match(/([\d.]+)%/);
      if (pct) { try { localStorage.setItem('kb.noteSplit', pct[1]); } catch (err) { /* private mode */ } }
    });
    byId.nsplit.addEventListener('dblclick', function () {
      byId.ewrap.style.flex = '0 0 46%';
      try { localStorage.setItem('kb.noteSplit', '46'); } catch (err) { /* private mode */ }
    });
  })();

  renderTree();
  applyMode(noteMode);
  renderPreview();
})();
