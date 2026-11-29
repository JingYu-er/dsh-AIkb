/* dsh-AIkb Obsidian-style live note pane.
   Loaded after the original page script: it reuses byId/current/notes hooks and
   turns the preview into a block workspace. Clicking a block swaps only that block
   for a source textarea; every other block stays rendered. */
(function () {
  'use strict';

  var R = window.KbNoteRender;
  if (!R || typeof byId === 'undefined') return;

  ['preview', 'nbody', 'ewrap', 'pwrap', 'modeSeg', 'dirty', 'count', 'expandall', 'collapseall', 'wc', 'wc2', 'livehint', 'editor', 'pane'].forEach(function (id) {
    if (!byId[id]) byId[id] = document.getElementById(id);
  });

  var noteMode = 'live';
  var currentKind = 'note';

  var dirty = false;
  var previewTimer = null;
  var mathState = 'idle'; // idle | loading | ready | failed
  var editing = null;
  var lastBlocks = [];

  function safe(value) { return R.esc(value); }
  function attr(value) { return R.attr(value); }

  function iconFile() {
    return '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M9 1.9v3.1h3" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  }
  function iconPdf() {
    return '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M9 1.9v3.1h3" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M5.2 9.2h1.1a1 1 0 0 1 0 2H5.4v1.1M8.1 9.2h1.2a1.1 1.1 0 0 1 0 2.2H8.1zM11.3 9.2v3.2" fill="none" stroke="currentColor" stroke-width=".9" stroke-linecap="round"/></svg>';
  }
  function iconImage() {
    return '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.4" y="3.1" width="11.2" height="9.8" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="6" cy="6.4" r="1.1" fill="currentColor"/><path d="M3.2 11.5l3-3 2.1 2 1.5-1.4 3 2.4" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>';
  }
  function isAttachmentName(name) {
    return /\.(pdf|png|jpe?g|gif|webp|svg|bmp|avif|ico)(?:$|[?#])/i.test(String(name || ''));
  }
  function treeKind(name) {
    if (isAttachmentName(name)) return /\.pdf(?:$|[?#])/i.test(String(name || '')) ? 'pdf' : 'image';
    return 'note';
  }
  function isTreeFile(name) {
    return /\.(md|pdf|png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i.test(String(name || ''));
  }
  function iconFolder(open) {
    return '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="' + (open
      ? 'M1.8 6.2h12.4l-1.4 7H3.2z M1.8 6.2V3.4h4l1.3 1.4h4.4v1.4'
      : 'M1.8 3.4h4l1.3 1.4h7.1v8.8H1.8z') + '" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
  }

  function renderNode(node, prefix) {
    var html = '';
    Object.keys(node.dirs).sort(function (a, b) { return a.localeCompare(b, 'zh'); }).forEach(function (dir) {
      var path = prefix === '' ? dir : prefix + '/' + dir;
      var open = expanded[path] === true;
      html += '<div class="tree-row folder-row" data-d="' + attr(path) + '" title="' + attr(path) + '">'
        + '<span class="tw">' + (open ? '▾' : '▸') + '</span>'
        + '<span class="ico-wrap">' + iconFolder(open) + '</span>'
        + '<span class="lbl">' + safe(dir) + '</span></div>';
      if (open) html += '<div class="folder">' + renderNode(node.dirs[dir], path) + '</div>';
    });
    node.files.filter(function (file) { return isTreeFile(file.name); }).sort(function (a, b) { return a.name.localeCompare(b.name, 'zh'); }).forEach(function (file) {
      var kind = treeKind(file.name);
      var label = kind === 'note' ? file.name.replace(/\.md$/i, '') : file.name;
      var icon = kind === 'pdf' ? iconPdf() : (kind === 'image' ? iconImage() : iconFile());
      html += '<div class="tree-row ' + (kind === 'note' ? 'note' : 'file ' + kind) + (file.path === current ? ' on' : '') + '" data-p="' + attr(file.path) + '" title="' + attr(file.path) + '">'
        + '<span class="tw"></span><span class="ico-wrap">' + icon + '</span>'
        + '<span class="lbl">' + safe(label) + '</span></div>';
    });
    return html;
  }

  function renderTree() {
    if (!byId.tree) return;
    if (!tree) { if (byId.tree.innerHTML !== '') byId.tree.innerHTML = ''; return; }
    var filter = byId.filter ? byId.filter.value.trim().toLowerCase() : '';
    var html;
    if (filter !== '') {
      var hits = files.filter(function (file) { return isTreeFile(file) && file.toLowerCase().indexOf(filter) >= 0; }).slice(0, 300);
      html = hits.map(function (file) {
        var kind = treeKind(file);
        var label = kind === 'note' ? file.replace(/\.md$/i, '') : file;
        var icon = kind === 'pdf' ? iconPdf() : (kind === 'image' ? iconImage() : iconFile());
        return '<div class="tree-row ' + (kind === 'note' ? 'note' : 'file ' + kind) + '" data-p="' + attr(file) + '" title="' + attr(file) + '">'
          + '<span class="tw"></span><span class="ico-wrap">' + icon + '</span>'
          + '<span class="lbl">' + safe(label) + '</span></div>';
      }).join('') || '<div class="tree-empty">没有匹配的文件</div>';
    } else {
      html = renderNode(tree, '');
    }
    if (byId.tree.innerHTML !== html) byId.tree.innerHTML = html;
    if (byId.count) {
      var attachments = files.filter(function (file) { return isTreeFile(file) && treeKind(file) !== 'note'; }).length;
      byId.count.textContent = notes.length + ' 篇 · ' + attachments + ' 附件';
    }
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

  /* ---- Autosave ---------------------------------------------------------------
     Every edit writes the hidden source immediately; a debounced save persists it.
     A save never closes the inline editor, so typing is not interrupted. */
  var editSeq = 0;
  var saveTimer = null;
  var saveInFlight = null;
  var AUTOSAVE_MS = 900;

  function cancelSaveTimer() {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  function scheduleSave(delay) {
    if (!current) return;
    cancelSaveTimer();
    saveTimer = setTimeout(function () {
      saveTimer = null;
      saveNow(false);
    }, typeof delay === 'number' ? delay : AUTOSAVE_MS);
  }

  async function saveNow(force) {
    if (!current) return false;
    if (saveInFlight) return saveInFlight;
    if (!force && !dirty) return true;
    cancelSaveTimer();
    var seq = editSeq;
    saveInFlight = (async function () {
      try {
        if (typeof originalSave === 'function') await originalSave.call(byId.save, {});
        var status = (byId.status && byId.status.textContent) || '';
        if (status.indexOf('已保存') === 0) {
          if (editSeq === seq) setDirty(false);
          else scheduleSave(200);
          if (!editing) renderLive();
          else updateStats();
          return editSeq === seq;
        }
        if (status.indexOf('已载入最新版本') >= 0) {
          setDirty(false);
          editing = null;
          renderLive();
          return true;
        }
        return false;
      } catch (err) {
        return false;
      } finally {
        saveInFlight = null;
      }
    })();
    return saveInFlight;
  }

  function updateStats() {
    var src = (byId.editor && byId.editor.value) || '';
    var chars = src.replace(/\s+/g, '').length;
    var minutes = Math.max(1, Math.round(chars / 400));
    var text = chars.toLocaleString('zh-CN') + ' 字 · 约 ' + minutes + ' 分钟';
    if (byId.wc) byId.wc.textContent = text;
    if (byId.wc2) byId.wc2.textContent = text;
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
    script.onload = function () {
      mathState = 'ready';
      if (!editing) renderLive();
    };
    script.onerror = function () { mathState = 'failed'; };
    document.head.appendChild(script);
  }

  function assetUrl(name) {
    // Obsidian embeds usually name a file without its folder; resolve the short
    // name against the vault file list before asking the asset route.
    var target = resolveAttachment(name) || name;
    return '/api/asset?from=' + encodeURIComponent(current || '') + '&name=' + encodeURIComponent(target);
  }

  /* ---- Markdown block scanner -------------------------------------------------
     Each block keeps absolute source offsets. Editing one block therefore does not
     disturb the source or offsets of any other block (they are shifted on input). */
  function startsBlock(line) {
    return /^\s*(?:#{1,6}\s|>|(?:[-*+]|\d+[.)])\s+|\|)/.test(line)
      || /^\s*(?:---|\*\*\*|___)\s*$/.test(line)
      || /^\s*(?:```|~~~|\$\$)\s*$/.test(line);
  }

  function splitBlocks(src) {
    var lines = src.split('\n');
    var starts = [];
    var pos = 0;
    for (var s = 0; s < lines.length; s++) {
      starts.push(pos);
      pos += lines[s].length + 1;
    }
    var blocks = [];

    function push(from, to) {
      var endOffset = to < lines.length ? starts[to] : src.length;
      var text = src.slice(starts[from], endOffset).replace(/\n+$/, '');
      if (text.trim() === '') return;
      blocks.push({ start: starts[from], end: starts[from] + text.length, text: text });
    }

    var i = 0;
    while (i < lines.length) {
      if (lines[i].trim() === '') { i++; continue; }
      var start = i;

      if (i === 0 && /^---\s*$/.test(lines[i])) {
        var jf = i + 1;
        while (jf < lines.length && !/^---\s*$/.test(lines[jf])) jf++;
        if (jf < lines.length) { i = jf + 1; push(start, i); continue; }
      }

      if (/^\s*(?:```|~~~)/.test(lines[i])) {
        var fence = lines[i].match(/^\s*(```+|~~~+)/)[1].charAt(0);
        var jf2 = i + 1;
        while (jf2 < lines.length && !new RegExp('^\\s*' + fence + '{3,}\\s*$').test(lines[jf2])) jf2++;
        i = Math.min(lines.length, jf2 + 1);
        push(start, i);
        continue;
      }

      if (/^\s*\$\$\s*$/.test(lines[i])) {
        var jm = i + 1;
        while (jm < lines.length && !/^\s*\$\$\s*$/.test(lines[jm])) jm++;
        i = Math.min(lines.length, jm + 1);
        push(start, i);
        continue;
      }

      if (/^\s*#{1,6}\s+/.test(lines[i])) {
        i++;
        push(start, i);
        continue;
      }

      if (/^\s*>/.test(lines[i])) {
        var jq = i + 1;
        while (jq < lines.length && (/^\s*>/.test(lines[jq]) || lines[jq].trim() === '')) jq++;
        i = jq;
        push(start, i);
        continue;
      }

      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i])) {
        var jl = i + 1;
        while (jl < lines.length) {
          var lt = lines[jl];
          if (lt.trim() === '') { jl++; continue; }
          if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(lt) || /^\s{2,}/.test(lt)) { jl++; continue; }
          break;
        }
        i = jl;
        push(start, i);
        continue;
      }

      if (/^\s*\|/.test(lines[i])) {
        var jt = i + 1;
        while (jt < lines.length && lines[jt].trim() !== '' && lines[jt].indexOf('|') >= 0) jt++;
        i = jt;
        push(start, i);
        continue;
      }

      var jp = i + 1;
      while (jp < lines.length && lines[jp].trim() !== '' && !startsBlock(lines[jp])) jp++;
      i = jp;
      push(start, i);
    }
    return blocks;
  }

  /* ---- Live rendering --------------------------------------------------------- */
  function renderLive() {
    if (!byId.preview) return;
    if (currentKind !== 'note') return;
    if (noteMode !== 'live') { updateStats(); return; }
    if (editing) return;
    var src = (byId.editor && byId.editor.value) || '';
    lastBlocks = splitBlocks(src);
    var scroll = byId.preview ? byId.preview.scrollTop : 0;
    if (!lastBlocks.length) {
      byId.preview.innerHTML = '<div class="live-empty">这篇笔记还没有内容。点一下这里开始写，或从左侧换一篇。</div>';
    } else {
      var parts = [];
      for (var i = 0; i < lastBlocks.length; i++) {
        parts.push('<section class="md-block" data-bi="' + i + '" tabindex="0">'
          + R.render(lastBlocks[i].text, { assetUrl: assetUrl, math: katexRender, emptyNote: false })
          + '</section>');
      }
      byId.preview.innerHTML = parts.join('');
    }
    if (byId.preview) byId.preview.scrollTop = scroll;
    updateStats();
  }

  function scheduleLive() {
    if (previewTimer !== null) clearTimeout(previewTimer);
    previewTimer = setTimeout(function () { previewTimer = null; renderLive(); }, 160);
  }

  function applyMode() {
    noteMode = 'live';
    if (byId.pane) byId.pane.setAttribute('data-mode', 'live');
    if (byId.modeSeg) {
      Array.prototype.forEach.call(byId.modeSeg.querySelectorAll('button'), function (button) {
        var on = button.getAttribute('data-mode') === 'live';
        button.classList.toggle('on', on);
        button.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
    renderLive();
  }

  /* ---- One-block inline editor ------------------------------------------------ */
  function autosize(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.max(24, ta.scrollHeight) + 'px';
  }

  function placeCaret(ta, value, clientX, clientY, blockRect) {
    var lh = parseFloat(window.getComputedStyle(ta).lineHeight);
    if (!(lh > 0)) lh = 23;
    var top = blockRect.top + 1;
    var line = Math.max(0, Math.min(value.split('\n').length - 1, Math.floor((clientY - top) / lh)));
    var col = Math.max(0, Math.min(value.split('\n')[line].length, Math.round((clientX - blockRect.left) / 8.1)));
    var offset = 0;
    for (var i = 0; i < line; i++) offset += value.split('\n')[i].length + 1;
    offset += col;
    try { ta.setSelectionRange(offset, offset); } catch (err) { /* not focused yet */ }
  }

  function onSourceKey(event) {
    var ta = event.currentTarget;
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelEdit();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && (event.key === 'Enter' || event.key.toLowerCase() === 's')) {
      event.preventDefault();
      if (event.key.toLowerCase() === 's') byId.save.click();
      else commitEdit();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      var start = ta.selectionStart;
      var end = ta.selectionEnd;
      ta.value = ta.value.slice(0, start) + '  ' + ta.value.slice(end);
      ta.setSelectionRange(start + 2, start + 2);
      onSourceInput();
    }
  }

  function onSourceInput() {
    if (!editing) return;
    var ta = editing.ta;
    var next = ta.value;
    var source = byId.editor.value;
    var delta = next.length - (editing.end - editing.start);
    byId.editor.value = source.slice(0, editing.start) + next + source.slice(editing.end);
    editing.end = editing.start + next.length;
    for (var i = editing.index + 1; i < lastBlocks.length; i++) {
      lastBlocks[i].start += delta;
      lastBlocks[i].end += delta;
    }
    lastBlocks[editing.index].text = next;
    lastBlocks[editing.index].end = editing.end;
    editing.changed = editing.changed || next !== editing.origText;
    editSeq++;
    setDirty(true);
    scheduleSave();
    updateStats();
    autosize(ta);
  }

  function commitEdit() {
    if (!editing) return;
    var ed = editing;
    editing = null;
    renderLive();
    if (ed.changed) scheduleSave(250);
  }

  function cancelEdit() {
    if (!editing) return;
    var ed = editing;
    editing = null;
    var source = byId.editor.value;
    byId.editor.value = source.slice(0, ed.start) + ed.origText + source.slice(ed.end);
    setDirty(ed.wasDirty);
    renderLive();
  }

  function beginEmpty() {
    var src = (byId.editor && byId.editor.value) || '';
    lastBlocks = [{ start: 0, end: src.length, text: src }];
    byId.preview.innerHTML = '<section class="md-block" data-bi="0" tabindex="0"></section>';
    beginEdit(0, null);
  }

  function beginEdit(index, event) {
    if (noteMode !== 'live') return;
    if (editing) commitEdit();
    var blockEl = byId.preview.querySelector('.md-block[data-bi="' + index + '"]');
    var block = lastBlocks[index];
    if (!blockEl || !block) return;
    var rect = blockEl.getBoundingClientRect();
    var ta = document.createElement('textarea');
    ta.className = 'live-src';
    ta.value = block.text;
    ta.spellcheck = false;
    ta.setAttribute('aria-label', '编辑这个 Markdown 块');
    blockEl.classList.add('editing');
    blockEl.innerHTML = '';
    blockEl.appendChild(ta);
    editing = {
      index: index,
      blockEl: blockEl,
      ta: ta,
      start: block.start,
      end: block.end,
      origText: block.text,
      wasDirty: dirty,
      changed: false
    };
    autosize(ta);
    ta.focus();
    if (event) placeCaret(ta, block.text, event.clientX, event.clientY, rect);
    else ta.setSelectionRange(block.text.length, block.text.length);
    ta.addEventListener('input', onSourceInput);
    ta.addEventListener('keydown', onSourceKey);
    ta.addEventListener('blur', function () {
      if (editing && editing.ta === ta) commitEdit();
    });
  }

  function resolveAttachment(raw) {
    if (!isAttachmentName(raw)) return '';
    var clean = String(raw || '').split('#')[0].trim();
    if (clean === '') return '';
    if (files.indexOf(clean) >= 0) return clean;
    var dir = current.indexOf('/') >= 0 ? current.slice(0, current.lastIndexOf('/')) : '';
    if (dir !== '') {
      var local = dir + '/' + clean;
      if (files.indexOf(local) >= 0) return local;
    }
    var base = clean.split('/').pop().toLowerCase();
    var candidates = files.filter(function (file) { return file.split('/').pop().toLowerCase() === base; });
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1 && dir !== '') {
      var same = candidates.filter(function (file) { return file.indexOf(dir + '/') === 0; });
      if (same.length === 1) return same[0];
    }
    return candidates[0] || '';
  }

  function resolveWiki(target) {
    var raw = String(target || '').trim().replace(/\\/g, '/');
    if (raw === '') return '';
    var attachment = resolveAttachment(raw);
    if (attachment) return attachment;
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

  function setModeEnabled(on) {
    if (!byId.modeSeg) return;
    Array.prototype.forEach.call(byId.modeSeg.querySelectorAll('button'), function (button) {
      button.disabled = !on;
    });
  }

  function attachmentUrl(p) {
    return '/api/asset?from=&name=' + encodeURIComponent(p);
  }

  function showAttachment(p, heading) {
    var page = /(?:^|&)page=(\d+)/.exec(String(heading || ''));
    var href = attachmentUrl(p);
    var view = page ? href + '#page=' + page[1] : href;
    var name = p.split('/').pop();
    var kind = treeKind(p);
    var bar = '<div class="asset-bar"><span class="asset-name">' + safe(name) + '</span>'
      + '<a class="asset-open" href="' + attr(view) + '" target="_blank" rel="noreferrer">在新页打开</a></div>';
    var body;
    if (kind === 'image') {
      body = '<div class="asset-image"><a href="' + attr(view) + '" target="_blank" rel="noreferrer">'
        + '<img src="' + attr(href) + '" alt="' + attr(name) + '"></a></div>';
    } else {
      body = '<iframe class="asset-frame" src="' + attr(view) + '" title="' + attr(name) + '"></iframe>'
        + '<div class="asset-note">PDF 用浏览器内置阅读器显示；若区域空白，点右上角“在新页打开”。</div>';
    }
    byId.preview.innerHTML = '<div class="asset">' + bar + body + '</div>';
    byId.preview.scrollTop = 0;
  }

  async function openAttachment(p, heading) {
    if (dirty && current && currentKind === 'note') {
      await saveNow(true);
      if (dirty && !confirm('「' + current + '」还有未保存的修改，确定要打开附件吗？')) return;
    }
    cancelSaveTimer();
    editing = null;
    current = p;
    currentKind = 'attachment';
    expandAncestors(p);
    renderTree();
    byId.path.textContent = p;
    byId.path.title = p;
    byId.editor.value = '';
    currentMtime = 0;
    byId.save.disabled = true;
    byId.fb.disabled = true;
    byId.histbtn.disabled = true;
    byId.histrow.style.display = 'none';
    byId.histsel.innerHTML = '';
    byId.histmsg.textContent = '';
    byId.status.textContent = '';
    setDirty(false);
    setModeEnabled(false);
    applyMode('live');
    showAttachment(p, heading);
    setLinkCount(0, 0);
    setLinksOpen(false);
    try { localStorage.setItem('kb.lastNote', p); } catch (err) {}
  }

  async function openNote(p, heading) {
    if (isAttachmentName(p)) return openAttachment(p, heading);
    if (dirty && current) {
      await saveNow(true);
      if (dirty && !confirm('「' + current + '」还有未保存的修改，确定要换一篇吗？')) return;
    }
    cancelSaveTimer();
    editing = null;
    current = p;
    currentKind = 'note';
    setModeEnabled(true);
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
      cancelSaveTimer();
      setDirty(false);
      applyMode(noteMode);
      if (byId.preview) byId.preview.scrollTop = 0;
      try { localStorage.setItem('kb.lastNote', p); } catch (err) {}
      loadLinks(p);
    } catch (err) {
      byId.status.textContent = '读取失败';
    }
  }

  /* ---- Sidebar wiring --------------------------------------------------------- */
  function adopt(el) {
    if (!el || !el.parentNode) return el;
    var fresh = el.cloneNode(false);
    el.parentNode.replaceChild(fresh, el);
    return fresh;
  }

  var oldTree = byId.tree;
  byId.tree = adopt(byId.tree);
  if (byId.tree) {
    byId.tree.addEventListener('click', function (event) {
      var dir = event.target.closest('[data-d]');
      if (dir) {
        var path = dir.getAttribute('data-d');
        expanded[path] = !expanded[path];
        renderTree();
        return;
      }
      var note = event.target.closest('.tree-row[data-p]');
      if (!note) return;
      var next = note.getAttribute('data-p');
      if (isAttachmentName(next)) { openNote(next); return; }
      if (typeof curTab !== 'undefined' && curTab === 'links') {
        if (/^inbox\//i.test(next)) {
          byId.ppath.textContent = next;
          byId.ptext.textContent = '';
          byId.pcands.innerHTML = '';
          byId.phint.textContent = '这是收件箱/队列文件，不是正式笔记：入链只对正式笔记计算。';
        } else {
          selectPNote(next);
        }
        return;
      }
      openNote(next);
    });
    if (oldTree) byId.tree.scrollTop = oldTree.scrollTop;
  }

  var obs = new MutationObserver(function () {
    if (byId.tree && byId.tree.querySelector('.row')) renderTree();
  });
  obs.observe(byId.tree, { childList: true });

  byId.filter.oninput = renderTree;

  var oldLinks = byId.links;
  byId.links = adopt(byId.links);
  if (byId.links) {
    byId.links.addEventListener('click', function (event) {
      var el = event.target.closest('.lk[data-p]');
      if (el) openNote(el.getAttribute('data-p'));
    });
    if (oldLinks) byId.links.scrollTop = oldLinks.scrollTop;
  }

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

  byId.editor.addEventListener('input', function () {
    editSeq++;
    setDirty(true);
    scheduleSave();
    if (noteMode === 'live') scheduleLive();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && dirty) saveNow(false);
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

  /* Clicking rendered prose edits that block. Links, task checkboxes and code-copy
     buttons stay interactive and do not enter edit mode. */
  byId.preview.addEventListener('mousedown', function (event) {
    if (event.button !== 0) return;
    var target = event.target;
    if (target.closest('.live-empty')) {
      beginEmpty();
      return;
    }
    if (target.closest('a,button,input,select,textarea,label,.copycode,[data-wiki]')) return;
    var blockEl = target.closest('.md-block');
    if (!blockEl || blockEl.classList.contains('editing')) return;
    beginEdit(Number(blockEl.getAttribute('data-bi')), event);
    event.preventDefault();
  });
  byId.preview.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || event.target.closest('textarea,button,a,input')) return;
    var blockEl = event.target.closest('.md-block');
    if (!blockEl) return;
    beginEdit(Number(blockEl.getAttribute('data-bi')), null);
    event.preventDefault();
  });
  byId.preview.addEventListener('click', function (event) {
    var wiki = event.target.closest('[data-wiki]');
    if (wiki) {
      event.preventDefault();
      var target = resolveWiki(wiki.getAttribute('data-wiki'));
      if (target) openNote(target, wiki.getAttribute('data-heading') || '');
      else byId.status.textContent = '找不到文件：' + wiki.getAttribute('data-wiki');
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

  /* Save button and Ctrl+S both go through the autosave path. */
  var originalSave = byId.save.onclick;
  byId.save.onclick = function (event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    return saveNow(true);
  };
  var originalHistLoad = byId.histload.onclick;
  byId.histload.onclick = async function (event) {
    if (typeof originalHistLoad === 'function') await originalHistLoad.call(byId.histload, event);
    setDirty(true);
    renderLive();
  };
  var originalHistRestore = byId.histrestore.onclick;
  byId.histrestore.onclick = async function (event) {
    if (typeof originalHistRestore === 'function') await originalHistRestore.call(byId.histrestore, event);
    setDirty(false);
    renderLive();
  };

  window.render = renderTree;
  window.openNote = openNote;
  window.KbNoteLive = { splitBlocks: splitBlocks, render: renderLive, mode: function () { return noteMode; } };

  function restoreLastNote() {
    var last = '';
    var tries = 0;
    try { last = localStorage.getItem('kb.lastNote') || ''; } catch (err) {}
    if (last === '') return;
    (function waitForNotes() {
      if (files.length === 0 && tries++ < 40) { setTimeout(waitForNotes, 150); return; }
      if ((files.indexOf(last) >= 0 || notes.indexOf(last) >= 0) && current === '') openNote(last);
    })();
  }

  renderTree();
  applyMode(noteMode);
  renderLive();
  restoreLastNote();
})();
