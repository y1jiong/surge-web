(function() {
'use strict';

const API = '/api';
const EVENTS = '/events';
const FILES = '/file';

let downloads = {};
let sseSource = null;
let connected = false;
let sseConnecting = false;
let renderPending = false;
let lastStructKey = '';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const statusDot = $('#conn-status');
const statusText = $('#conn-text');
const addForm = $('#add-form');
const addUrl = $('#add-url');
const addFilename = $('#add-filename');
const addHeaders = $('#add-headers');
const advancedArea = $('#advanced-area');
const btnToggleAdvanced = $('#btn-toggle-advanced');
const tbody = $('#download-tbody');
const table = $('#download-table');
const empty = $('#list-empty');
const globalRateInput = $('#global-rate');

function setStatus(state, text) {
  statusDot.className = 'dot ' + state;
  statusText.textContent = text;
}

function checkStatus() {
  fetch('/api/status').then(function(r) {
    if (!r.ok) throw new Error(r.statusText);
    return r.json();
  }).then(function(data) {
    if (data.connected) {
      if (!connected) {
        connected = true;
        loadList();
        connectSSE();
      }
      setStatus('connected', 'Connected');
    } else {
      if (connected) {
        connected = false;
        if (sseSource) { sseSource.close(); sseSource = null; }
        downloads = {};
        render();
      }
      setStatus('disconnected', 'Searching for Surge...');
    }
  }).catch(function() {
    if (connected) {
      connected = false;
      if (sseSource) { sseSource.close(); sseSource = null; }
      setStatus('disconnected', 'Connection lost');
      downloads = {};
      render();
    } else {
      setStatus('disconnected', 'Searching for Surge...');
    }
  });
}

function fmtBytes(n) {
  if (n == null || n === 0) return '0 B';
  if (n < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return v.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}

function fmtSpeed(bps) {
  return fmtBytes(bps) + '/s';
}

function fmtETA(sec) {
  if (sec == null || sec < 0) return '—';
  if (sec < 60) return sec + 's';
  if (sec < 3600) return Math.floor(sec/60) + 'm ' + (sec%60) + 's';
  return Math.floor(sec/3600) + 'h ' + Math.floor((sec%3600)/60) + 'm';
}

function copyToClipboard(text, label) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() {
      toast('Copied ' + label, 'success');
    }).catch(function() {
      legacyCopy(text, label);
    });
  } else {
    legacyCopy(text, label);
  }
}

function legacyCopy(text, label) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    toast('Copied ' + label, 'success');
  } catch (_) {
    ta.select();
    toast('Copy blocked — text selected, press Ctrl+C', 'error');
  }
  document.body.removeChild(ta);
}

function toast(msg, type) {
  type = type || '';
  var timer = null;
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  document.body.appendChild(el);

  function startTimer() {
    timer = setTimeout(function() { el.remove(); }, 3000);
  }
  el.addEventListener('mouseenter', function() { clearTimeout(timer); });
  el.addEventListener('mouseleave', startTimer);
  startTimer();
}

