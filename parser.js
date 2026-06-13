/* parser.js
 * OCRで得たテキストから、確定申告／税理士提出に必要な項目を抽出する。
 *   - 日付 (date)
 *   - 支払先 (vendor)
 *   - 金額(税込) (amount)
 *   - うち消費税 (tax)
 *   - 税率 (rate)
 *   - 勘定科目 (category)  ← キーワードで自動推定
 * 抽出ごとに confidence(low/ok) を付け、UIで「要確認」を色分けする。
 *
 * 設計メモ:
 *  - キーワードは「店種・ブランド・専門用語」に限定し、商品名や住所表記など
 *    どの領収書にも出る汎用語（例: 電話/100円/駅/便）は誤分類の原因になるため使わない。
 *  - 英字キーワードは語境界つきで照合し、語中の偶発一致（PANAS"ANA"IC 等）を避ける。
 */
(function (global) {
  'use strict';

  /* ---- 勘定科目: キーワード辞書（上から順に判定し最初の一致を採用）---- */
  const CATEGORY_RULES = [
    { cat: '旅費交通費', kw: [
      'タクシー', 'ﾀｸｼｰ', 'JR', '鉄道', '電車', '新幹線', '特急券', '乗車券', '回数券', '定期券', '切符',
      '運賃', '高速道路', '高速バス', '路線バス', '空港リムジン', 'ETCカード', 'ETC利用', '駐車場', 'コインパーキング', 'パーキング', 'ﾊﾟｰｷﾝｸﾞ',
      '航空券', 'ANA', 'JAL', 'スカイマーク', 'Suica', 'ICOCA', 'PASMO', 'モノレール',
      '東京メトロ', '都営地下鉄', '京王', '小田急', '東急', '京急', '京成', '阪急', '阪神', '近鉄', '名鉄', '西鉄', '京阪', '南海', '相鉄'] },
    // 注: 「カフェ」は商品名(カフェラテ/カフェオレ)に誤マッチするため使わず、店名・専門語に限定
    { cat: '会議費', kw: [
      'スターバックス', 'STARBUCKS', 'ドトール', 'DOUTOR', 'タリーズ', 'コメダ珈琲', '珈琲店', '喫茶店', '喫茶室', '会議室', '貸会議室'] },
    { cat: '接待交際費', kw: [
      '居酒屋', 'レストラン', '寿司', '鮨', '料亭', '焼肉', '焼鳥', '中華料理', '酒場', '食堂', 'ダイニング',
      '宴会', '会席', '割烹', 'スナック', 'ラウンジ', '贈答', 'お中元', 'お歳暮', 'ギフト', '生花店', 'フラワー', '花屋'] },
    { cat: '消耗品費', kw: [
      '文具', '文房具', 'ダイソー', 'DAISO', 'セリア', 'キャンドゥ', '100円ショップ', '100均',
      'ホームセンター', 'カインズ', 'コーナン', 'ニトリ', '家電', 'ヨドバシ', 'ビックカメラ', 'ヤマダ電機', 'ケーズデンキ', 'エディオン',
      '事務用品', 'コクヨ', 'ステーショナリー', 'インク', 'トナー', '乾電池',
      'コンビニ', 'セブンイレブン', 'セブン-イレブン', 'ローソン', 'ファミリーマート', 'ファミマ', 'ミニストップ', 'デイリーヤマザキ',
      'スーパー', 'ドラッグ', 'マツモトキヨシ', 'ウエルシア', 'スギ薬局', 'ツルハ', 'Amazon', 'アマゾン'] },
    { cat: '通信費', kw: [
      '携帯電話', 'スマートフォン', 'NTTドコモ', 'ドコモ', 'docomo', 'ソフトバンク', 'SoftBank', '楽天モバイル',
      'UQモバイル', 'ワイモバイル', 'ahamo', 'povo', 'プロバイダ', 'インターネット接続', '通信料', '通話料', '切手', '郵便はがき', 'レターパック'] },
    { cat: '新聞図書費', kw: [
      '書店', 'ブックス', '本屋', '新聞', '雑誌', 'Kindle', '図書', '紀伊國屋', 'TSUTAYA', '丸善', 'ジュンク堂', '三省堂', '有隣堂', '蔦屋書店'] },
    { cat: '水道光熱費', kw: [
      '電気料金', '東京電力', '関西電力', '中部電力', '九州電力', '東北電力', '中国電力', '四国電力', '北海道電力', '北陸電力', '沖縄電力',
      'ガス料金', '都市ガス', '東京ガス', '大阪ガス', '東邦ガス', '西部ガス', '水道料金', '上下水道', '水道局'] },
    { cat: '荷造運賃', kw: [
      '宅配便', '宅急便', 'クロネコヤマト', 'ヤマト運輸', '佐川急便', 'ゆうパック', 'メール便', '飛脚宅配', '配送料', '送料', '梱包資材'] },
    { cat: '支払手数料', kw: [
      '振込手数料', '振替手数料', '送金手数料', 'ATM手数料', '取扱手数料', '決済手数料'] },
    { cat: '広告宣伝費', kw: [
      '広告', 'チラシ', '名刺印刷', 'ポスター', '看板', 'パンフレット', 'のぼり', 'DM発送'] },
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

    // 和暦(令和/平成)。R/H の単独誤検出を避けるため、和暦語または英字境界を要求。
    const wareki = t.match(/(?:^|[^A-Za-z])(令和|平成|R|H)\s*(\d{1,2})\s*[年.\-/]\s*(\d{1,2})\s*[月.\-/]\s*(\d{1,2})/);
    if (wareki) {
      let y = parseInt(wareki[2], 10);
      const era = wareki[1];
      if (era === '令和' || era === 'R') y += 2018;
      else if (era === '平成' || era === 'H') y += 1988;
      const r = fmtDate(y, +wareki[3], +wareki[4], 'ok');
      if (r.value) return r;
    }
    // 西暦 YYYY年MM月DD日 / YYYY/MM/DD / YYYY-MM-DD / YYYY.MM.DD
    const ymd = t.match(/(20\d{2})\s*[年./\-]\s*(\d{1,2})\s*[月./\-]\s*(\d{1,2})/);
    if (ymd) {
      const r = fmtDate(+ymd[1], +ymd[2], +ymd[3], 'ok');
      if (r.value) return r;
    }
    // 年なし「M月D日」。価格や比率(3/4)の誤検出を避けるため、月の漢字を必須にする。
    const md = t.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
    if (md && +md[1] >= 1 && +md[1] <= 12 && +md[2] >= 1 && +md[2] <= 31) {
      return fmtDate(new Date().getFullYear(), +md[1], +md[2], 'low');
    }
    return { value: '', conf: 'low' };
  }

  function fmtDate(y, m, d, conf) {
    const nowY = new Date().getFullYear();
    if (m < 1 || m > 12 || d < 1 || d > 31) return { value: '', conf: 'low' };
    if (y < 2000 || y > nowY + 1) return { value: '', conf: 'low' }; // 明らかに不正な年は不採用
    const pad = n => String(n).padStart(2, '0');
    return { value: `${y}-${pad(m)}-${pad(d)}`, conf };
  }

  /* ---- 金額・消費税の抽出 ---- */
  function extractAmounts(text) {
    const lines = compactLines(text); // 行内スペースを除去済み
    // 合計ではない／無関係な金額（お釣り・預り・小計・ポイント等）
    const excludeKw = ['お預', '預り', 'お釣', 'おつり', '釣', 'つり銭', '釣銭', 'チャージ', 'ポイント', 'point',
      'クレジット残', '残高', '前回', '小計', '内訳', '対象', '値引', '割引'];
    // 「合計」を強く示す語（高信頼）
    const strongTotalKw = ['合計', '総合計', '総額', 'お会計', 'お買上', 'お買い上げ', 'ご請求', '請求金額', '請求額', 'TOTAL', 'Total'];
    // 弱い合計シグナル（低信頼）。小計は excludeKw 側で除外済み。
    const weakTotalKw = ['計', 'お支払', '支払金額', 'ご利用金額'];
    const isYearLike = n => n >= 1900 && n <= 2099;

    const candidates = []; // {amount, isStrong, isWeak, hasExclude, hasMark}
    for (const line of lines) {
      if (!line) continue;
      const re = /([¥\\￥])?\s*([\d,]{2,})\s*(円)?/g;
      const found = [];
      let mm;
      while ((mm = re.exec(line)) !== null) {
        const amt = parseAmount(mm[2]);
        if (amt == null || amt < 1 || amt > 100000000) continue;
        found.push({ amt, hasMark: !!(mm[1] || mm[3]) }); // ¥ または 円 を伴うか
      }
      if (!found.length) continue;
      const hasExclude = excludeKw.some(k => line.includes(k));
      const isStrong = strongTotalKw.some(k => line.includes(k));
      const isWeak = !isStrong && weakTotalKw.some(k => line.includes(k));
      for (const f of found) candidates.push({ amount: f.amt, isStrong, isWeak, hasExclude, hasMark: f.hasMark });
    }

    // 金額: 強い合計 → 弱い合計 → ¥/円付き → その他、の順に採用
    let amount = null, amountConf = 'low';
    const strong = candidates.filter(c => c.isStrong && !c.hasExclude);
    if (strong.length) {
      amount = Math.max(...strong.map(c => c.amount));
      amountConf = 'ok';
    } else {
      const weak = candidates.filter(c => c.isWeak && !c.hasExclude && !isYearLike(c.amount));
      const marked = candidates.filter(c => c.hasMark && !c.hasExclude && !isYearLike(c.amount));
      const other = candidates.filter(c => !c.hasExclude && !isYearLike(c.amount));
      const pool = weak.length ? weak : marked.length ? marked : other;
      if (pool.length) { amount = Math.max(...pool.map(c => c.amount)); amountConf = 'low'; }
    }

    // 消費税: 「税抜/税別」は本体価格なので除外し、消費税系の行から抽出
    let tax = null, taxConf = 'low';
    const taxLine = lines.find(l => /(消費税|内消費税|外消費税|消費税等|内税|外税|税額)/.test(l) && !/税抜|税別/.test(l));
    if (taxLine) {
      const m = toHalfWidth(taxLine).match(/[¥\\￥]?\s*[\d,]{1,}\s*円?/g);
      if (m) {
        const vals = m.map(parseAmount).filter(v => v != null && v >= 1);
        // 税額は合計より小さく、税率(8/10)そのものは拾わない
        const cand = vals.filter(v => (amount == null || v < amount) && v !== 8 && v !== 10);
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

    // 税額が取れなければ税率から推定（混在時は10%で概算）
    if (tax == null && amount != null) {
      const r = rate === '8%(軽減)' ? 0.08 : 0.10;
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
    const skip = /^[\d¥\\￥,.\-:：()（）%％*=＝#＃|｜]+$/; // 数字記号のみの行
    const noisy = /領収|レシート|receipt|TEL|電話|FAX|〒|住所|登録番号|インボイス|No\.|ありがとう|またのお越し/i;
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

  /* ---- 勘定科目の推定 ----
   * 日本語キーワード: スペース除去後の全文に部分一致。
   * 英字キーワード:  語境界つきで照合し、語中の偶発一致を避ける（例: PANASONIC の "ANA"）。 */
  function classify(text) {
    const norm = toHalfWidth(text).toUpperCase();
    const compact = norm.replace(/\s+/g, '');     // 日本語の部分一致用
    const spaced = norm;                          // 英字の語境界判定用
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const rule of CATEGORY_RULES) {
      for (const k of rule.kw) {
        const K = k.toUpperCase();
        if (/^[\x00-\x7F]+$/.test(k)) {
          // 英字キーワード: 前後が英字でない位置でのみ一致（数字・記号・日本語・端は可）
          const re = new RegExp('(^|[^A-Z])' + esc(K) + '([^A-Z]|$)');
          if (re.test(spaced)) return { value: rule.cat, conf: 'ok' };
        } else if (compact.includes(K)) {
          return { value: rule.cat, conf: 'ok' };
        }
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
