/* dsh-AIkb note renderer: Markdown + Obsidian syntax -> safe HTML.
   No DOM access here, so the same file can be unit-tested under Node. */
(function (root) {
  'use strict';

  var NL = String.fromCharCode(10);
  var TOKEN_OPEN = '\u0001';
  var TOKEN_CLOSE = '\u0001';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function attr(value) {
    return esc(value).replace(/'/g, '&#39;');
  }

  // Inline markup is parsed after the whole line was escaped; captured labels and
  // URLs must be decoded once before they are inserted and escaped again.
  function unesc(value) {
    return String(value == null ? '' : value)
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  }

  function isBlank(line) {
    return /^\s*$/.test(line);
  }

  function leading(line) {
    var m = /^\s*/.exec(line);
    return m ? m[0].replace(/\t/g, '  ').length : 0;
  }

  function splitFrontmatter(text) {
    var src = String(text == null ? '' : text).replace(/\r\n?/g, NL);
    var lines = src.split(NL);
    if (lines.length < 2 || lines[0].trim() !== '---') return { data: [], body: src };
    var end = -1;
    for (var i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---' || lines[i].trim() === '...') { end = i; break; }
    }
    if (end < 0) return { data: [], body: src };
    return { data: parseYaml(lines.slice(1, end)), body: lines.slice(end + 1).join(NL) };
  }

  function unquote(value) {
    var v = String(value == null ? '' : value).trim();
    if (v.length >= 2 && ((v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') || (v.charAt(0) === "'" && v.charAt(v.length - 1) === "'"))) {
      v = v.slice(1, -1);
      if (v.indexOf('\\') >= 0) v = v.replace(/\\(["'\\])/g, '$1');
    }
    return v;
  }

  function inlineList(value) {
    var v = String(value == null ? '' : value).trim();
    if (v.charAt(0) !== '[' || v.charAt(v.length - 1) !== ']') return null;
    var inner = v.slice(1, -1).trim();
    if (inner === '') return [];
    return inner.split(',').map(function (part) { return unquote(part); });
  }

  function parseYaml(lines) {
    var data = [];
    var byKey = {};
    var last = null;
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      if (isBlank(raw) || /^\s*#/.test(raw)) continue;
      var item = /^\s*-\s+(.*)$/.exec(raw);
      if (item && last !== null) {
        if (!Array.isArray(last.value)) last.value = [];
        last.value.push(unquote(item[1]));
        continue;
      }
      var pair = /^([^:#][^:]*):\s*(.*)$/.exec(raw);
      if (!pair) continue;
      var key = pair[1].trim();
      var value = pair[2].trim();
      var parsed = inlineList(value);
      if (parsed !== null) value = parsed;
      else value = unquote(value);
      if (byKey[key] !== undefined) {
        byKey[key].value = value;
        last = byKey[key];
      } else {
        last = { key: key, value: value };
        byKey[key] = last;
        data.push(last);
      }
    }
    return data;
  }

  function propValue(value) {
    if (Array.isArray(value)) {
      if (value.length === 0) return '<span class="prop-empty">—</span>';
      return value.map(function (v) { return '<span class="prop-chip">' + esc(v) + '</span>'; }).join('');
    }
    if (value === '') return '<span class="prop-empty">—</span>';
    return esc(value);
  }

  function renderProps(data) {
    if (!data || data.length === 0) return '';
    var rows = data.map(function (p) {
      return '<div class="prop-row"><span class="prop-key">' + esc(p.key) + '</span><span class="prop-val">' + propValue(p.value) + '</span></div>';
    }).join('');
    return '<div class="props" aria-label="笔记属性"><div class="props-head">属性</div>' + rows + '</div>';
  }

  function renderMath(tex, display, opts) {
    var source = String(tex == null ? '' : tex).trim();
    if (opts && typeof opts.math === 'function') {
      try {
        var html = opts.math(source, display === true);
        if (html) return '<span class="math' + (display ? ' math-display' : '') + '">' + html + '</span>';
      } catch (err) { /* fall through to the source */ }
    }
    return '<code class="math-src' + (display ? ' math-src-display' : '') + '" title="公式渲染库尚未加载，先显示 TeX 源码">' + esc(display ? '$$' + source + '$$' : '$' + source + '$') + '</code>';
  }

  function safeHref(href) {
    var value = String(href == null ? '' : href).trim();
    if (/^\s*javascript:/i.test(value)) return '#';
    return value;
  }

  function resolveAsset(target, opts) {
    if (opts && typeof opts.assetUrl === 'function') {
      try { return opts.assetUrl(target); } catch (err) { return ''; }
    }
    return '';
  }

  function isImageName(name) {
    return /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)(?:$|[?#])/i.test(String(name || ''));
  }

  function wikiParts(raw) {
    var pipe = raw.indexOf('|');
    var target = (pipe >= 0 ? raw.slice(0, pipe) : raw).trim();
    var label = (pipe >= 0 ? raw.slice(pipe + 1) : raw).trim();
    return { target: target.split('#')[0].trim(), heading: target.indexOf('#') >= 0 ? target.slice(target.indexOf('#') + 1).trim() : '', label: label || target };
  }

  function wikiLink(raw, opts) {
    var p = wikiParts(raw);
    var target = unesc(p.target);
    var label = unesc(p.label);
    var heading = unesc(p.heading);
    if (target === '') return esc(label);
    return '<a class="wikilink" data-wiki="' + attr(target) + '"' + (heading ? ' data-heading="' + attr(heading) + '"' : '') + ' title="' + attr(label) + '">' + esc(label) + '</a>';
  }

  function embed(raw, opts) {
    var p = wikiParts(raw);
    var target = unesc(p.target);
    if (!isImageName(target)) return wikiLink(raw, opts);
    var url = resolveAsset(target, opts);
    var label = unesc(p.label || p.target);
    // Obsidian writes a bare number (or WxH) in the label slot to size an embed.
    var size = /^(\d+)(?:x(\d+))?$/i.exec(label);
    var style = size ? ' style="width:' + Number(size[1]) + 'px' + (size[2] ? ';height:' + Number(size[2]) + 'px' : '') + '"' : '';
    var alt = size ? target : label;
    if (!url) return '<a class="wikilink embed-missing" data-wiki="' + attr(target) + '">' + esc(alt) + '</a>';
    return '<span class="embed"><img loading="lazy" src="' + attr(url) + '" alt="' + attr(alt) + '"' + style + '>' + (size ? '' : '<span class="embed-cap">' + esc(label) + '</span>') + '</span>';
  }

  function renderInline(text, opts) {
    var tokens = [];
    var value = String(text == null ? '' : text);
    value = esc(value);

    function stash(html) {
      var id = tokens.length;
      tokens.push(html);
      return TOKEN_OPEN + id + TOKEN_CLOSE;
    }

    // Code spans first: their contents must never be parsed as Markdown.
    value = value.replace(/\x60([^\x60\n]+)\x60/g, function (m, code) {
      return stash('<code>' + code + '</code>');
    });
    // Display math may share a line with text (Obsidian allows `则$$...$$其中`).
    value = value.replace(/\$\$([\s\S]+?)\$\$/g, function (m, tex) {
      return stash(renderMath(unesc(tex), true, opts));
    });
    // Inline math.
    value = value.replace(/\$([^$\n]+)\$/g, function (m, tex) {
      return stash(renderMath(unesc(tex), false, opts));
    });
    // Obsidian embeds and wikilinks.
    value = value.replace(/!\[\[([^\]\n]+)\]\]/g, function (m, raw) {
      return stash(embed(raw, opts));
    });
    value = value.replace(/\[\[([^\]\n]+)\]\]/g, function (m, raw) {
      return stash(wikiLink(raw, opts));
    });
    // Markdown images and links.
    value = value.replace(/!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, function (m, alt, src) {
      var href = safeHref(unesc(src));
      if (opts && typeof opts.assetUrl === 'function' && href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && href.charAt(0) !== '#' && href.slice(0, 2) !== '//') {
        try { href = opts.assetUrl(href); } catch (err) { /* keep the raw path */ }
      }
      return stash('<img class="md-image" loading="lazy" src="' + attr(href) + '" alt="' + attr(unesc(alt)) + '">');
    });
    value = value.replace(/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, function (m, label, href) {
      var shown = unesc(label);
      var raw = safeHref(unesc(href));
      if (/\.md(?:#.*)?$/i.test(raw) && !/^[a-z]+:/i.test(raw)) {
        return stash('<a class="wikilink" data-wiki="' + attr(raw.replace(/\.md(?:#.*)?$/i, '')) + '">' + esc(shown) + '</a>');
      }
      var external = /^https?:\/\//i.test(raw);
      return stash('<a class="md-link' + (external ? ' external' : '') + '" href="' + attr(raw) + '"' + (external ? ' target="_blank" rel="noreferrer"' : '') + '>' + esc(shown) + '</a>');
    });

    value = value.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    value = value.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    value = value.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    value = value.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    value = value.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');

    // #tag: not inside a word, and not a Markdown link target.
    value = value.replace(/(^|[\s(\[，。；：、])#([\w\u4e00-\u9fa5][\w\u4e00-\u9fa5\/-]{0,40})/g, function (m, before, tag) {
      return before + '<span class="tag">#' + tag + '</span>';
    });

    // Bare URLs.
    value = value.replace(/(^|[\s])(https?:\/\/[^\s<]+)/g, function (m, before, url) {
      var link = unesc(url);
      return before + '<a class="md-link external" href="' + attr(link) + '" target="_blank" rel="noreferrer">' + esc(link) + '</a>';
    });

    value = value.replace(/\n/g, '<br>');

    return value.replace(new RegExp(TOKEN_OPEN + '(\\d+)' + TOKEN_CLOSE, 'g'), function (m, id) {
      return tokens[Number(id)] || '';
    });
  }

  function codeBlock(code, lang) {
    var language = String(lang || 'text').trim().toLowerCase();
    return '<div class="codeblock"><div class="codebar"><span class="codelang">' + esc(language) + '</span><button class="copycode" type="button">复制</button></div><pre><code class="language-' + attr(language) + '">' + esc(code) + '</code></pre></div>';
  }

  function splitRow(line) {
    var raw = String(line).trim();
    var cells = [];
    var cell = '';
    var inCode = false;
    var codeTicks = 0;
    var BS = String.fromCharCode(92);
    var TICK = String.fromCharCode(96);
    for (var i = 0; i < raw.length; i++) {
      var ch = raw.charAt(i);
      if (ch === BS && !inCode) {
        var next = raw.charAt(i + 1);
        if (next === '|') { cell += '|'; i++; continue; }
        if (next === BS) { cell += BS; i++; continue; }
        if (next === TICK) { cell += BS + TICK; i++; continue; }
        cell += ch;
        continue;
      }
      if (ch === TICK) {
        var run = 1;
        while (raw.charAt(i + run) === TICK) run++;
        cell += raw.substr(i, run);
        if (inCode) {
          if (run === codeTicks) { inCode = false; codeTicks = 0; }
        } else {
          inCode = true;
          codeTicks = run;
        }
        i += run - 1;
        continue;
      }
      if (ch === '|' && !inCode) {
        cells.push(cell.trim());
        cell = '';
        continue;
      }
      cell += ch;
    }
    cells.push(cell.trim());
    if (cells.length && cells[0] === '') cells.shift();
    if (cells.length && cells[cells.length - 1] === '') cells.pop();
    return cells;
  }

  function renderTable(lines, start, opts) {
    var header = splitRow(lines[start]);
    var sep = splitRow(lines[start + 1]);
    var align = sep.map(function (cell) {
      var c = cell.trim();
      if (/^:-+:$/.test(c)) return 'center';
      if (/^:-+$/.test(c)) return 'left';
      if (/^-+:$/.test(c)) return 'right';
      return '';
    });
    var rows = [];
    var i = start + 2;
    while (i < lines.length && !isBlank(lines[i]) && lines[i].indexOf('|') >= 0) {
      rows.push(splitRow(lines[i]));
      i++;
    }
    function cell(tag, value, index) {
      var a = align[index] ? ' style="text-align:' + align[index] + '"' : '';
      return '<' + tag + a + '>' + renderInline(value, opts) + '</' + tag + '>';
    }
    var html = '<div class="table-wrap"><table><thead><tr>' + header.map(function (c, idx) { return cell('th', c, idx); }).join('') + '</tr></thead><tbody>';
    html += rows.map(function (row) {
      return '<tr>' + header.map(function (_, idx) { return cell('td', row[idx] == null ? '' : row[idx], idx); }).join('') + '</tr>';
    }).join('');
    return { html: html + '</tbody></table></div>', next: i };
  }

  function isTableStart(lines, i) {
    if (i + 1 >= lines.length || lines[i].indexOf('|') < 0) return false;
    var sep = lines[i + 1].trim();
    if (!/^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?$/.test(sep)) return false;
    return splitRow(lines[i]).length === splitRow(sep).length;
  }

  function listMatch(line) {
    return /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
  }

  function parseList(lines, start, baseIndent, opts) {
    var first = listMatch(lines[start]);
    var ordered = /^\d+\.$/.test(first[2]);
    var html = ordered ? '<ol>' : '<ul>';
    var i = start;
    while (i < lines.length) {
      var m = listMatch(lines[i]);
      if (!m) break;
      var indent = leading(m[1]);
      if (indent !== baseIndent) break;
      var content = m[3];
      i++;
      // Wrapped continuation lines belong to the item.
      while (i < lines.length && !isBlank(lines[i]) && !listMatch(lines[i]) && leading(lines[i]) > baseIndent) {
        content += NL + lines[i].trim();
        i++;
      }
      var child = '';
      if (i < lines.length) {
        var nested = listMatch(lines[i]);
        if (nested && leading(nested[1]) > baseIndent) {
          var parsed = parseList(lines, i, leading(nested[1]), opts);
          child = parsed.html;
          i = parsed.next;
        }
      }
      var task = /^\[([ xX])\]\s*([\s\S]*)$/.exec(content);
      if (task) {
        html += '<li class="task"><label><input type="checkbox" disabled' + (task[1].toLowerCase() === 'x' ? ' checked' : '') + '><span>' + renderInline(task[2], opts) + '</span></label>' + child + '</li>';
      } else {
        html += '<li>' + renderInline(content, opts) + child + '</li>';
      }
    }
    return { html: html + (ordered ? '</ol>' : '</ul>'), next: i };
  }

  function startsBlock(line) {
    return /^\s*(\x60{3,}|~~~+|\$\$|#{1,6}\s|>|([-*+]|\d+\.)\s+|([-*_])(\s*\3){2,}\s*$)/.test(line);
  }

  function calloutIcon(kind) {
    if (kind === 'warning' || kind === 'danger') return '⚠';
    if (kind === 'tip' || kind === 'success') return '✓';
    if (kind === 'question') return '?';
    if (kind === 'quote') return '“';
    return 'i';
  }

  function renderBlocks(lines, opts, depth) {
    var out = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (isBlank(line)) { i++; continue; }

      var fence = /^\s*(\x60{3,}|~~~+)\s*([^\s\x60]*)/.exec(line);
      if (fence) {
        var marker = fence[1].charAt(0);
        var lang = fence[2] || '';
        var code = [];
        i++;
        while (i < lines.length && !new RegExp('^\\s*' + marker + '{3,}\\s*$').test(lines[i])) {
          code.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        out.push(codeBlock(code.join(NL), lang));
        continue;
      }

      var displayMath = /^\s*(\$\$|\\\[)/.exec(line);
      if (displayMath) {
        // `$$...$$` may close on the same line and be followed by text and
        // another formula; only the first pair is a block, the rest stays inline.
        var inlineClose = /^\s*\$\$([\s\S]+?)\$\$/.exec(line);
        if (inlineClose && inlineClose[0].length < line.length) {
          out.push('<div class="mathblock">' + renderMath(inlineClose[1], true, opts) + '</div>');
          var rest = line.slice(inlineClose[0].length);
          if (rest.trim() !== '') out.push('<p>' + renderInline(rest, opts) + '</p>');
          i++;
          continue;
        }
        var close = displayMath[1] === '$$' ? /\$\$\s*$/ : /\\\]\s*$/;
        var tex = line.replace(/^\s*(\$\$|\\\[)/, '');
        var buf = [];
        if (close.test(tex)) {
          buf.push(tex.replace(close, ''));
          i++;
        } else {
          if (tex.trim() !== '') buf.push(tex);
          i++;
          while (i < lines.length && !close.test(lines[i])) { buf.push(lines[i]); i++; }
          if (i < lines.length) { buf.push(lines[i].replace(close, '')); i++; }
        }
        out.push('<div class="mathblock">' + renderMath(buf.join(NL), true, opts) + '</div>');
        continue;
      }

      var heading = /^(#{1,6})\s+(.*?)\s*$/.exec(line);
      if (heading) {
        var level = heading[1].length;
        var title = heading[2].replace(/\s+#+\s*$/, '');
        out.push('<h' + level + '>' + renderInline(title, opts) + '</h' + level + '>');
        i++;
        continue;
      }

      if (/^\s*>/.test(line)) {
        var quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          quote.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        var call = /^\[!([A-Za-z]+)\]([+-]?)\s*(.*)$/.exec(quote[0] || '');
        if (call) {
          var kind = call[1].toLowerCase();
          var known = /^(note|tip|warning|danger|info|important|quote|success|question|example|abstract|todo)$/.test(kind) ? kind : 'note';
          var callTitle = call[3] || kind.charAt(0).toUpperCase() + kind.slice(1);
          out.push('<div class="callout ' + known + '"><div class="callout-head"><span class="callout-icon">' + calloutIcon(known) + '</span><span>' + esc(callTitle) + '</span></div><div class="callout-body">' + renderBlocks(quote.slice(1), opts, depth + 1) + '</div></div>');
        } else {
          out.push('<blockquote>' + renderBlocks(quote, opts, depth + 1) + '</blockquote>');
        }
        continue;
      }

      if (listMatch(line)) {
        var list = parseList(lines, i, leading(line), opts);
        out.push(list.html);
        i = list.next;
        continue;
      }

      if (isTableStart(lines, i)) {
        var table = renderTable(lines, i, opts);
        out.push(table.html);
        i = table.next;
        continue;
      }

      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      // Paragraph: consume until a blank line or the start of another block.
      var para = [line];
      i++;
      while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i]) && !isTableStart(lines, i)) {
        para.push(lines[i]);
        i++;
      }
      out.push('<p>' + renderInline(para.join(NL), opts) + '</p>');
    }
    return out.join('');
  }

  function renderMarkdown(source, options) {
    var opts = options || {};
    var split = splitFrontmatter(source);
    var body = split.body.replace(/%%[\s\S]*?%%/g, '');
    var lines = body.split(NL);
    var html = renderBlocks(lines, opts, 0);
    if (html.trim() === '' && opts.emptyNote !== false) html = '<p class="empty-note">这篇笔记还没有内容。从左侧选择另一篇，或直接开始写。</p>';
    return renderProps(split.data) + html;
  }

  var api = {
    render: renderMarkdown,
    renderInline: renderInline,
    splitFrontmatter: splitFrontmatter,
    parseYaml: parseYaml,
    esc: esc,
    attr: attr
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KbNoteRender = api;
})(typeof window !== 'undefined' ? window : globalThis);