function api(method, path, body) {
  const opts = { method: method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  return fetch(API + path, opts).then(function(r) {
    return r.text().then(function(t) {
      var data;
      try { data = JSON.parse(t); } catch (_) {}
      if (!r.ok) {
        throw new Error((data && data.message) || t || r.statusText);
      }
      if (data && data.status === 'error') {
        throw new Error(data.message || 'unknown error');
      }
      return data || {};
    });
  });
}

function loadList() {
  return api('GET', '/list').then(function(data) {
    if (Array.isArray(data)) {
      data.forEach(function(d) {
        d.progress = d.status === 'completed' ? 100 : d.progress || 0;
        d.speed = d.status === 'completed' ? 0 : d.speed || 0;
        downloads[d.id] = d;
      });
    }
    return api('GET', '/history');
  }).then(function(data) {
    if (Array.isArray(data)) {
      data.forEach(function(d) {
        if (!downloads[d.id]) {
          d.progress = d.status === 'completed' ? 100 : 0;
          d.speed = 0;
          d.eta = 0;
          d.connections = 0;
          d.error = '';
          downloads[d.id] = d;
        } else if (downloads[d.id].completed_at == null) {
          // /list uses the DownloadStatus schema, which has no completed_at;
          // backfill it from /history so completed items sort correctly.
          downloads[d.id].completed_at = d.completed_at;
        }
      });
    }
    render();
  }).catch(function() {});
}

function connectSSE() {
  if (sseConnecting) return;
  sseConnecting = true;

  function reconnect() {
    if (sseSource) { sseSource.close(); sseSource = null; }
    sseConnecting = false;
    setTimeout(connectSSE, 2000);
  }

  var src = new EventSource(EVENTS);
  sseSource = src;

  src.onopen = function() {
    sseConnecting = false;
  };

  src.addEventListener('progress', function(e) {
    try {
      var d = JSON.parse(e.data);
      if (d.download_id && downloads[d.download_id]) {
        downloads[d.download_id].downloaded = d.downloaded;
        downloads[d.download_id].total_size = d.total;
        downloads[d.download_id].speed = d.speed;
        downloads[d.download_id].eta = d.downloaded > 0 && d.speed > 0
          ? Math.round((d.total - d.downloaded) / d.speed) : 0;
        downloads[d.download_id].progress = d.total > 0
          ? (d.downloaded / d.total * 100) : 0;
        downloads[d.download_id].connections = d.connections;
        if (downloads[d.download_id].status === 'queued') {
          downloads[d.download_id].status = 'downloading';
        }
        render();
      }
    } catch(_) {}
  });

  src.addEventListener('queued', function(e) {
    try {
      var d = JSON.parse(e.data);
      downloads[d.download_id] = {
        id: d.download_id,
        url: d.url,
        filename: d.filename,
        dest_path: d.dest_path,
        total_size: 0,
        downloaded: 0,
        progress: 0,
        speed: 0,
        status: 'queued',
        eta: -1,
        connections: 0,
        error: ''
      };
      render();
    } catch(_) {}
  });

  src.addEventListener('started', function(e) {
    try {
      var d = JSON.parse(e.data);
      if (downloads[d.download_id]) {
        downloads[d.download_id].status = 'downloading';
        downloads[d.download_id].total_size = d.total;
        downloads[d.download_id].filename = d.filename || downloads[d.download_id].filename;
        render();
      }
    } catch(_) {}
  });

  src.addEventListener('complete', function(e) {
    try {
      var d = JSON.parse(e.data);
      if (downloads[d.download_id]) {
        downloads[d.download_id].status = 'completed';
        downloads[d.download_id].progress = 100;
        downloads[d.download_id].speed = 0;
        downloads[d.download_id].eta = 0;
        downloads[d.download_id].completed_at = Math.floor(Date.now() / 1000);
        render();
      }
    } catch(_) {}
  });

  src.addEventListener('error', function(e) {
    try {
      var d = JSON.parse(e.data);
      if (d.download_id && downloads[d.download_id]) {
        downloads[d.download_id].status = 'error';
        downloads[d.download_id].error = d.error || 'Unknown error';
        render();
      }
    } catch(_) {}
  });

  src.addEventListener('paused', function(e) {
    try {
      var d = JSON.parse(e.data);
      if (d.download_id && downloads[d.download_id]) {
        downloads[d.download_id].status = 'paused';
        downloads[d.download_id].speed = 0;
        downloads[d.download_id].eta = -1;
        render();
      }
    } catch(_) {}
  });

  src.addEventListener('resumed', function(e) {
    try {
      var d = JSON.parse(e.data);
      if (d.download_id && downloads[d.download_id]) {
        downloads[d.download_id].status = 'downloading';
        render();
      }
    } catch(_) {}
  });

  src.addEventListener('removed', function(e) {
    try {
      var d = JSON.parse(e.data);
      delete downloads[d.download_id];
      render();
    } catch(_) {}
  });

  src.onerror = function() {
    if (src.readyState === EventSource.CONNECTING || src.readyState === EventSource.OPEN) return;
    src.close();
    reconnect();
  };
}

function render() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(function() {
    renderPending = false;
    doRender();
  });
}

