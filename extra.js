// 蓋調査マップ：チェックの画像候補（オンライン時）
// ---- 画像の近さで候補を出す（オンライン時のチェック用） ----
function imgFeatFromSrc(src) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => {
      try {
        const S = 96, cv = document.createElement('canvas'); cv.width = S; cv.height = S;
        const cx2 = cv.getContext('2d'); cx2.drawImage(img, 0, 0, S, S);
        const d = cx2.getImageData(0, 0, S, S).data;
        const g = new Float32Array(S * S);
        for (let i = 0; i < S * S; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
        const C = S / 2, R = S * 0.48;
        let sum = 0, n = 0;
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
          const dx = x - C + 0.5, dy = y - C + 0.5;
          if (dx * dx + dy * dy <= R * R) { sum += g[y * S + x]; n++; }
        }
        const mean = sum / n;
        let varr = 0;
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
          const dx = x - C + 0.5, dy = y - C + 0.5;
          if (dx * dx + dy * dy <= R * R) { const df = g[y * S + x] - mean; varr += df * df; }
        }
        const std = Math.sqrt(varr / n) || 1;
        const rings = [], NR = 8;
        for (let r = 0; r < NR; r++) {
          let s = 0, s2 = 0, m = 0;
          const r0 = R * r / NR, r1 = R * (r + 1) / NR;
          for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
            const dx = x - C + 0.5, dy = y - C + 0.5, rr = Math.sqrt(dx * dx + dy * dy);
            if (rr >= r0 && rr < r1) { const v = g[y * S + x]; s += v; s2 += v * v; m++; }
          }
          if (m) { const mm = s / m; rings.push(+mm.toFixed(1), +Math.sqrt(Math.max(0, s2 / m - mm * mm)).toFixed(1)); }
          else rings.push(0, 0);
        }
        const th = mean - 0.85 * std;
        const seen = new Uint8Array(S * S);
        const blobs = [];
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
          const idx = y * S + x;
          const dx = x - C + 0.5, dy = y - C + 0.5;
          if (dx * dx + dy * dy > R * R || seen[idx] || g[idx] > th) continue;
          let sz = 0, sx = 0, sy = 0; const stack = [idx]; seen[idx] = 1;
          while (stack.length) {
            const c = stack.pop(); const px = c % S, py = (c / S) | 0;
            sz++; sx += px; sy += py;
            const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
            for (let k = 0; k < 4; k++) {
              const nx = px + nb[k][0], ny = py + nb[k][1];
              if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
              const ni = ny * S + nx;
              const ddx = nx - C + 0.5, ddy = ny - C + 0.5;
              if (seen[ni] || g[ni] > th || ddx * ddx + ddy * ddy > R * R) continue;
              seen[ni] = 1; stack.push(ni);
            }
          }
          if (sz >= 5) blobs.push({ sz: sz, r: Math.hypot(sx / sz - C, sy / sz - C) / R });
        }
        blobs.sort((a, b) => b.sz - a.sz);
        const top = blobs.slice(0, 6);
        res({ m: +mean.toFixed(1), s: +std.toFixed(1), rings: rings, nb: blobs.length, bsz: top.map(b => b.sz), br: top.map(b => +b.r.toFixed(2)) });
      } catch (e) { res(null); }
    };
    img.onerror = () => res(null);
    img.src = src;
  });
}
function featDist(a, b) {
  if (!a || !b) return 1e9;
  let d = Math.pow((a.m - b.m) / 32, 2) + Math.pow((a.s - b.s) / 24, 2);
  for (let i = 0; i < a.rings.length; i++) d += Math.pow((a.rings[i] - (b.rings[i] || 0)) / 28, 2) * 0.6;
  d += Math.pow(a.nb - b.nb, 2) * 1.2;
  const L = Math.max(a.bsz.length, b.bsz.length);
  for (let i = 0; i < L; i++) {
    d += Math.pow(((a.bsz[i] || 0) - (b.bsz[i] || 0)) / 40, 2);
    d += Math.pow(((a.br[i] || 0) - (b.br[i] || 0)) * 2, 2) * 0.5;
  }
  return Math.sqrt(d);
}
function imgFeatCache() {
  try { return JSON.parse(localStorage.getItem('futaImgFeat') || '{}'); } catch (e) { return {}; }
}
function imgFeatSave(cache) {
  try { localStorage.setItem('futaImgFeat', JSON.stringify(cache)); } catch (e) {}
}
let imgCandBusy = false;
async function imgCandRun() {
  if (imgCandBusy || !chkPt) return;
  const p = chkPt, resBox = $('cdImgRes'), btn = $('cdImgBtn');
  const targetSrc = $('cdFuta').getAttribute('src') || '';
  if (targetSrc.indexOf('data:') !== 0) { resBox.innerHTML = '対象の蓋写真がありません。'; return; }
  imgCandBusy = true; btn.disabled = true;
  resBox.innerHTML = '画像を照合しています…';
  const tf = await imgFeatFromSrc(targetSrc);
  if (!tf) { resBox.innerHTML = '対象画像を読み取れませんでした。'; imgCandBusy = false; btn.disabled = false; return; }
  const cache = imgFeatCache();
  const pool = (DATA.pts || []).filter(q => String(q[0]) !== String(p[0]) && svTypeOf(q) && q[12] && q[12].futa && String(q[12].futa).indexOf('L:') !== 0);
  const byType = {};
  pool.forEach(q => { const t = svTypeOf(q); (byType[t] = byType[t] || []).push(q); });
  const ordered = [];
  let more = true;
  while (more) { more = false; Object.keys(byType).forEach(t => { if (byType[t].length) { ordered.push(byType[t].shift()); more = true; } }); }
  const scored = [];
  let fetched = 0;
  for (const q of ordered) {
    if (chkPt !== p) { imgCandBusy = false; btn.disabled = false; return; }
    const fid = String(q[12].futa);
    let f = cache[fid];
    if (!f) {
      if (fetched >= 24) continue;
      fetched++;
      resBox.innerHTML = '画像を照合しています…（写真を読み込み中 ' + fetched + ' 件）';
      const ph = await new Promise(rs => google.script.run.withSuccessHandler(rs).withFailureHandler(() => rs(null)).getPhotos(q[12], TOKEN));
      if (ph && ph.futa) { f = await imgFeatFromSrc('data:image/jpeg;base64,' + ph.futa); if (f) { cache[fid] = f; imgFeatSave(cache); } }
      if (!f) continue;
    }
    scored.push({ q: q, d: featDist(tf, f), t: svTypeOf(q) });
  }
  scored.sort((a, b) => a.d - b.d);
  const top = scored.slice(0, 8);
  if (!top.length) { resBox.innerHTML = '照合できる登録写真がまだありません。'; imgCandBusy = false; btn.disabled = false; return; }
  const cnt = {};
  top.forEach(s2 => { cnt[s2.t] = (cnt[s2.t] || 0) + 1; });
  const summary = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]).map(k => esc(codeName('type', k)) + ' ' + cnt[k] + '件').join('・');
  resBox.innerHTML = '<div style="margin-bottom:4px">画像が近い ' + top.length + ' 件の内訳：<b>' + summary + '</b>（' + scored.length + ' 件の登録写真と照合）</div>' +
    '<div id="cdImgRow" style="display:flex;gap:8px;overflow-x:auto;padding-bottom:4px"></div>' +
    '<div style="font-size:12px;color:#888">写真の角度・汚れで外れることもある参考候補です。タップで別窓に拡大します。</div>';
  top.forEach((s2, ix) => {
    const cell = document.createElement('div');
    cell.style.cssText = 'flex:0 0 auto;width:104px;text-align:center';
    cell.innerHTML = '<div style="width:104px;height:104px;background:#eee;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:12px;color:#888">読み込み中</div>' +
      '<div style="font-size:12px;margin-top:2px"><b>' + (ix + 1) + '位 ' + esc(codeName('type', s2.t)) + '</b></div>' +
      '<div style="font-size:11px;color:#888">' + esc(s2.q[1]) + '</div>' +
      '<button type="button" class="nochg" style="margin-top:2px" onclick="refPickType(\'' + esc(s2.t) + '\')">このタイプにする</button>';
    $('cdImgRow').appendChild(cell);
    google.script.run.withSuccessHandler(ph => {
      if (chkPt !== p) return;
      if (ph && ph.futa) cell.firstChild.outerHTML = '<img src="data:image/jpeg;base64,' + ph.futa + '" style="width:104px;height:104px;object-fit:cover;border-radius:8px;cursor:pointer" onclick="cmpShow(this.src, \'' + esc(codeName('type', s2.t)) + '・' + esc(s2.q[1]) + '\')">';
      else cell.firstChild.textContent = '写真なし';
    }).withFailureHandler(() => { cell.firstChild.textContent = '読込不可'; }).getPhotos(s2.q[12], TOKEN);
  });
  imgCandBusy = false; btn.disabled = false;
}
