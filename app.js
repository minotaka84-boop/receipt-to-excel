/* app.js — 画面制御とOCRの実行 */
(function () {
  'use strict';

  const STORAGE_KEY = 'receipt-rows-v1';
  let rows = loadRows();          // 画面に表示するレコード配列
  let ocrWorker = null;           // Tesseractワーカー(使い回す)

  /* ---------- DOM ---------- */
  const $ = sel => document.querySelector(sel);
  const imageInput = $('#image-input');
  const videoInput = $('#video-input');
  const videoArea = $('#video-area');
  const videoPlayer = $('#video-player');
  const captureFrameBtn = $('#capture-frame-btn');
  const closeVideoBtn = $('#close-video-btn');
  const progressCard = $('#progress-card');
  const progressList = $('#progress-list');
  const resultCard = $('#result-card');
  const resultBody = $('#result-body');

  /* ---------- 取り込み: 画像 ---------- */
  imageInput.addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    imageInput.value = '';
    if (files.length) await processImages(files);
  });

  /* ---------- 取り込み: 動画 ---------- */
  let videoUrl = null; // 解放のため現在のobject URLを保持
  videoInput.addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    videoInput.value = '';
    if (!file) return;
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    videoUrl = URL.createObjectURL(file);
    videoPlayer.src = videoUrl;
    videoArea.hidden = false;
    videoArea.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });

  captureFrameBtn.addEventListener('click', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = videoPlayer.videoWidth;
    canvas.height = videoPlayer.videoHeight;
    if (!canvas.width) { alert('動画がまだ読み込まれていません。'); return; }
    canvas.getContext('2d').drawImage(videoPlayer, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.92));
    const file = new File([blob], `frame_${Date.now()}.jpg`, { type: 'image/jpeg' });
    await processImages([file]);
  });

  closeVideoBtn.addEventListener('click', () => {
    videoPlayer.pause();
    videoPlayer.removeAttribute('src');
    videoPlayer.load();
    if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; }
    videoArea.hidden = true;
  });

  /* ---------- OCR処理 ---------- */
  async function processImages(files) {
    progressCard.hidden = false;
    progressList.innerHTML = '';
    progressCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    const items = files.map(f => createProgressItem(f.name));
    items.forEach(ui => ui.setStatus('OCRエンジン準備中…(初回のみ時間がかかります)'));

    let worker;
    try {
      worker = await getWorker();
    } catch (err) {
      console.error(err);
      items.forEach(ui => ui.setStatus('エンジン読込失敗'));
      showToast('OCRエンジンを起動できませんでした。通信環境を確認し、ブラウザを最新版に更新してお試しください。', true);
      return;
    }

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const ui = items[i];
      try {
        const dataUrl = await fileToDataUrl(file);
        const prepped = await preprocess(dataUrl);     // 前処理で精度UP
        ui.setStatus('読み取り中…');
        const { data } = await worker.recognize(prepped.canvas, {}, {
          // 進捗はworker全体のloggerで拾うため個別指定は不要
        });
        ui.setPct(100);
        ui.setStatus('完了');
        const rec = ReceiptParser.parseReceipt(data.text);
        rec.id = uid();
        rec.thumb = prepped.thumb;
        rows.push(rec);
      } catch (err) {
        console.error(err);
        ui.setStatus('失敗', err && err.message);
      }
    }

    saveRows();
    render();
    progressCard.hidden = true;
    resultCard.hidden = false;
    resultCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function getWorker() {
    if (ocrWorker) return ocrWorker;
    // すべて同梱ファイルから読み込む（外部CDNへ接続しない）。
    // ワーカー内では相対パスが誤解決されるため、絶対URLに変換して渡す
    // （document.baseURI 起点なのでサブパス配置でも正しく解決される）。
    const abs = p => new URL(p, document.baseURI).href;
    ocrWorker = await Tesseract.createWorker('jpn', 1, {
      workerPath: abs('vendor/worker.min.js'),
      corePath: abs('vendor/tesseract-core'),
      langPath: abs('vendor/lang'),
      workerBlobURL: false,
      logger: m => {
        if (m.status === 'recognizing text') updateActivePct(Math.round(m.progress * 100));
      },
    });
    return ocrWorker;
  }

  // 画像前処理: グレースケール + 拡大 + コントラスト強調（OCR精度向上）
  function preprocess(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      // 読み込み失敗（HEIC等の非対応形式・破損）でハングしないよう必ず終了させる
      img.onerror = () => reject(new Error('画像を読み込めませんでした（HEIC等の非対応形式の可能性があります）'));
      img.onload = () => {
        const maxW = 1600;
        const scale = img.width > maxW ? maxW / img.width : Math.min(2, 1600 / img.width);
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        const contrast = 1.25, intercept = 128 * (1 - contrast);
        for (let i = 0; i < d.length; i += 4) {
          let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          g = g * contrast + intercept;
          g = g < 0 ? 0 : g > 255 ? 255 : g;
          d[i] = d[i + 1] = d[i + 2] = g;
        }
        ctx.putImageData(imgData, 0, 0);

        // サムネイル(表示用・軽量)
        const tc = document.createElement('canvas');
        const ts = 120 / Math.max(img.width, img.height);
        tc.width = Math.round(img.width * ts); tc.height = Math.round(img.height * ts);
        tc.getContext('2d').drawImage(img, 0, 0, tc.width, tc.height);
        resolve({ canvas, thumb: tc.toDataURL('image/jpeg', 0.6) });
      };
      img.src = dataUrl;
    });
  }

  /* ---------- 進捗UI ---------- */
  let activeItem = null;
  function createProgressItem(name) {
    const el = document.createElement('div');
    el.className = 'progress-item';
    el.innerHTML = `<span class="name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
      <div class="bar"><span></span></div><span class="pct">0%</span><span class="status muted">待機中</span>`;
    progressList.appendChild(el);
    const bar = el.querySelector('.bar > span');
    const pct = el.querySelector('.pct');
    const status = el.querySelector('.status');
    const api = {
      setPct(p) { bar.style.width = p + '%'; pct.textContent = p + '%'; },
      setStatus(s, title) { status.textContent = s; if (title) status.title = title; activeItem = api; },
    };
    activeItem = api;
    return api;
  }
  function updateActivePct(p) { if (activeItem) activeItem.setPct(p); }

  /* ---------- テーブル描画 ---------- */
  function render() {
    resultCard.hidden = rows.length === 0;
    resultBody.innerHTML = '';
    rows.forEach(rec => resultBody.appendChild(renderRow(rec)));
    updateTotals();
    $('#row-count').textContent = `${rows.length} 件`;
  }

  function renderRow(rec) {
    const tr = document.createElement('tr');
    tr.dataset.id = rec.id;

    // サムネイル
    const tdThumb = document.createElement('td');
    if (rec.thumb) {
      const img = document.createElement('img');
      img.src = rec.thumb; img.className = 'thumb'; img.alt = '領収書';
      img.addEventListener('click', () => openLightbox(rec.thumb));
      tdThumb.appendChild(img);
    }
    tr.appendChild(tdThumb);

    tr.appendChild(editableCell(rec, 'date', rec.dateConf));
    tr.appendChild(editableCell(rec, 'vendor', rec.vendorConf));
    tr.appendChild(categoryCell(rec));
    tr.appendChild(editableCell(rec, 'amount', rec.amountConf, true));
    tr.appendChild(editableCell(rec, 'tax', rec.taxConf, true));
    tr.appendChild(rateCell(rec));
    tr.appendChild(editableCell(rec, 'note', null)); // 摘要は信頼度の色付けなし

    // 削除
    const tdDel = document.createElement('td');
    const btn = document.createElement('button');
    btn.className = 'del-row'; btn.textContent = '✕'; btn.title = 'この行を削除';
    btn.addEventListener('click', () => { rows = rows.filter(r => r.id !== rec.id); saveRows(); render(); });
    tdDel.appendChild(btn);
    tr.appendChild(tdDel);
    return tr;
  }

  function editableCell(rec, field, conf, isNum) {
    const td = document.createElement('td');
    td.contentEditable = 'true';
    td.textContent = formatVal(rec[field], isNum);
    if (isNum) td.classList.add('num');
    applyConf(td, conf);
    td.addEventListener('focus', () => { td.textContent = rec[field] === '' || rec[field] == null ? '' : rec[field]; });
    td.addEventListener('blur', () => {
      let v = td.textContent.trim();
      if (isNum) v = v === '' ? '' : (parseInt(v.replace(/[^\d]/g, ''), 10) || 0);
      rec[field] = v;
      td.classList.remove('cell-low', 'cell-ok'); // 編集済みは色を外す
      td.textContent = formatVal(v, isNum);
      saveRows(); updateTotals();
    });
    return td;
  }

  function categoryCell(rec) {
    const td = document.createElement('td');
    const sel = document.createElement('select');
    sel.className = 'cat-select';
    ReceiptParser.CATEGORIES.forEach(c => {
      const o = document.createElement('option');
      o.value = c; o.textContent = c;
      if (c === rec.category) o.selected = true;
      sel.appendChild(o);
    });
    if (!ReceiptParser.CATEGORIES.includes(rec.category)) {
      const o = document.createElement('option'); o.value = rec.category; o.textContent = rec.category; o.selected = true;
      sel.insertBefore(o, sel.firstChild);
    }
    applyConf(td, rec.categoryConf);
    sel.addEventListener('change', () => { rec.category = sel.value; td.classList.remove('cell-low', 'cell-ok'); saveRows(); });
    td.appendChild(sel);
    return td;
  }

  function rateCell(rec) {
    const td = document.createElement('td');
    const sel = document.createElement('select');
    sel.className = 'rate-select';
    ['10%', '8%(軽減)', '10%・8%混在', '非課税', ''].forEach(c => {
      const o = document.createElement('option'); o.value = c; o.textContent = c || '(なし)';
      if (c === rec.rate) o.selected = true;
      sel.appendChild(o);
    });
    sel.addEventListener('change', () => { rec.rate = sel.value; saveRows(); });
    td.appendChild(sel);
    return td;
  }

  function applyConf(td, conf) {
    if (conf === 'low') td.classList.add('cell-low');
    else if (conf === 'ok') td.classList.add('cell-ok');
  }

  function updateTotals() {
    const toNum = v => { const n = Number(String(v).replace(/[^\d.-]/g, '')); return isNaN(n) ? 0 : n; };
    const a = rows.reduce((s, r) => s + toNum(r.amount), 0);
    const t = rows.reduce((s, r) => s + toNum(r.tax), 0);
    $('#sum-amount').textContent = '¥' + a.toLocaleString();
    $('#sum-tax').textContent = '¥' + t.toLocaleString();
  }

  function formatVal(v, isNum) {
    if (v === '' || v == null) return '';
    if (isNum) return '¥' + Number(v).toLocaleString();
    return String(v);
  }

  /* ---------- ツールバー操作 ---------- */
  $('#add-row-btn').addEventListener('click', () => {
    rows.push({ id: uid(), date: '', vendor: '', category: '未分類(要確認)', amount: '', tax: '', rate: '10%', note: '', thumb: '' });
    saveRows(); render();
  });
  $('#clear-btn').addEventListener('click', () => {
    if (confirm('すべての行を削除します。よろしいですか？')) { rows = []; saveRows(); render(); }
  });
  $('#export-btn').addEventListener('click', () => ReceiptExport.exportToExcel(rows));
  $('#reset-link').addEventListener('click', e => {
    e.preventDefault();
    if (confirm('保存データをすべて初期化します。よろしいですか？')) { rows = []; saveRows(); render(); }
  });

  /* ---------- ライトボックス ---------- */
  function openLightbox(src) {
    const box = document.createElement('div');
    box.className = 'lightbox';
    const img = document.createElement('img'); img.src = src;
    box.appendChild(img);
    box.addEventListener('click', () => box.remove());
    document.body.appendChild(box);
  }

  /* ---------- localStorage ---------- */
  function loadRows() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; }
    catch { return []; }
  }
  let warnedSaveFail = false;
  function saveRows() {
    // rawText（巨大）とthumb（データURLで容量超過の原因）は保存しない。
    // サムネイルは当該セッションのメモリ上にのみ保持し、リロード後は非表示になる。
    const slim = rows.map(({ rawText, thumb, ...rest }) => rest);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
      warnedSaveFail = false;
    } catch (e) {
      console.warn('保存に失敗', e);
      if (!warnedSaveFail) {
        warnedSaveFail = true;
        showToast('データを保存できませんでした（ブラウザの保存容量が上限の可能性）。先にExcelで書き出してください。', true);
      }
    }
  }

  /* ---------- ユーティリティ ---------- */
  function fileToDataUrl(file) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = rej;
      fr.readAsDataURL(file);
    });
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // 画面下部に一時的な通知を表示（エラー時は赤系・長め）
  let toastTimer = null;
  function showToast(msg, isError) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.className = 'toast show' + (isError ? ' toast-error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, isError ? 8000 : 4000);
  }

  /* ---------- 初期表示 ---------- */
  render();
})();