function doRender() {
  var ids = Object.keys(downloads);
  if (ids.length === 0) {
    table.style.display = 'none';
    empty.style.display = '';
    lastStructKey = '';
    return;
  }
  table.style.display = '';
  empty.style.display = 'none';

  ids.sort(function(a, b) {
    var sa = downloads[a];
    var sb = downloads[b];
    var pa = (sa.status === 'downloading' || sa.status === 'queued') ? 0 :
             (sa.status === 'paused' || sa.status === 'pausing' || sa.status === 'error') ? 1 : 2;
    var pb = (sb.status === 'downloading' || sb.status === 'queued') ? 0 :
             (sb.status === 'paused' || sb.status === 'pausing' || sb.status === 'error') ? 1 : 2;
    if (pa !== pb) return pa - pb;
    // Finished items (pa === 2) sort by completion time; active/paused items by queue time.
    var ta = pa === 2 ? (sa.completed_at || sa.added_at || 0) : (sa.added_at || 0);
    var tb = pb === 2 ? (sb.completed_at || sb.added_at || 0) : (sb.added_at || 0);
    return tb - ta;
  });

  var key = ids.map(function(id) { return id + ':' + downloads[id].status; }).join('|');
  if (key !== lastStructKey) {
    lastStructKey = key;
    tbody.innerHTML = ids.map(function(id) {
      return rowHTML(id, downloads[id]);
    }).join('');
  } else {
    ids.forEach(function(id) {
      var d = downloads[id];
      var row = document.querySelector('tr[data-id="' + CSS.escape(id) + '"]');
      if (!row) return;
      var fill = row.querySelector('.progress-fill');
      if (fill) fill.style.width = Math.min(100, d.progress || 0) + '%';
      var text = row.querySelector('.progress-text');
      if (text && d.status === 'downloading') text.textContent = (d.progress || 0).toFixed(1) + '%';
      var speed = row.querySelector('.speed');
      if (speed) speed.textContent = (d.status !== 'downloading') ? '\u2014' :
                                     d.speed > 0 ? fmtSpeed(d.speed) : '\u2014';
      var eta = row.querySelector('.eta');
      if (eta) eta.textContent = (d.status !== 'downloading') ? '\u2014' :
                                 d.eta > 0 ? fmtETA(d.eta) : '\u2014';
    });
  }
}

function actionButtonHTML(action, label, escId, cls, role) {
  return '<button type="button"' +
    (cls ? ' class="' + cls + '"' : '') +
    (role ? ' role="' + role + '"' : '') +
    ' data-action="' + action + '" data-id="' + escId + '">' + label + '</button>';
}

