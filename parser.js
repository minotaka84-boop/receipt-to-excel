/* parser.js
 * OCRで得たテキストから、確定申告／税理士提出に必要な項目を抽出する。
 *   - 日付 (date)
 *   - 支払先 (vendor)
 *   - 金額(税込) (amount)
 *   - うち消費税 (tax)
 *   - 税率 (rate)
 *   - 勘定科目 (category)  ← キーワードで自動推定
 * 抽出ごとに confidence(low/ok) を付け、UIで「要確認」を色分けする。
 */
(function (global) {
  'use strict';

  /* ---- 勘定科目: キーワード辞書 ---- */
  // 上から順に判定し、最初にヒットした科目を採用する。
  const CATEGORY_RULES = [
    { cat: '旅費交通費', kw: ['タクシー', 'ﾀｸｼｰ', 'JR', '鉄道', '電車', 'バス', 'ﾊﾞｽ', '駅', '新幹線', 'ETC', '高速', '駐車', 'ﾊﾟｰｷﾝｸﾞ', 'パーキング', '航空', 'ANA', 'JAL', 'Suica', 'ICOCA', 'PASMO', '運賃', '乗車', '空港', 'モノレール'] },
    { cat: '会議費', kw: ['スターバックス', 'STARBUCKS', 'ドトール', 'DOUTOR', 'タリーズ', 'コーヒー', '珈琲', '喫茶', 'カフェ', 'CAFE', '会議'] },
    { cat: '接待交際費', kw: ['居酒屋', 'レストラン', '寿司', 'すし', '料亭', 'バル', 'BAR', 'バー', 'スナック', '焼肉', '中華', 'ビヤ', 'ビール', '酒場', '食堂', 'ダイニング', '宴会', '会席'] },
    { cat: '消耗品費', kw: ['文具', '文房具', 'ダイソー', 'DAISO', 'セリア', '100円', 'ホームセンター', 'カインズ', 'コーナン', 'ニトリ', '家電', 'ヨドバシ', 'ビックカメラ', 'ヤマダ', '事務用品', 'コクヨ', 'ステーショナリー', 'インク', 'トナー', '電池'] },
    { cat: '通信費', kw: ['携帯', 'ドコモ', 'docomo', 'au', 'ソフトバンク', 'SoftBank', '楽天モバイル', '通信', 'インターネット', 'プロバイダ', 'WiFi', 'Wi-Fi', '切手', 'はがき', '電話'] },
    { cat: '新聞図書費', kw: ['書店', 'ブックス', 'BOOK', '本屋', '新聞', '雑誌', 'Kindle', '図書', '紀伊國屋', 'TSUTAYA', '丸善', 'ジュンク堂'] },
    { cat: '水道光熱費', kw: ['電気料', '東京電力', '関西電力', '中部電力', '九州電力', '東北電力', 'ガス料', '東京ガス', '大阪ガス', '水道', '上下水道', '光熱'] },
    { cat: '荷造運賃', kw: ['宅配', 'ヤマト', 'クロネコ', '佐川', 'ゆうパック', '配送', '運送', '飛脚', '便'] },
    { cat: '支払手数料', kw: ['手数料', 'ATM', '振込', '振替', '銀行', '送金'] },
    { cat: '広告宣伝費', kw: ['広告', 'チラシ', '印刷', '名刺', 'ポスター', '看板'] },
    { cat: '接待交際費', kw: ['ギフト', '贈答', 'お中元', 'お歳暮', '花'] },
    { cat: '消耗品費', kw: ['コンビニ', 'セブン', 'ローソン', 'ファミリーマート', 'ファミマ', 'ミニストップ', 'スーパー', 'ドラッグ', 'マツモトキヨシ', 'ウエルシア', 'スギ薬局', 'Amazon', 'アマゾン', '楽天'] },
  ];

  // UIのプルダウンに出す科目一覧（青色申告でよく使うもの）
  const CATEGORIES = [
    '旅費交通費', '会議費', '接待交際費', '消耗品費', '通信費', '新聞図書費',
    '水道光熱費', '荷造運賃', '支払手数料', '広告宣伝費', '福利厚生費',
    '地代家賃', '修繕費', '租税公課', '外注工賃', '雑費', '未分類(要確認)',
  ];

  /* ---- 文字正規化 ----
   * OCR(Tesseract日本語)は数字を丸囲み文字(①②⑳)や全角で返したり、
   * 文字間にスペースを挿入することがある。これらを吸収して半角化する。 */
  function toHalfWidth(s) {
    return s
      .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      .replace(/[Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
      // 丸数字 ①(1)〜⑳(20)
      .replace(/[①-⑳]/g, c => String(c.charCodeAt(0) - 0x2460 + 1))
      // 括弧付き数字 ⑴〜⒇ / ピリオド付き ⒈〜⒛
      .replace(/[⑴-⒇]/g, c => String(c.charCodeAt(0) - 0x2474 + 1))
      .replace(/[⒈-⒛]/g, c => String(c.charCodeAt(0) - 0x2488 + 1))
      .replace(/[⓪⓿]/g, '0') // ⓪ ⓿
      .replace(/，/g, ',')
      .replace(/．/g, '.')
      .replace(/　/g, ' ');
  }

  // キーワード／数値照合用に、行内のスペースを除去した版を返す
  function compactLines(text) {
    return toHalfWidth(text).split(/\r?\n/).map(l => l.replace(/[ \t]+/g, ''));
  }

  function parseAmount(str) {
    const n = parseInt(String(str).replace(/[^\d]/g, ''), 10);
    return isNaN(n) ? null : n;
  }

  /* ---- 日付抽出 ---- */
  function extractDate(text) {
    const t = toHalfWidth(text).replace(/[ \t]+/g, ''); // 行内スペース除去で「2026 年」等に対応
    // 和暦(令和/平成)
    const wareki = t.match(/(令和|平成|R|H)\s*(\d{1,2})\s*[年.\-/]\s*(\d{1,2})\s*[月.\-/]\s*(\d{1,2})/);
    if (wareki) {
      let y = parseInt(wareki[2], 10);
      const era = wareki[1];
      if (era === '令和' || era === 'R') y += 2018;
      else if (era === '平成' || era === 'H') y += 1988;
      return fmtDate(y, +wareki[3], +wareki[4], 'ok');
    }
    // 西暦 YYYY年MM月DD日 / YYYY/MM/DD / YYYY-MM-DD / YYYY.MM.DD
    const ymd = t.match(/(20\d{2})\s*[年./\-]\s*(\d{1,2})\s*[月./\-]\s*(\d{1,2})/);
    if (ymd) return fmtDate(+ymd[1], +ymd[2], +ymd[3], 'ok');
    // MM/DD/YYYY のような並びは稀なので省略。MM月DD日(年なし)→今年と推定
    const md = t.match(/(\d{1,2})\s*[月/\-]\s*(\d{1,2})\s*日?/);
    if (md && +md[1] >= 1 && +md[1] <= 12 && +md[2] >= 1 && +md[2] <= 31) {
      return fmtDate(new Date().getFullYear(), +md[1], +md[2], 'low');
    }
    return { value: '', conf: 'low' };
  }

  function fmtDate(y, m, d, conf) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return { value: '', conf: 'low' };
    const pad = n => String(n).padStart(2, '0');
    return { value: `${y}-${pad(m)}-${pad(d)}`, conf };
  }

  /* ---- 金額・消費税の抽出 ---- */
  function extractAmounts(text) {
    const lines = compactLines(text); // 行内スペースを除去済み
    const excludeKw = ['お預', '預り', 'お釣', 'おつり', '釣', 'つり銭', '釣銭', 'チャージ', 'ポイント', 'point', 'クレジット残', '残高', '前回'];
    const totalKw = ['合計', '総合計', '総額', 'お会計', 'お買上', 'お買い上げ', '請求', 'ご請求', '計', 'TOTAL', 'Total'];

    const candidates = []; // {amount, isTotal, hasExclude}
    for (const line of lines) {
      if (!line) continue;
      // 金額らしき数値（¥ または 円 を伴う、もしくはカンマ区切り）
      const matches = line.match(/[¥\\￥]?\s*[\d,]{2,}\s*円?/g);
      if (!matches) continue;
      const hasExclude = excludeKw.some(k => line.includes(k));
      const isTotal = totalKw.some(k => line.includes(k));
      for (const m of matches) {
        const amt = parseAmount(m);
        if (amt == null || amt < 1) continue;
        if (amt > 100000000) continue; // 異常値除外
        candidates.push({ amount: amt, isTotal, hasExclude, line });
      }
    }

    // 合計金額: 「合計」系の行の最大額を優先。なければ全体の最大額。
    let amount = null, amountConf = 'low';
    const totals = candidates.filter(c => c.isTotal && !c.hasExclude);
    if (totals.length) {
      amount = Math.max(...totals.map(c => c.amount));
      amountConf = 'ok';
    } else {
      const usable = candidates.filter(c => !c.hasExclude);
      if (usable.length) { amount = Math.max(...usable.map(c => c.amount)); amountConf = 'low'; }
    }

    // 消費税
    let tax = null, taxConf = 'low';
    const taxLine = lines.find(l => /消費税|内税|外税|税額|（税|\(税/.test(l));
    if (taxLine) {
      const m = toHalfWidth(taxLine).match(/[¥\\￥]?\s*[\d,]{1,}\s*円?/g);
      if (m) {
        const vals = m.map(parseAmount).filter(v => v != null && v >= 1);
        // 税額は合計より小さいはず
        const cand = vals.filter(v => amount == null || v < amount);
        if (cand.length) { tax = Math.max(...cand); taxConf = 'ok'; }
      }
    }

    // 税率
    const fullText = toHalfWidth(text);
    let rate = '';
    const has8 = /8\s*%|軽減/.test(fullText);
    const has10 = /10\s*%/.test(fullText);
    if (has10 && has8) rate = '10%・8%混在';
    else if (has10) rate = '10%';
    else if (has8) rate = '8%(軽減)';
    else rate = '10%'; // 既定

    // 税額が取れなければ税率から推定
    if (tax == null && amount != null) {
      const r = rate.startsWith('8') ? 0.08 : 0.10;
      tax = Math.round(amount - amount / (1 + r));
      taxConf = 'low';
    }

    return {
      amount: amount ?? '', amountConf,
      tax: tax ?? '', taxConf,
      rate,
    };
  }

  /* ---- 支払先(店名)の抽出 ---- */
  function extractVendor(text) {
    const lines = compactLines(text).filter(Boolean); // 文字間スペースを除去
    const skip = /^[\d¥\\￥,.\-:：()（）%％]+$/; // 数字記号のみの行
    const noisy = /領収|レシート|receipt|TEL|電話|〒|住所|登録番号|No\.|ありがとう/i;
    for (const line of lines.slice(0, 6)) {
      if (skip.test(line)) continue;
      if (noisy.test(line)) continue;
      if (line.length < 2) continue;
      // 日本語または英字を含む行を店名候補とする
      if (/[一-龯ぁ-んァ-ヶA-Za-z]/.test(line)) {
        return { value: line.slice(0, 40), conf: 'low' };
      }
    }
    return { value: '', conf: 'low' };
  }

  /* ---- 勘定科目の推定 ---- */
  function classify(text) {
    const t = toHalfWidth(text).replace(/\s+/g, ''); // 文字間スペースを除去して照合
    for (const rule of CATEGORY_RULES) {
      if (rule.kw.some(k => t.toUpperCase().includes(k.toUpperCase()))) {
        return { value: rule.cat, conf: 'ok' };
      }
    }
    return { value: '未分類(要確認)', conf: 'low' };
  }

  /* ---- メイン: テキスト → 1レコード ---- */
  function parseReceipt(text) {
    const date = extractDate(text);
    const vendor = extractVendor(text);
    const amounts = extractAmounts(text);
    const category = classify(text);
    return {
      date: date.value, dateConf: date.conf,
      vendor: vendor.value, vendorConf: vendor.conf,
      category: category.value, categoryConf: category.conf,
      amount: amounts.amount, amountConf: amounts.amountConf,
      tax: amounts.tax, taxConf: amounts.taxConf,
      rate: amounts.rate,
      note: '',
      rawText: text,
    };
  }

  global.ReceiptParser = { parseReceipt, CATEGORIES };
})(window);
