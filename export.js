/* export.js
 * レコード配列を、確定申告／税理士提出向けのExcel(.xlsx)に変換してダウンロードする。
 * SheetJS(xlsx) を使用し、ブラウザ内で生成する（サーバー送信なし）。
 */
(function (global) {
  'use strict';

  // 確定申告・税理士提出でよく使われる列構成
  const HEADERS = [
    '日付', '支払先', '勘定科目', '金額(税込)', 'うち消費税', '税率', '摘要',
  ];

  function exportToExcel(records, filename) {
    if (!records || !records.length) {
      alert('出力するデータがありません。');
      return;
    }

    const rows = records.map(r => ({
      '日付': r.date || '',
      '支払先': r.vendor || '',
      '勘定科目': r.category || '',
      '金額(税込)': numOrBlank(r.amount),
      'うち消費税': numOrBlank(r.tax),
      '税率': r.rate || '',
      '摘要': r.note || '',
    }));

    // 合計行
    const totalAmount = sum(records.map(r => toNum(r.amount)));
    const totalTax = sum(records.map(r => toNum(r.tax)));
    rows.push({
      '日付': '', '支払先': '', '勘定科目': '合計',
      '金額(税込)': totalAmount, 'うち消費税': totalTax, '税率': '', '摘要': '',
    });

    const ws = XLSX.utils.json_to_sheet(rows, { header: HEADERS });

    // 列幅
    ws['!cols'] = [
      { wch: 12 }, { wch: 24 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 30 },
    ];

    // 金額列を数値の通貨書式に
    formatColumnAsCurrency(ws, 3, rows.length); // 金額(税込) = D列
    formatColumnAsCurrency(ws, 4, rows.length); // うち消費税 = E列

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '領収書一覧');

    const name = filename || `領収書_${stamp()}.xlsx`;
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    saveBlob(blob, name);
  }

  // タッチ主体の端末(スマホ/タブレット)か。デスクトップは従来どおり直接DLしたいので共有シートを使わない。
  function isTouchPrimary() {
    return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  }

  /* ファイル保存。
   * iOS/iPadOS Safari は <a download> が不安定なため、タッチ端末でファイル共有(Web Share)が使える場合は
   * 共有シート（「ファイルに保存」/各アプリ）を優先し、使えなければアンカーDLにフォールバックする。
   * デスクトップでは共有シートを出さず、常にダウンロードする。 */
  async function saveBlob(blob, name) {
    const file = new File([blob], name, { type: blob.type });
    if (isTouchPrimary() && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return; // ユーザーがキャンセル
        // それ以外は下のダウンロードにフォールバック
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function formatColumnAsCurrency(ws, colIdx, dataLen) {
    // 1行目(0)はヘッダー。データは行1..dataLen。
    for (let r = 1; r <= dataLen; r++) {
      const addr = XLSX.utils.encode_cell({ c: colIdx, r });
      const cell = ws[addr];
      if (cell && typeof cell.v === 'number') {
        cell.t = 'n';
        cell.z = '¥#,##0';
      }
    }
  }

  function toNum(v) { const n = Number(String(v).replace(/[^\d.-]/g, '')); return isNaN(n) ? 0 : n; }
  function numOrBlank(v) { const n = toNum(v); return v === '' || v == null ? '' : n; }
  function sum(arr) { return arr.reduce((a, b) => a + b, 0); }
  function stamp() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  }

  global.ReceiptExport = { exportToExcel };
})(window);