function closeMoreMenus() {
  $$('.more-wrap.open').forEach(function(wrap) {
    wrap.classList.remove('open');
    var btn = wrap.querySelector('.more-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  });
}

function rowHTML(id, d) {
  var progress = d.progress || 0;
  var progCls = d.status === 'completed' ? 'completed' :
                d.status === 'error' ? 'error' :
                d.status === 'paused' ? 'paused' : '';

  var statusText = d.status === 'error' ? '<span style="color:var(--red)">' + esc(d.error || 'Error') + '</span>' :
                   d.status === 'queued' ? '⏳ Queued' :
                   d.status === 'paused' ? '⏸ Paused' :
                   d.status === 'completed' ? 'Completed' :
                   d.status === 'downloading' ? progress.toFixed(1) + '%' :
                   esc(d.status);

  var speedHTML = (d.status === 'completed' || d.status === 'error' || d.status === 'queued') ? '—' :
                  d.speed > 0 ? fmtSpeed(d.speed) : '—';
  var etaHTML = (d.status === 'completed' || d.status === 'error' || d.status === 'queued') ? '—' :
                d.eta > 0 ? fmtETA(d.eta) : '—';

  var actions = '';
  var moreItems = '';
  var escId = esc(id);

  if (d.status === 'downloading') {
    actions += actionButtonHTML('pause', 'Pause', escId);
    actions += actionButtonHTML('delete', 'Cancel', escId, 'danger');
  } else if (d.status === 'paused' || d.status === 'error') {
    actions += actionButtonHTML('resume', 'Resume', escId);
    actions += actionButtonHTML('delete', 'Delete', escId, 'danger');
  } else if (d.status === 'completed') {
    // Keep the primary Download action visible; tuck secondary actions into More.
    actions += actionButtonHTML('download', 'Download', escId, 'download-btn');
    moreItems += actionButtonHTML('hash', 'Hash', escId, 'hash-btn', 'menuitem');
    moreItems += actionButtonHTML('encrypt', 'Encrypt', escId, 'encrypt-btn', 'menuitem');
    moreItems += actionButtonHTML('delete', 'Delete', escId, 'danger', 'menuitem');
  } else if (d.status === 'queued') {
    actions += actionButtonHTML('delete', 'Cancel', escId, 'danger');
  }

  if (moreItems) {
    actions += '<div class="more-wrap">' +
      '<button type="button" class="more-btn" aria-haspopup="true" aria-expanded="false">More <span class="caret">\u25be</span></button>' +
      '<div class="more-menu" role="menu">' + moreItems + '</div>' +
    '</div>';
  }

  return '<tr data-id="' + escId + '">' +
    '<td class="filename-cell" title="' + esc(d.filename || d.url || '') + '" data-filename="' + esc(d.filename || '') + '" data-url="' + esc(d.url || '') + '">' +
      '<div class="filename-wrap"><span class="file-name">' + esc(d.filename || escId) + '</span> <span class="copy-url" title="' + esc(d.url || '') + '">\u2197</span></div>' +
    '</td>' +
    '<td class="size">' + fmtBytes(d.total_size) + '</td>' +
    '<td class="progress-cell">' +
      '<div class="progress-bar"><div class="progress-fill ' + progCls + '" style="width:' + Math.min(100, progress) + '%"></div></div>' +
      '<div class="progress-text">' + statusText + '</div>' +
    '</td>' +
    '<td class="speed">' + speedHTML + '</td>' +
    '<td class="eta">' + etaHTML + '</td>' +
    '<td class="actions">' + actions + '</td>' +
    '</tr>';
}

function esc(s) {
  if (!s) return '';
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

tbody.addEventListener('click', function(e) {
  var cell = e.target.closest('.filename-cell');
  if (cell) {
    if (e.target.closest('.copy-url')) {
      var url = cell.dataset.url;
      if (url) {
        copyToClipboard(url, 'URL');
      }
    } else if (cell.dataset.filename) {
      copyToClipboard(cell.dataset.filename, 'filename');
    }
    return;
  }

  var moreBtn = e.target.closest('.more-btn');
  if (moreBtn) {
    var wrap = moreBtn.closest('.more-wrap');
    var wasOpen = wrap.classList.contains('open');
    closeMoreMenus();
    if (!wasOpen) {
      wrap.classList.add('open');
      moreBtn.setAttribute('aria-expanded', 'true');
    }
    return;
  }

  var btn = e.target.closest('button[data-action]');
  if (!btn) return;
  if (btn.closest('.more-menu')) closeMoreMenus();
  var action = btn.dataset.action;
  var id = btn.dataset.id;

  switch (action) {
    case 'pause':
      api('POST', '/pause?id=' + encodeURIComponent(id)).then(function() {
        downloads[id].status = 'paused';
        downloads[id].speed = 0;
        render();
      }).catch(function(err) { toast('Pause failed: ' + err.message, 'error'); });
      break;
    case 'resume':
      api('POST', '/resume?id=' + encodeURIComponent(id)).then(function() {
        downloads[id].status = 'downloading';
        render();
      }).catch(function(err) { toast('Resume failed: ' + err.message, 'error'); });
      break;
    case 'delete':
      if (!confirm('Remove this download?')) break;
      var purge = false;
      if (downloads[id].status === 'completed') {
        purge = confirm('Also delete downloaded file?');
      }
      api('POST', (purge ? '/purge' : '/delete') + '?id=' + encodeURIComponent(id)).then(function() {
        delete downloads[id];
        render();
      }).catch(function(err) { toast('Delete failed: ' + err.message, 'error'); });
      break;
    case 'download':
      var a = document.createElement('a');
      a.href = FILES + '/' + id;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      break;
    case 'hash':
      showHashes(id);
      break;
    case 'encrypt':
      var pw = prompt('Enter encryption password:');
      if (!pw) break;
      var encUrl = FILES + '/' + id + '/encrypt?password=' + encodeURIComponent(pw);
      var ea = document.createElement('a');
      ea.href = encUrl;
      ea.download = '';
      document.body.appendChild(ea);
      ea.click();
      document.body.removeChild(ea);
      break;
  }
});

document.addEventListener('click', function(e) {
  if (!e.target.closest('.more-wrap')) closeMoreMenus();
});

document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') closeMoreMenus();
});

function parseHeaders(text) {
  var headers = {};
  if (!text) return headers;
  text.split('\n').forEach(function(line) {
    var idx = line.indexOf(':');
    if (idx > 0) {
      var key = line.substring(0, idx).trim();
      var val = line.substring(idx + 1).trim();
      if (key && val) headers[key] = val;
    }
  });
  return headers;
}

btnToggleAdvanced.addEventListener('click', function() {
  if (advancedArea.style.display === 'none') {
    advancedArea.style.display = '';
    btnToggleAdvanced.textContent = '- Advanced';
  } else {
    advancedArea.style.display = 'none';
    addFilename.value = '';
    addHeaders.value = '';
    btnToggleAdvanced.textContent = '+ Advanced';
  }
});

addForm.addEventListener('submit', function(e) {
  e.preventDefault();
  var url = addUrl.value.trim();
  if (!url) return;

  // skip_approval mirrors the official Surge remote client: the web UI has no
  // TUI to approve prompts, so ask the daemon to enqueue directly. Without it
  // the daemon may answer 202 pending_approval (never queued) or 409 on dupes.
  var body = { url: url, skip_approval: true };
  var fn = addFilename.value.trim();
  if (fn) body.filename = fn;

  if (advancedArea.style.display !== 'none') {
    var hdrs = parseHeaders(addHeaders.value);
    if (Object.keys(hdrs).length > 0) body.headers = hdrs;
  }

  var btn = addForm.querySelector('button');
  btn.disabled = true;
  btn.textContent = 'Adding...';

  api('POST', '/download', body).then(function(resp) {
    addUrl.value = '';
    addFilename.value = '';
    if (resp && resp.status === 'pending_approval') {
      toast('Sent to Surge for approval', 'success');
    } else {
      toast('Download queued', 'success');
    }
  }).catch(function(err) {
    toast(err.message, 'error');
  }).finally(function() {
    btn.disabled = false;
    btn.textContent = 'Add';
  });
});

$('#btn-clear-completed').addEventListener('click', function() {
  var ids = Object.keys(downloads).filter(function(id) {
    return downloads[id].status === 'completed';
  });
  if (ids.length === 0) return;
  if (!confirm('Clear ' + ids.length + ' completed download' + (ids.length !== 1 ? 's' : '') + '?')) return;
  var purgeFiles = confirm('Also delete downloaded files?');
  (purgeFiles ? Promise.all(ids.map(function(id) {
    return api('POST', '/purge?id=' + encodeURIComponent(id));
  })) : api('POST', '/clear-completed')).then(function(r) {
    ids.forEach(function(id) { delete downloads[id]; });
    render();
    var deleted = purgeFiles ? ids.length : (r.deleted || 0);
    toast('Cleared ' + deleted, 'success');
  }).catch(function(err) { toast(err.message, 'error'); });
});

$('#btn-clear-failed').addEventListener('click', function() {
  var ids = Object.keys(downloads).filter(function(id) {
    return downloads[id].status === 'error';
  });
  if (ids.length === 0) return;
  if (!confirm('Clear ' + ids.length + ' failed download' + (ids.length !== 1 ? 's' : '') + '?')) return;
  var purgeFiles = confirm('Also delete downloaded files?');
  (purgeFiles ? Promise.all(ids.map(function(id) {
    return api('POST', '/purge?id=' + encodeURIComponent(id));
  })) : api('POST', '/clear-failed')).then(function(r) {
    ids.forEach(function(id) { delete downloads[id]; });
    render();
    var deleted = purgeFiles ? ids.length : (r.deleted || 0);
    toast('Cleared ' + deleted, 'success');
  }).catch(function(err) { toast(err.message, 'error'); });
});

$('#btn-set-rate').addEventListener('click', function() {
  var rate = parseInt(globalRateInput.value, 10);
  if (isNaN(rate) || rate < 0) rate = 0;
  api('POST', '/rate-limit/global?rate=' + rate).then(function() {
    toast(rate === 0 ? 'Global rate limit removed' : 'Global limit: ' + fmtSpeed(rate), 'success');
  }).catch(function(err) { toast(err.message, 'error'); });
});

checkStatus();
setInterval(checkStatus, 5000);

window.addEventListener('beforeunload', function() {
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
});

var decryptModal = $('#decrypt-modal');
var decryptClose = $('#decrypt-close');
var decryptDropzone = $('#decrypt-dropzone');
var decryptFileInput = $('#decrypt-file-input');
var decryptDropText = $('#decrypt-drop-text');
var decryptPassword = $('#decrypt-password');
var decryptBtn = $('#decrypt-btn');
var decryptError = $('#decrypt-error');
var decryptSelectedFile = null;

$('#btn-decrypt-tool').addEventListener('click', function() {
  decryptModal.style.display = '';
  decryptError.style.display = 'none';
  decryptPassword.value = '';
  decryptSelectedFile = null;
  decryptDropText.textContent = 'Click to select file or drag here';
});

decryptClose.addEventListener('click', function() {
  decryptModal.style.display = 'none';
});

decryptModal.querySelector('.modal-overlay').addEventListener('click', function() {
  decryptModal.style.display = 'none';
});

decryptDropzone.addEventListener('click', function() {
  decryptFileInput.click();
});

decryptFileInput.addEventListener('change', function() {
  if (this.files.length > 0) {
    decryptSelectedFile = this.files[0];
    decryptDropText.textContent = decryptSelectedFile.name;
    decryptError.style.display = 'none';
  }
});

decryptDropzone.addEventListener('dragover', function(e) {
  e.preventDefault();
  this.classList.add('dragover');
});

decryptDropzone.addEventListener('dragleave', function() {
  this.classList.remove('dragover');
});

decryptDropzone.addEventListener('drop', function(e) {
  e.preventDefault();
  this.classList.remove('dragover');
  if (e.dataTransfer.files.length > 0) {
    decryptSelectedFile = e.dataTransfer.files[0];
    decryptDropText.textContent = decryptSelectedFile.name;
    decryptError.style.display = 'none';
  }
});

decryptBtn.addEventListener('click', function() {
  if (!decryptSelectedFile) {
    decryptError.textContent = 'Please select a .enc file.';
    decryptError.style.display = '';
    return;
  }
  var pw = decryptPassword.value;
  if (!pw) {
    decryptError.textContent = 'Please enter the password.';
    decryptError.style.display = '';
    return;
  }

  if (!window.crypto || !crypto.subtle) {
    decryptError.textContent = 'Web Crypto API not available. Use HTTPS or open via localhost.';
    decryptError.style.display = '';
    return;
  }

  decryptBtn.disabled = true;
  decryptBtn.textContent = 'Reading header...';
  decryptError.style.display = 'none';

  var file = decryptSelectedFile;
  var headerSize = 21;

  if (file.size < headerSize) {
    decryptError.textContent = 'Invalid .enc file format.';
    decryptError.style.display = '';
    decryptBtn.disabled = false;
    decryptBtn.textContent = 'Decrypt & Download';
    return;
  }

  file.slice(0, headerSize).arrayBuffer().then(function(headerBuf) {
    var header = new Uint8Array(headerBuf);
    if (String.fromCharCode.apply(null, header.slice(0, 4)) !== 'SENC' || header[4] !== 0x02) {
      throw new Error('Invalid format');
    }
    var nonce = header.slice(5, 21);
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode('enc' + pw))
      .then(function(kh) { return crypto.subtle.importKey('raw', kh, {name: 'AES-CTR'}, false, ['decrypt']); })
      .then(function(encKey) { return {encKey: encKey, nonce: nonce}; });
  }).then(function(state) {
    var encKey = state.encKey;
    var nonce = state.nonce;
    var cipherSize = file.size - headerSize;
    var stream = file.slice(headerSize).stream();
    var reader = stream.getReader();
    var bytesRead = 0;
    var nameParsed = false;
    var filename = '';
    var writable = null;
    var blobChunks = [];

    function makeCounter(base, blockOffset) {
      var n = 0n;
      for (var i = 0; i < base.length; i++) n = (n << 8n) | BigInt(base[i]);
      n += BigInt(blockOffset);
      var r = new Uint8Array(16);
      for (var i = 15; i >= 0; i--) { r[i] = Number(n & 0xFFn); n >>= 8n; }
      return r;
    }

    function process() {
      return reader.read().then(function(result) {
        if (result.done) return null;
        var chunk = new Uint8Array(result.value);
        var blockOffset = bytesRead / 16;
        bytesRead += chunk.length;
        return crypto.subtle.decrypt(
          {name: 'AES-CTR', counter: makeCounter(nonce, blockOffset), length: 128},
          encKey, chunk
        ).then(function(decrypted) {
          var plain = new Uint8Array(decrypted);
          var pct = Math.round(bytesRead / cipherSize * 100);

          if (!nameParsed) {
            var nameLen = new DataView(plain.buffer, plain.byteOffset, 4).getUint32(0, true);
            if (nameLen > 255) throw new Error('Wrong password or corrupted file');
            filename = new TextDecoder().decode(plain.slice(4, 4 + nameLen));
            nameParsed = true;
            var contentStart = 4 + nameLen;
            if (window.showSaveFilePicker) {
              decryptBtn.textContent = 'Saving...';
              return window.showSaveFilePicker({suggestedName: filename}).then(function(handle) {
                return handle.createWritable().then(function(w) {
                  writable = w;
                  if (contentStart < plain.length) {
                    decryptBtn.textContent = 'Saving... ' + pct + '%';
                    return writable.write(plain.slice(contentStart)).then(function() { return process(); });
                  }
                  return process();
                });
              });
            }
            if (contentStart < plain.length) blobChunks.push(plain.slice(contentStart));
            decryptBtn.textContent = 'Decrypting... ' + pct + '%';
            return process();
          }

          if (writable) {
            decryptBtn.textContent = 'Saving... ' + pct + '%';
            return writable.write(plain).then(function() { return process(); });
          }
          blobChunks.push(plain);
          decryptBtn.textContent = 'Decrypting... ' + pct + '%';
          return process();
        });
      });
    }

    decryptBtn.textContent = 'Decrypting...';
    return process().then(function() {
      if (writable) return writable.close();
      var blob = new Blob(blobChunks);
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      URL.revokeObjectURL(url);
    });
  }).then(function() {
    decryptModal.style.display = 'none';
  }).catch(function(e) {
    if (e.name === 'AbortError') return;
    decryptError.textContent = 'Decryption failed. Wrong password or corrupted file.';
    decryptError.style.display = '';
  }).finally(function() {
    decryptBtn.disabled = false;
    decryptBtn.textContent = 'Decrypt & Download';
  });
});

var hashModal = $('#hash-modal');
var hashClose = $('#hash-close');
var hashHint = $('#hash-hint');
var hashRows = $('#hash-rows');
var hashAbort = null;

function closeHashModal() {
  hashModal.style.display = 'none';
  // Cancel the in-flight request so the backend stops reading the file.
  if (hashAbort) { hashAbort.abort(); hashAbort = null; }
}

function showHashes(id) {
  closeHashModal();
  hashModal.style.display = '';
  hashRows.innerHTML = '';
  hashHint.style.display = '';
  hashHint.textContent = 'Computing MD5 and SHA-256\u2026';

  var controller = new AbortController();
  hashAbort = controller;

  fetch(FILES + '/' + encodeURIComponent(id) + '/hash', {signal: controller.signal})
    .then(function(r) {
      return r.text().then(function(t) {
        var data;
        try { data = JSON.parse(t); } catch (_) {}
        if (!r.ok) throw new Error((data && data.message) || t || r.statusText);
        return data || {};
      });
    })
    .then(function(data) {
      if (hashAbort !== controller) return;
      hashHint.textContent = (data.filename || id) + ' \u00b7 ' + fmtBytes(data.size);
      hashRows.innerHTML = ['md5', 'sha256'].filter(function(algo) {
        return data[algo];
      }).map(function(algo) {
        return '<div class="hash-row">' +
          '<div class="hash-label">' + algo.toUpperCase() + '</div>' +
          '<div class="hash-value">' + esc(data[algo]) + '</div>' +
          '<button class="hash-copy" data-hash="' + esc(data[algo]) + '" data-algo="' + algo + '">Copy</button>' +
        '</div>';
      }).join('');
    })
    .catch(function(err) {
      if (err.name === 'AbortError') return;
      hashHint.textContent = 'Failed: ' + err.message;
    });
}

hashClose.addEventListener('click', closeHashModal);

hashModal.querySelector('.modal-overlay').addEventListener('click', closeHashModal);

hashRows.addEventListener('click', function(e) {
  var btn = e.target.closest('.hash-copy');
  if (!btn) return;
  copyToClipboard(btn.dataset.hash, btn.dataset.algo.toUpperCase());
});

})();

// Persist an explicit theme choice while keeping the OS preference as the default.
(function initThemeToggle() {
  var toggle = document.querySelector('#theme-toggle');
  if (!toggle) return;
  var icon = toggle.querySelector('.theme-icon');
  var label = toggle.querySelector('.theme-label');
  var stored = localStorage.getItem('surge-theme');
  var prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
  var theme = stored || (prefersLight ? 'light' : 'dark');
  function apply(next) {
    document.documentElement.setAttribute('data-theme', next);
    icon.textContent = next === 'dark' ? '☾' : '☀';
    label.textContent = next === 'dark' ? 'Dark' : 'Light';
    toggle.setAttribute('aria-label', 'Switch to ' + (next === 'dark' ? 'light' : 'dark') + ' theme');
  }
  apply(theme);
  toggle.addEventListener('click', function() {
    theme = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('surge-theme', theme);
    apply(theme);
  });
})();
