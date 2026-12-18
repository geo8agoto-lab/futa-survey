// 蓋調査マップ 端末版（iPad に保存して使う版）
// ・調査データと写真は、まずこの端末（iPad）の中に保存します（電波がなくても使えます）
// ・電波のある所で「⇅ ドライブに更新」を押すと、たまった分をまとめて Google ドライブ／スプレッドシートへ送ります
// ・地図のページから呼んでいる google.script.run を、ここで「端末の中への保存」に置き換えています
(function () {
  'use strict';

  // ---------- 端末の中の保存場所（IndexedDB） ----------
  const DBN = 'futaDevice', ST = 'kv';
  let dbp = null, curDb = null;
  function resetDb() { dbp = null; if (curDb) { try { curDb.close(); } catch (e) {} curDb = null; } }
  // つなぎ直していることを画面側へ知らせる（ログイン画面で「つないでいます…」と出すため）
  let idbStatusCb = null;
  function idbStatus(state) {
    try { if (idbStatusCb) idbStatusCb(state); } catch (e) {}
    try {
      if (typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('futa-idb-status', { detail: { state: state } }));
    } catch (e) {}
  }
  const IDB_OPEN_TIMEOUT = 20000;   // v20.60：未送信分が大きいと開くのに時間がかかるため長めに待つ（短いと開き直しが重なって余計につながらなくなる）
  function db() {
    if (dbp) return dbp;
    const p = new Promise((ok, ng) => {
      let settled = false, blocked = false, r;
      const fail = e => {
        if (settled) return; settled = true; clearTimeout(tm);
        if (dbp === p) dbp = null;   // 失敗した約束を覚えたままにしない（次回また開き直せるように）
        ng(e && e.idb ? e : idbErr());
      };
      const tm = setTimeout(() => fail(idbErr()), IDB_OPEN_TIMEOUT);
      try { r = indexedDB.open(DBN, 1); } catch (e) { fail(e); return; }
      r.onupgradeneeded = () => r.result.createObjectStore(ST);
      // ほかのタブ（古いタブ）が保存場所を握っていて開けないとき。すぐには諦めず、少し待ってから開き直す
      r.onblocked = () => { blocked = true; idbStatus('blocked'); };
      r.onsuccess = () => {
        const d = r.result;
        if (settled) { try { d.close(); } catch (e) {} return; }   // 諦めたあとに開いた分は閉じておく
        settled = true; clearTimeout(tm);
        // iPad（Safari）は、画面を離れたりメモリが圧迫されたりすると接続を勝手に切ることがある。
        // 切れたら覚えている接続を捨てて、次に使うときに開き直せるようにする
        curDb = d;
        d.onclose = () => { if (dbp === p) dbp = null; if (curDb === d) curDb = null; };
        d.onversionchange = () => { try { d.close(); } catch (e) {} if (dbp === p) dbp = null; if (curDb === d) curDb = null; };
        if (blocked) idbStatus('ok');
        ok(d);
      };
      r.onerror = () => fail(r.error);
    });
    dbp = p;
    return p;
  }
  // 端末の保存場所（IndexedDB）との接続が切れたときのエラーかどうか
  // iPad（Safari）では「Connection to Indexed Database server lost. Refresh the page to try again」になる
  function idbLost(e) {
    if (!e) return false;
    if (e.idb) return true;
    if (e.name === 'QuotaExceededError' || e.name === 'InvalidStateError' || e.name === 'UnknownError' || e.name === 'AbortError') return true;
    return /closing|InvalidState|Connection to Indexed Database|Indexed Database server lost|database connection/i.test(String(e.message || e));
  }
  // つながらなかったときは、次に何をすればよいかまで日本語で出す（未送信データが消える操作はさせない）
  function idbErr() {
    const x = new Error('端末の保存場所につながりませんでした。このページのタブを全部閉じて、開き直してください。'
      + 'ブラウザの「Webサイトデータ」は消さないでください（未送信データが消えてしまいます）');
    x.idb = true; return x;
  }
  const IDB_WAITS = [500, 1500, 3000, 6000];   // つなぎ直すまでの待ち時間（少しずつ長くする）
  async function idbRetry(fn, waits) {
    const W = waits || IDB_WAITS;
    for (let i = 0; ; i++) {
      try {
        const v = await fn();
        if (i > 0) idbStatus('ok');
        return v;
      } catch (e) {
        if (!idbLost(e)) throw e;
        if (i >= W.length) { if (W.length) idbStatus('fail'); throw idbErr(); }
        resetDb();   // 切れた接続を捨てて開き直す
        idbStatus('retry');
        await new Promise(w => setTimeout(w, W[i]));
      }
    }
  }
  async function kgetRaw(k) {
    const d = await db();
    return new Promise((ok, ng) => {
      const t = d.transaction(ST); const q = t.objectStore(ST).get(k);
      q.onsuccess = () => ok(q.result); q.onerror = () => ng(q.error);
      t.onabort = () => ng(t.error || new Error('transaction aborted'));
    });
  }
  async function kget(k) { return idbRetry(() => kgetRaw(k)); }   // 接続が切れていたら、開き直して自動でやり直す
  async function ksetRaw(k, v) {
    const d = await db();
    return new Promise((ok, ng) => {
      const t = d.transaction(ST, 'readwrite'); t.objectStore(ST).put(v, k);
      t.oncomplete = () => ok(); t.onerror = () => ng(t.error);
      t.onabort = () => ng(t.error || new Error('transaction aborted'));
    });
  }
  async function kset(k, v, waits) { return idbRetry(() => ksetRaw(k, v), waits); }   // 接続が切れていたら、開き直して自動でやり直す
  async function kdelRaw(k) {
    const d = await db();
    return new Promise((ok, ng) => {
      const t = d.transaction(ST, 'readwrite'); t.objectStore(ST).delete(k);
      t.oncomplete = () => ok(); t.onerror = () => ng(t.error);
      t.onabort = () => ng(t.error || new Error('transaction aborted'));
    });
  }
  async function kdel(k, waits) { return idbRetry(() => kdelRaw(k), waits); }
  // v20.70：保存場所にある記録の名前一覧（一覧に載っていない未送信の救出用）
  async function kkeysRaw() {
    const d = await db();
    return new Promise((ok, ng) => {
      const t = d.transaction(ST); const q = t.objectStore(ST).getAllKeys();
      q.onsuccess = () => ok(q.result || []); q.onerror = () => ng(q.error);
      t.onabort = () => ng(t.error || new Error('transaction aborted'));
    });
  }
  async function kkeys() { return idbRetry(() => kkeysRaw()); }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}

  // data: サーバーの getMapData と同じ形（端末での入力を反映済み）
  // queue: まだドライブに送っていない操作（登録・一時保存・未調査に戻す）。写真もここに入る
  // tmap: 端末で新規登録した仮番号 → 採番されたリンクキー
  const S = { data: null, queue: [], seq: 0, tmap: {}, me: '', ready: null, syncing: false, lastDelete: null, syncDone: [] };
  const UNDO_HOLD_MS = 35000;   // 新規削除の取り消し可能時間（この間はサーバーへの削除送信を保留する）
  let readyOk = false;   // 端末の保存データを正しく読めたか（読めなかったときは上書き保存をしない）
  // v20.69：未送信分は1件ごとに分けて保存する（q:<id> ＋ 小さな一覧 queueIds）。
  // 以前は写真入りの未送信全体を1つの大きな記録（queue）で毎回読み書きしていたため、
  // 60件以上たまると数十MBの読み書きで保存場所の接続が切れたり固まったりして送信できなくなっていた。
  // DB名・ストア名・バージョンは不変。旧い queue 形式は読み込み時に1件ずつへ移し替える（中身はそのまま）。
  const persistedIds = new Set();   // 端末に q:<id> として保存済みの未送信ID
  let missingIds = [];              // 一覧にあるが中身が読めなかったID（一覧からは消さない）
  let readyP = null;
  const loaded = {};   // 端末から読み済みの項目（再試行で大きなデータを読み直さないため）
  // 端末の保存データを読み込む。一度失敗しても覚えたままにせず、ログインや保存のたびに読み直せるようにする
  // （起動時に接続が切れていただけで、その後ずっとログインできない行き止まりにしないため）
  function ensureReady() {
    if (readyOk) return Promise.resolve();
    if (readyP) return readyP;
    idbStatus('connecting');
    readyP = (async () => {
      // v20.60：まず旧版の複製（写真入りで容量を圧迫する）を消して空きを作り、小さい項目から読む。
      // 大きな未送信分（queue）と地図データ（data）は最後に読む。data が読めなくても
      // 未送信分さえ読めれば送信できるため、data の失敗では全体を失敗にしない
      // （読めなかった data は saveAll で上書きしない）
      if (!loaded.backupCleared) { try { await kdel('queueBackup', []); } catch (e) {} loaded.backupCleared = true; }
      if (!loaded.seq) { S.seq = (await kget('seq')) || 0; loaded.seq = true; }
      if (!loaded.tmap) { S.tmap = Object.assign({}, (await kget('tmap')) || {}, S.tmap); loaded.tmap = true; }
      if (!loaded.me) { if (!S.me) S.me = (await kget('me')) || ''; loaded.me = true; }
      if (!loaded.lastDelete) { S.lastDelete = (await kget('lastDelete')) || null; loaded.lastDelete = true; }
      let syncRec = null;
      if (!loaded.syncDone) { syncRec = await kget('syncDone'); loaded.syncDone = true; }
      // 読めた分は覚えておき、途中で接続が切れても大きな未送信分を読み直さない
      if (!loaded.queue) {
        const ids = await kget('queueIds');
        if (Array.isArray(ids)) {
          // 1件ずつ読む（大きな記録を一度に読み込まない）。途中で画面が固まらないよう少しずつ譲る
          const ops = []; missingIds = [];
          for (let i = 0; i < ids.length; i++) {
            const op = await kget('q:' + ids[i]);
            if (op && op.id != null) { ops.push(op); persistedIds.add(op.id); }
            else missingIds.push(ids[i]);
            if (i % 10 === 9) await new Promise(w => setTimeout(w, 0));
          }
          S.queue = ops;
          // 旧形式の控えが残っていて、一覧に無い分があれば取りこぼさないよう合流させる
          const legacy = await kget('queue');
          if (Array.isArray(legacy) && legacy.length) {
            const have = new Set(ops.map(o => o.id));
            legacy.forEach(o => { if (o && o.id != null && !have.has(o.id)) S.queue.push(o); });
            S.queue.sort((a, b) => a.id - b.id);
          }
        } else {
          // 旧形式（未送信全体が1つの記録）：1件ずつの保存へ移し替える。
          // 全部書き終えて一覧を保存してから旧記録を消すので、途中で止まっても旧記録から読み直せる
          const legacy = (await kget('queue')) || [];
          // v20.70：同じ番号が重なっていると1件ずつの保存で上書きされて消えるため、
          // 重なった分には新しい番号を付け直して全部残す
          const seenIds = new Set();
          let maxId = S.seq || 0;
          legacy.forEach(o => { if (o && o.id != null && o.id > maxId) maxId = o.id; });
          legacy.forEach(o => {
            if (!o) return;
            if (o.id == null || seenIds.has(o.id)) o.id = ++maxId;
            seenIds.add(o.id);
          });
          S.seq = Math.max(S.seq || 0, maxId);
          S.queue = legacy;
          for (const op of legacy) { if (op && op.id != null) { await kset('q:' + op.id, op); persistedIds.add(op.id); } }
          await kset('queueIds', legacy.map(o => o.id));
          // v20.70：移し替えが全部そろっていることを確かめてから旧記録を消す
          // （そろっていないときは旧記録を残し、次回読み込みで合流させる）
          try {
            const keys = new Set((await kkeys()).map(String));
            if (legacy.every(o => keys.has('q:' + o.id))) await kdel('queue', []);
          } catch (e) {}
        }
        // v20.70：一覧（queueIds）に載っていない未送信の救出。
        // 登録の保存が「1件の記録を書いた直後・一覧を更新する前」に止まると、
        // 中身は端末に残っているのに画面に出ず「消えた」ように見えるため、
        // 保存場所にある q: の記録を全部見て、一覧に無い分を未送信へ戻す。
        // 送信済みの控え（syncDone）に載っている分は戻さない（下の絞り込みでも外れる）
        try {
          const haveIds = new Set(S.queue.map(o => o.id));
          const doneIds = new Set((syncRec && syncRec.ids) || []);
          const orphanKeys = (await kkeys()).map(String)
            .filter(k => k.indexOf('q:') === 0 && !haveIds.has(Number(k.slice(2))) && !doneIds.has(Number(k.slice(2))));
          for (const k of orphanKeys) {
            const op = await kget(k);
            if (op && op.id != null && !haveIds.has(op.id)) {
              S.queue.push(op); persistedIds.add(op.id); haveIds.add(op.id);
            }
          }
          if (orphanKeys.length) S.queue.sort((a, b) => a.id - b.id);
        } catch (e) { /* 救出に失敗しても通常の読み込みは止めない。次回また試みる */ }
        await backupRescue(new Set((syncRec && syncRec.ids) || []));   // v20.71：別保存先の控えからも戻す
        // 採番が未送信の最大番号より小さいと、次の登録で番号が重なって上書きされるため合わせる
        S.queue.forEach(o => { if (o && o.id != null && o.id > (S.seq || 0)) S.seq = o.id; });
        loaded.queue = true;
      }
      if (syncRec && syncRec.ids && syncRec.ids.length) {
        // 前回の送信で送れた分は、未送信分の中に残っていても二度送らない
        const doneSet = new Set(syncRec.ids);
        S.queue = S.queue.filter(o => !doneSet.has(o.id));
        S.syncDone = syncRec.ids.slice();
        if (syncRec.tmap) S.tmap = Object.assign({}, syncRec.tmap, S.tmap);
      }
      if (!loaded.data) {
        try { S.data = (await kget('data')) || null; loaded.data = true; }
        catch (e) { /* 地図データだけ読めなくても止めない。表示はドライブから取り直す */ }
      }
      readyOk = true;
      idbStatus('ok');
      badge();
    })().catch(e => { readyP = null; throw e; });   // 失敗は覚えない。次に使うときにまた読み直す
    return readyP;
  }
  S.ready = ensureReady().catch(() => {});   // 起動時にも一度読んでおく（失敗しても、ログイン時に読み直す）

  // v20.71：消失対策。未送信の控えを IndexedDB とは別の保存先（Cache Storage）にも残す。
  // どちらか一方が読めなくなっても、もう一方から未送信を戻せる。送信が確認できたら控えは消す
  // （サーバーが本当の控えになるため。容量を圧迫しない）。sw.js の掃除でも消さないよう除外済み。
  const BACKUP_CACHE = 'futa-backup-v1';
  async function backupPut(op) {
    try {
      if (!window.caches || !op || op.id == null) return false;
      const c = await caches.open(BACKUP_CACHE);
      await c.put('https://futa-backup.invalid/q/' + op.id,
        new Response(JSON.stringify(op), { headers: { 'Content-Type': 'application/json' } }));
      return true;
    } catch (e) { return false; }
  }
  async function backupDel(id) {
    try {
      if (!window.caches) return;
      const c = await caches.open(BACKUP_CACHE);
      await c.delete('https://futa-backup.invalid/q/' + id);
    } catch (e) {}
  }
  async function backupRescue(doneIds) {
    // 控えにあって未送信一覧に無い分を戻す（送信済みの控えに載っている分は戻さない）
    let rescued = 0;
    try {
      if (!window.caches) return 0;
      const c = await caches.open(BACKUP_CACHE);
      const reqs = await c.keys();
      const have = new Set(S.queue.map(o => o.id));
      for (const req of reqs) {
        const m = String(req.url || '').match(/\/q\/(\d+)$/);
        if (!m) continue;
        const id = Number(m[1]);
        if (have.has(id) || (doneIds && doneIds.has(id))) continue;
        try {
          const res = await c.match(req);
          const op = res ? await res.json() : null;
          if (op && op.id != null && !have.has(op.id)) {
            S.queue.push(op); have.add(op.id); rescued++;
            try { await kset('q:' + op.id, op, []); persistedIds.add(op.id); } catch (e) {}
          }
        } catch (e) {}
      }
      if (rescued) S.queue.sort((a, b) => a.id - b.id);
    } catch (e) {}
    return rescued;
  }
  // v20.71：登録の保存は「書けたことを読み戻して確かめる」までを必須にする。
  // 大きな地図データの保存で失敗しても登録自体は失敗扱いにしない（未送信が残ることが最優先）。
  async function saveQueueDurable(newOp) {
    await ensureReady();
    await kset('seq', S.seq);                       // 採番を先に残す（番号の重なり・上書き防止）
    if (newOp && newOp.id != null && !persistedIds.has(newOp.id)) {
      await kset('q:' + newOp.id, newOp);
      persistedIds.add(newOp.id);
    }
    for (const op of S.queue) {
      if (op && op.id != null && !persistedIds.has(op.id)) { await kset('q:' + op.id, op); persistedIds.add(op.id); }
    }
    await kset('queueIds', S.queue.map(o => o.id).concat(missingIds));
    if (newOp && newOp.id != null) {
      const back = await kget('q:' + newOp.id);     // 読み戻して確認できなければ登録を進めない
      const ids = await kget('queueIds');
      if (!back || back.id !== newOp.id || !Array.isArray(ids) || ids.indexOf(newOp.id) < 0) {
        const x = new Error('端末への保存を確認できませんでした。この画面を閉じず、もう一度「登録」を押してください。ブラウザの「Webサイトデータ」は消さないでください');
        x.saveFail = true; throw x;
      }
      await backupPut(newOp);                        // 別保存先への控え（失敗しても登録は止めない）
    }
    badge();
  }
  let dataSaveTimer = null;
  function saveDataLater() {                         // 地図データの保存は登録を待たせない（失敗しても未送信は残る）
    if (dataSaveTimer) return;
    dataSaveTimer = setTimeout(() => {
      dataSaveTimer = null;
      (async () => {
        try { await kset('tmap', S.tmap, []); } catch (e) {}
        try { await kset('me', S.me || '', []); } catch (e) {}
        if (S.data) { try { await kset('data', S.data, []); } catch (e) {} }
        try { await kset('lastDelete', S.lastDelete || null, []); } catch (e) {}
      })();
    }, 300);
  }
  async function saveAll(quick) {
    const W = quick ? [] : undefined;   // 送信の最後は長く待たず、だめなら進捗保存に任せる
    await ensureReady();   // まだ読めていなければ、ここで読み直してから保存する（未送信分を上書きで消さないため）
    // 未送信分（queue）と採番の対応（tmap）を先に保存する。送信の途中で止まっても、
    // 送れた分が二重に送られないよう「どこまで送れたか」を先に端末へ残すため
    // v20.69：未送信分は新しく増えた1件だけを書き、一覧（小さい）を更新する。全体は書き直さない
    for (const op of S.queue) {
      if (op && op.id != null && !persistedIds.has(op.id)) { await kset('q:' + op.id, op, W); persistedIds.add(op.id); }
    }
    await kset('queueIds', S.queue.map(o => o.id).concat(missingIds), W);
    const alive = new Set(S.queue.map(o => o.id));
    for (const id of Array.from(persistedIds)) {
      if (!alive.has(id)) { try { await kdel('q:' + id, W); } catch (e) {} persistedIds.delete(id); }
    }
    try { await kdel('queue', W); } catch (e) {}   // 旧形式の大きな記録は残さない（中身は1件ずつへ移し替え済み）
    await kset('tmap', S.tmap, W); await kset('seq', S.seq, W); await kset('me', S.me || '', W);
    if (S.data) await kset('data', S.data, W);   // 読めなかった地図データは上書きしない（端末の控えを消さないため）
    await kset('lastDelete', S.lastDelete || null, W);
    // v20.70：送信済みの控え（syncDone）は消さずに残す。一覧に載っていない未送信を
    // 救出するとき、送信済みの分まで戻して二重送信しないための目印になる
    // （番号だけの小さな記録。増えすぎたら古い分から落とす）
    if (S.syncDone.length > 2000) S.syncDone = S.syncDone.slice(-1000);
    try { await kset('syncDone', { at: new Date().toISOString(), ids: S.syncDone, tmap: S.tmap, seq: S.seq }, W); } catch (e) {}
    try { await kdel('queueBackup', W); } catch (e) {}
    badge();
  }

  // 送信の進み具合だけを小さく保存する（写真入りの未送信分や地図データ全体は書き直さない）。
  // 途中でページが閉じても、送れた分は次回読み込み時に未送信分から外れるので二重送信にならない。
  // 保存に失敗しても送信は止めない（サーバーへ届いた分を優先し、次回また保存を試みる）
  async function saveProgress() {
    try { await kset('syncDone', { at: new Date().toISOString(), ids: S.syncDone, tmap: S.tmap, seq: S.seq }, []); return true; }   // 待たずに1回だけ試す
    catch (e) { return false; }
  }

  // ---------- Google（スプレッドシート側のウェブアプリ）への通信 ----------
  // ふつうは POST で送って返事を読む。ブラウザの制限で返事が読めないときは、
  // 「POST で送るだけ ＋ 結果は GET（JSONP）で受け取る」方式に自動で切り替える
  function checkUrl() {
    if (!window.API_URL || API_URL.indexOf('https://script.google.com/') !== 0 || /…|\.\.\./.test(API_URL))
      throw new Error('config.js に Google のウェブアプリのURLが正しく入っていません');
  }
  function netErr(e) { const x = new Error('通信できません（電波を確認してください）'); x.net = true; x.detail = e && (e.name + ': ' + e.message); return x; }
  async function apiCors(fn, args) {
    const ac = window.AbortController ? new AbortController() : null;
    const tm = setTimeout(() => ac && ac.abort(), 120000);
    let txt;
    try {
      const res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ fn: fn, args: args || [] }), redirect: 'follow', signal: ac ? ac.signal : undefined });
      txt = await res.text();
    } catch (e) {
      if (e.name === 'AbortError') { const x = new Error('通信がタイムアウトしました（電波の良い所でもう一度）'); x.net = true; x.timeout = true; throw x; }
      throw netErr(e);
    } finally { clearTimeout(tm); }
    let j;
    try { j = JSON.parse(txt); } catch (e) { const x = new Error('Googleから正しい返事がありません（ドライブ版が v19.1 で「新バージョン」デプロイされているか確認）'); x.net = true; x.detail = String(txt).slice(0, 120); throw x; }
    if (!j.ok) throw new Error(j.error);
    return j.r;
  }
  let jn = 0;
  function jsonp(params, ms) {
    return new Promise((ok, ng) => {
      const cb = '__futaCb' + Date.now() + '_' + (++jn);
      const sc = document.createElement('script');
      const tm = setTimeout(() => { done(); ng(netErr({ name: 'Timeout', message: 'JSONP' })); }, ms || 120000);
      function done() { clearTimeout(tm); try { delete window[cb]; } catch (e) { window[cb] = undefined; } sc.remove(); }
      window[cb] = v => { done(); ok(v); };
      sc.onerror = () => { done(); ng(netErr({ name: 'ScriptError', message: 'JSONP' })); };
      const q = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&');
      sc.src = API_URL + '?' + q + '&callback=' + cb + '&_=' + Date.now();
      document.head.appendChild(sc);
    });
  }
  const GET_FNS = { getMapData: 1, getPhotos: 1, ping: 1 };
  async function apiAlt(fn, args) {
    let j;
    if (GET_FNS[fn]) {
      j = await jsonp({ api: 'call', fn: fn, args: JSON.stringify(args || []) });
    } else {
      const rid = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      try {
        await fetch(API_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ fn: fn, args: args || [], rid: rid }) });
      } catch (e) { throw netErr(e); }
      const t0 = Date.now();
      for (;;) {
        const r = await jsonp({ api: 'result', rid: rid }, 30000);
        if (r && r.ready) { j = r.out; break; }
        if (Date.now() - t0 > 120000) throw new Error('Googleから結果が返ってきません（もう一度押してください）');
        await new Promise(w => setTimeout(w, 1500));
      }
    }
    if (!j || !j.ok) throw new Error((j && j.error) || '不明なエラー');
    return j.r;
  }
  function mode() { try { return localStorage.getItem('futaApiMode') || ''; } catch (e) { return ''; } }
  function setMode(m) { try { localStorage.setItem('futaApiMode', m); } catch (e) {} }
  async function api(fn, args) {
    checkUrl();
    if (mode() !== 'alt') {
      try { return await apiCors(fn, args); }
      catch (e) {
        if (!e.net) throw e;
        // v20.69：タイムアウトはサーバー側で処理済みの可能性があるため、別方式で送り直さない
        // （二重登録とサーバー負荷を避け、未送信に残して次回に送る）
        if (e.timeout) throw e;
        S.lastErr = e.detail || e.message;
      }
    }
    try {
      const r = await apiAlt(fn, args);      // 切り替え方式で成功したら、次からはこちらを使う
      setMode('alt');
      return r;
    } catch (e) {
      // v20.73：切り替え方式が使えなくなった端末で取り込みが止まり続けないよう、
      // 読み取りだけはふつうの方式でもう一度試す（送信系は二重登録を避けるため試し直さない）
      if (!GET_FNS[fn] || !e.net || String(e.message || e).indexOf('LOGIN_REQUIRED') >= 0) throw e;
      setMode('');
      return apiCors(fn, args);
    }
  }

  // ---------- 接続テスト（結果を画面に出す） ----------
  async function diagnose() {
    const L = [];
    const add = t => { L.push(t); show(); };
    const show = () => { $('dvDiagT').textContent = L.join('\n'); };
    $('dvDiag').style.display = 'flex';
    L.length = 0;
    try { add('版数：' + (typeof VERSION !== 'undefined' ? VERSION : '不明')); } catch (e) {}
    try { checkUrl(); add('URL：' + API_URL.slice(0, 48) + '…' + API_URL.slice(-12)); } catch (e) { add('× ' + e.message); return; }
    add('電波：' + (navigator.onLine === false ? '圏外' : 'あり') + '　方式：' + (mode() || 'ふつう'));
    try { const r = await jsonp({ api: 'ping' }, 20000); add('○ GET（JSONP）：' + JSON.stringify(r)); }
    catch (e) { add('× GET（JSONP）：' + (e.detail || e.message)); }
    try { const r = await apiCors('ping', []); add('○ POST（ふつう）：' + r); }
    catch (e) { add('× POST（ふつう）：' + (e.detail || e.message)); }
    try { const r = await apiAlt('ping', []); add('○ GET の呼び出し：' + r); }
    catch (e) { add('× GET の呼び出し：' + (e.detail || e.message)); }
    try {
      const rid = 't' + Date.now();
      await fetch(API_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn: 'ping', args: [], rid: rid }) });
      await new Promise(w => setTimeout(w, 800));
      const r = await jsonp({ api: 'result', rid: rid }, 20000);
      add((r && r.ready ? '○' : '×') + ' POST（送るだけ）＋結果：' + JSON.stringify(r).slice(0, 80));
    } catch (e) { add('× POST（送るだけ）：' + (e.detail || e.message)); }
    try { await ensureReady(); add('○ 端末の保存場所：つながっています（未送信 ' + S.queue.length + '件）'); }
    catch (e) { add('× 端末の保存場所：' + e.message); }
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        add('端末の空き目安：使用 ' + Math.round((est.usage || 0) / 1048576) + 'MB ／ 上限 ' + Math.round((est.quota || 0) / 1048576) + 'MB');
      }
    } catch (e) {}
    add('（この画面を写真に撮って送ってください）');
  }

  const ptOf = ms => (S.data && S.data.pts || []).find(p => String(p[0]) === String(ms));
  // v20.75：送信が終わった写真は、端末内の仮の目印（L:<未送信番号>:futa）を
  // サーバー（ドライブ）の写真IDに差し替える。これをしないと、自動送信で
  // 未送信が消えたあと、回転・撮り直しした写真だけ開き直しても表示されず
  // 「一時保存するとアップ画像がなくなる」ように見えた（写真自体はサーバーにある）。
  // あとから撮り直した分（番号が大きい未送信）が残っているときは、そちらを優先する。
  function applySentIds(op, r) {
    if (!op || !r || !r.ids) return;
    const ms = r.mslink || (op.d && op.d.mslink) || op.tmp;
    const p = ptOf(ms) || (op.tmp ? ptOf(op.tmp) : null);
    if (!p) return;
    if (!p[12]) p[12] = {};
    ['fukei', 'futa'].forEach(k => {
      if (!r.ids[k]) return;
      const m = String(p[12][k] || '').match(/^L:(\d+):/);
      if (m && Number(m[1]) > op.id) return;
      p[12][k] = r.ids[k];
    });
    saveDataLater();
    try {   // 自分が送った分は判定用キャッシュにも反映（古い状況で誤判定しない）
      if (typeof guardCache !== 'undefined' && guardCache.map && ms && guardCache.map[String(ms)]) {
        guardCache.map[String(ms)][4] = op.d && op.d.temp ? '一時保存' : ((op.d && op.d.status) || guardCache.map[String(ms)][4]);
      }
    } catch (e) {}
  }
  // v20.76：社内チェック済みを、現場の古い更新で戻さないための判定。
  // チェック済みの地点に現場側の登録・一時保存が来たら止め、送信時にも
  // サーバーの最新がチェック済みなら古い未送信は送らず保留する（未送信自体は消さない）。
  const CHK_DONE_STATUSES = ['完全完了（社内チェック済）', '不明あり（社内チェック済）'];
  const isChkDoneStatus = st => CHK_DONE_STATUSES.indexOf(String(st || '')) >= 0;
  function saveWouldRevertChecked(d) {
    if (!d) return false;
    if (d.temp) {
      const dr = d.draft || {};
      if (dr.hold) return false;   // 最終一時保存（社内）はチェック側の操作
      const st = String(dr.status || '');
      return !(isChkDoneStatus(st) || st.indexOf('要再調査') === 0);
    }
    const st = String(d.status || '');
    return !(isChkDoneStatus(st) || st.indexOf('要再調査') === 0);
  }
  function opMsOf(op) {
    if (!op) return '';
    let ms = op.fn === 'saveSurvey' ? String((op.d && op.d.mslink) || op.tmp || '') : String(op.ms || '');
    if (S.tmap[ms]) ms = S.tmap[ms];
    return ms;
  }
  function opWouldRevertChecked(op, freshStatus) {
    if (!isChkDoneStatus(freshStatus) || !op) return false;
    if (op.fn === 'deletePoint') return false;   // 新規削除は社内判断（確認・取消つき）
    const d = op.d || {};
    const st = op.fn === 'saveSurvey' ? String(d.temp ? ((d.draft || {}).status || '') : (d.status || '')) : '';
    if (st.indexOf('要再調査') === 0) return false;   // 再調査の指示は意図した遷移
    // チェック済みだと知ったうえでの操作（社内の再チェック修正・意図した未調査戻し）だけ通す
    if (String(op.base || '') === String(freshStatus)
        && (op.fn === 'resetSurvey' || isChkDoneStatus(st))) return false;
    return true;
  }
  let guardCache = { at: 0, map: null };
  // 送信前にサーバーの最新状況を見て、チェック済みを戻す未送信を保留する。
  // 取得できないときは送信を止めない（未送信をためない従来動作を優先）。
  async function guardCheckedBeforeSend(force) {
    // 未調査からの初回登録は、社内チェックが先行し得ないため取得を省く（送信を重くしない）
    const targets = S.queue.filter(o => o && o.fn !== 'deletePoint' && !/^仮/.test(opMsOf(o)) && opMsOf(o)
      && !(o.base === '' || String(o.base || '').indexOf('要再調査') === 0));
    if (!targets.length) return 0;
    let map = guardCache.map;
    if (force || !map || Date.now() - guardCache.at > 30000) {
      try {
        const fresh = JSON.parse(await api('getMapData', [TOKEN]));
        map = {};
        (fresh.pts || []).forEach(fp => { map[String(fp[0])] = fp; });
        guardCache = { at: Date.now(), map: map };
      } catch (e) { return 0; }
    }
    let held = 0;
    for (const op of S.queue) {
      const ms = opMsOf(op);
      const fp = ms && map[ms];
      if (!fp) continue;
      if (opWouldRevertChecked(op, fp[4])) {
        if (!op.heldChecked) {
          op.heldChecked = 1; held++;
          try { await kset('q:' + op.id, op, []); } catch (e) {}
          await backupPut(op);
        }
        // 表示はチェック済みの最新に合わせる（保留した未送信の中身はキューに残る）
        const lp = ptOf(ms);
        if (lp) { lp[4] = fp[4]; lp[11] = fp[11] || null; lp[12] = fp[12] || lp[12]; lp[13] = fp[13] || lp[13]; lp[14] = 0; }
      } else if (op.heldChecked && !isChkDoneStatus(fp[4])) {
        delete op.heldChecked;   // 要再調査などに戻っていたら保留を解いて送る
        try { await kset('q:' + op.id, op, []); } catch (e) {}
      }
    }
    if (held) { saveDataLater(); badge(); }
    return held;
  }
  const nowIso = () => new Date().toISOString();
  const copy = o => JSON.parse(JSON.stringify(o));

  // ---------- google.script.run の代わり（端末の中で処理） ----------
  const LOCAL = {
    // v20.60：ログインは端末の保存場所の読み込みを待たない。保存場所につながらなくても
    // ログインでき、未送信分の読み込みは裏で続ける（ログイン画面で行き止まりにしないため）
    async login(id, pw) {
      const r = await api('login', [id, pw]);
      if (r && r.name) {
        S.me = r.name;
        ensureReady().then(() => kset('me', S.me)).catch(() => {});
      }
      return r;
    },
    async logout(token) { try { await api('logout', [token]); } catch (e) {} S.me = ''; try { await saveAll(); } catch (e) {} return true; },

    async getMapData(token) {
      // v20.60：保存場所の読み込みで地図表示まで止めない。30秒待っても読めなければ、
      // 電波があるときはドライブから取り込んで表示する（未送信分の読み込みは裏で続く。
      // 読めていない間は端末の保存分を上書きしない）
      try {
        await Promise.race([ensureReady(),
          new Promise((_, ng) => setTimeout(() => ng(idbErr()), 30000))]);
      } catch (e) {
        if (navigator.onLine === false) throw e;
        const r = await api('getMapData', [token]);
        if (!S.data) { S.data = JSON.parse(r); S.data.pts.forEach(p => { p[0] = String(p[0]); }); }
        return r;
      }
      if (S.data) {
        if (S.me && S.data.me !== S.me) { S.data.me = S.me; }   // 名前だけの差し替えで全体を保存し直さない（名前は別に保存済み）
        return JSON.stringify(S.data);
      }
      // まだ端末にデータがない → 電波があればドライブから取り込む
      if (navigator.onLine === false) throw new Error('この端末にまだ人孔データがありません。電波のある所で開いてください');
      const r = await api('getMapData', [token]);
      S.data = JSON.parse(r);
      S.data.pts.forEach(p => { p[0] = String(p[0]); });
      try { await saveAll(); } catch (e) {}
      return r;
    },

    async saveSurvey(d) {
      await ensureReady();
      if (!S.data) throw new Error('端末に人孔データがありません');
      const id = ++S.seq;
      const op = { id: id, fn: 'saveSurvey', at: nowIso(), d: copy(d) };
      delete op.d.token;
      op.d.surveyedAt = op.at;                          // 実際に調査した日時（あとで更新してもこの日で登録）
      let ms = String(d.mslink || '');
      let p;
      if (d.isNew && !ms) {                             // 端末で新規登録 → 仮番号（更新時に正式なリンクキーになる）
        ms = '仮' + id; op.tmp = ms;
        p = [ms, '', d.newLat, d.newLon, '', '新規', {}, '', '', '', {}, null, {}, {}];
        S.data.pts.push(p);
      } else {
        p = ptOf(ms);
        if (!p) throw new Error('リンクキー ' + ms + ' が端末のデータにありません');
        op.base = p[4] || '';   // v20.76：操作前の状況（送信時のチェック済み判定用）
        if (isChkDoneStatus(p[4]) && saveWouldRevertChecked(d)) {
          throw new Error('この地点は社内チェック済みです。現場の登録・一時保存では戻せません（再調査が必要なときは、調査状況を「要再調査」にして登録してください）');
        }
      }
      const ids = Object.assign({}, p[12] || {});
      ['fukei', 'futa'].forEach(k => { if (d[k]) ids[k] = 'L:' + id + ':' + k; });
      if (d.temp) {
        p[4] = '一時保存'; p[11] = d.draft || {};
      } else {
        const sv = Object.assign({}, d.sv || {});
        sv._date = ''; sv._worker = d.chosain || '';
        sv._lat = d.pos ? String(d.pos.lat) : ((p[13] || {})._lat || '');
        sv._lon = d.pos ? String(d.pos.lon) : ((p[13] || {})._lon || '');
        if (d.isNew || p[5] === '新規') { sv._lat = ''; sv._lon = ''; }
        p[4] = d.status || ''; p[11] = null; p[13] = sv;
      }
      p[12] = ids; p[14] = 1;                          // 14：端末で変更あり（未送信）
      S.queue.push(op);
      await saveQueueDurable(op);   // v20.71：保存を確認してから画面を進める
      saveDataLater();
      scheduleAutoSend();
      return { ok: true, mslink: ms, isNew: !!op.tmp, status: p[4], draft: p[11], ids: ids, sv: p[13] };
    },

    async resetSurvey(ms, token) {
      await ensureReady();
      const p = ptOf(ms);
      const op = { id: ++S.seq, fn: 'resetSurvey', at: nowIso(), ms: String(ms), base: (p && p[4]) || '' };
      S.queue.push(op);
      if (p) { p[4] = ''; p[11] = null; p[12] = {}; p[13] = {}; p[14] = 1; }
      await saveQueueDurable(op);
      saveDataLater();
      scheduleAutoSend();
      return { ok: true };
    },

    // 新規登録した蓋だけを削除する（既存の蓋は削除できない）
    // 間違えたときに戻せるよう、点と取り除いた送信待ちの控えを残し、
    // サーバーへの削除送信は取り消し可能時間（UNDO_HOLD_MS）の間、保留する
    async deletePoint(ms, token) {
      await ensureReady();
      ms = String(ms);
      const p = ptOf(ms);
      if (!p) throw new Error('リンクキー ' + ms + ' が端末のデータにありません');
      if (p[5] !== '新規') throw new Error('新規登録以外の蓋は削除できません');
      // この蓋に関する送信待ち（新規登録そのものの送信待ちも含む）を取り除く（控えに残して取り消しで戻す）
      const removedOps = [];
      S.queue = S.queue.filter(o => {
        let keep = true;
        if (o.fn === 'resetSurvey' || o.fn === 'deletePoint') keep = String(o.ms) !== ms;
        else if (o.fn === 'saveSurvey') keep = String((o.d && o.d.mslink) || '') !== ms && String(o.tmp || '') !== ms;
        if (!keep) removedOps.push(o);
        return keep;
      });
      S.data.pts = S.data.pts.filter(q => String(q[0]) !== ms);
      const snap = { at: Date.now(), ms: ms, p: p, removedOps: removedOps, deleteOpId: null, sent: false };
      if (!/^仮/.test(ms)) {
        // 送信済みの新規登録はサーバー側の行も消してもらう（失敗したとき戻せるよう、点の控えを持たせる）
        const op = { id: ++S.seq, fn: 'deletePoint', at: nowIso(), ms: ms, p: p, holdUntil: Date.now() + UNDO_HOLD_MS };
        S.queue.push(op);
        snap.deleteOpId = op.id;
      }
      S.lastDelete = snap;
      await saveAll();
      scheduleAutoSend();
      return { ok: true, ms: ms, undoMs: UNDO_HOLD_MS - 5000 };
    },

    // 直前の新規削除を取り消す（点・写真・送信待ちを元に戻す）
    async undoDelete(token) {
      await ensureReady();
      const snap = S.lastDelete;
      if (!snap) throw new Error('取り消せる削除がありません');
      const ms = String(snap.ms);
      const stillQueued = snap.deleteOpId != null && S.queue.some(o => o.id === snap.deleteOpId);
      if (snap.sent || (snap.deleteOpId != null && !stillQueued)) {
        // すでにサーバーへ削除が送られている場合は、サーバー側の復元（restorePoint）に頼る。
        // サーバーがまだ対応していないときは、控えを残したままその旨を伝える（勝手に端末だけ戻さない）
        try {
          await api('restorePoint', [ms, snap.p, token]);
        } catch (e) {
          throw new Error('この削除はすでにドライブへ送られているため、端末だけでは戻せません。写真はドライブのゴミ箱に30日残っています（控えは端末に残してあります）');
        }
        if (S.data && !ptOf(ms)) S.data.pts.push(snap.p);
        S.lastDelete = null;
        await saveAll();
        return { ok: true, ms: ms, restored: 'server', pt: snap.p };
      }
      // サーバーへ送る前なら、端末の中で完全に戻せる（削除待ちの取り消しも含む）
      if (snap.deleteOpId != null) S.queue = S.queue.filter(o => o.id !== snap.deleteOpId);
      if (snap.removedOps && snap.removedOps.length) {
        S.queue = S.queue.concat(snap.removedOps).sort((a, b) => a.id - b.id);
      }
      if (S.data && !ptOf(ms)) S.data.pts.push(snap.p);
      S.lastDelete = null;
      await saveAll();
      // 調査履歴に取り消しも残す（サーバー対応後。未対応・電波なしのときは黙って見送る）
      if (token && navigator.onLine !== false) { try { api('logDeleteUndo', [ms, token]).catch(() => {}); } catch (e) {} }
      return { ok: true, ms: ms, restored: 'local', pt: snap.p };
    },

    // ページを開き直した直後でも、取り消し可能時間内なら「取り消す」を出し直すための確認
    async getLastDelete(token) {
      try { await ensureReady(); } catch (e) { return null; }   // v20.60：読めなくても画面表示を止めない
      const snap = S.lastDelete;
      if (!snap || snap.sent) return null;
      const remain = snap.at + UNDO_HOLD_MS - 5000 - Date.now();
      if (remain <= 0) return null;
      return { ms: String(snap.ms), remainMs: remain };
    },

    // 写真：端末で撮ったもの（L:…）は端末から、ドライブのものは電波があれば取り寄せる
    async getPhotos(ids, token) {
      try { await ensureReady(); } catch (e) {}   // v20.60：読めなくてもドライブ側の写真は出す
      const out = {}, remote = {}, stale = [];
      Object.keys(ids || {}).forEach(k => {
        const v = String(ids[k] || '');
        const m = v.match(/^L:(\d+):(\w+)$/);
        if (m) {
          const op = S.queue.find(o => o.id === Number(m[1]));
          if (op && op.d && op.d[m[2]]) out[k] = op.d[m[2]];
          else stale.push(k);   // 送信済みで未送信が消えた分（v20.75より前の回転・撮り直し）
        }
        else if (v) remote[k] = v;
      });
      if (stale.length && navigator.onLine !== false && token) {
        // v20.75：仮の目印のまま残った写真は、サーバーの最新からドライブのIDを取り直して表示する
        // （写真自体はサーバーにある。端末の目印も直して、次からはそのまま出るようにする）
        try {
          const fresh = JSON.parse(await api('getMapData', [token]));
          stale.forEach(k => {
            const lp = (S.data && S.data.pts || []).find(p => p[12] && String(p[12][k]) === String(ids[k]));
            const fp = lp && (fresh.pts || []).find(p => String(p[0]) === String(lp[0]));
            if (fp && fp[12] && fp[12][k]) { lp[12][k] = fp[12][k]; remote[k] = fp[12][k]; }
          });
          saveDataLater();
        } catch (e) {}
      }
      if (Object.keys(remote).length && navigator.onLine !== false) {
        try { Object.assign(out, await api('getPhotos', [remote, token])); } catch (e) {}
      }
      return out;
    },

    // 黒い点（17000台帳）をマスターに登録する：正式な行を作るのはサーバー側なので、電波のあるときに直接呼ぶ
    async adoptLedgerPoint(d) {
      await ensureReady();
      const r = await api('adoptLedgerPoint', [d]);
      if (r && r.pt && S.data) {   // 端末のデータにも入れておく（次に開いたときも残るように）
        const np = r.pt; np[0] = String(np[0]);
        const i = S.data.pts.findIndex(q => String(q[0]) === String(np[0]));
        if (i >= 0) S.data.pts[i] = np; else S.data.pts.push(np);
        await saveAll();
      }
      return r;
    },

    // 新規登録を黒い点（17000台帳）へ置き換える：移行そのものはサーバー側で行うので、電波のあるときに直接呼ぶ
    // （端末にだけある新規登録や、まだ送っていない変更があるときは、先に「ドライブに更新」してもらう）
    async replaceWithLedger(d) {
      await ensureReady();
      if (!S.data) throw new Error('端末に人孔データがありません');
      let ms = String((d && d.newMs) || '');
      if (S.tmap[ms]) ms = S.tmap[ms];
      if (/^仮/.test(ms)) throw new Error('この新規登録はまだドライブに送られていません。先に「ドライブに更新」を押してから置き換えてください');
      const pending = S.queue.some(o => {
        if (o.fn === 'saveSurvey') return String((o.d && o.d.mslink) || '') === ms || String(o.tmp || '') === ms;
        if (o.fn === 'resetSurvey' || o.fn === 'deletePoint') return String(o.ms) === ms;
        return false;
      });
      if (pending) throw new Error('この新規登録には、まだドライブに送っていない変更があります。先に「ドライブに更新」を押してから置き換えてください');
      const r = await api('replaceWithLedger', [Object.assign({}, d, { newMs: ms })]);
      if (r && r.pt) {   // 端末のデータも合わせる（置き換え元の新規登録を消し、正式な行を入れる）
        const np = r.pt; np[0] = String(np[0]);
        S.data.pts = S.data.pts.filter(q => String(q[0]) !== ms);
        const i = S.data.pts.findIndex(q => String(q[0]) === String(np[0]));
        if (i >= 0) S.data.pts[i] = np; else S.data.pts.push(np);
        await saveAll();
      }
      return r;
    },
  };

  function runner() {
    let ok = () => {}, ng = () => {};
    const r = new Proxy({}, {
      get(_, name) {
        if (name === 'withSuccessHandler') return f => { ok = f; return r; };
        if (name === 'withFailureHandler') return f => { ng = f; return r; };
        if (name === 'withUserObject') return () => r;
        return function () {
          const args = arguments;
          Promise.resolve().then(() => {
            if (!LOCAL[name]) throw new Error('端末版では使えません：' + String(name));
            return LOCAL[name].apply(null, args);
          }).then(v => ok(v), e => ng(e instanceof Error ? e : new Error(String(e))));
        };
      },
    });
    return r;
  }
  window.google = { script: {
    get run() { return runner(); },
    url: { getLocation(cb) { const prm = {}; new URLSearchParams(location.search).forEach((v, k) => { prm[k] = v; }); cb({ parameter: prm }); } },
  } };


  // v20.71：登録のたびに自動送信（未送信をためないのが一番の消失対策）。
  // 画面の再読み込みはせず、裏で1件ずつ送る。失敗したら端末に残し、未送信件数を常時表示する。
  let autoTimer = null, autoSending = false;
  // v20.72：自動送信と手動「ドライブに更新」が同時に走ると、同じ1件を二重に送り、
  // 先頭を消す処理で次の未送信まで消してしまう恐れがあるため、送信は常に1つだけにする。
  function removeOp(op) { const ix = S.queue.indexOf(op); if (ix >= 0) S.queue.splice(ix, 1); }
  function scheduleAutoSend(delay) {
    if (autoTimer) return;
    autoTimer = setTimeout(() => { autoTimer = null; autoSend(); }, delay == null ? 1200 : delay);
  }
  async function autoSend() {
    if (autoSending || S.syncing) return;
    // 読み込みを待つ前に送信中にする（その間に手動送信が始まって重ならないように）
    autoSending = true; S.syncing = true; badge();
    const stopAuto = () => { autoSending = false; S.syncing = false; badge(); };
    if (navigator.onLine === false) { stopAuto(); return; }
    if (typeof TOKEN === 'undefined' || !TOKEN) { stopAuto(); return; }
    try { await ensureReady(); } catch (e) { stopAuto(); return; }
    if (!S.queue.length) { stopAuto(); return; }
    let sent = 0;
    try {
      const heldN = await guardCheckedBeforeSend(false);
      if (heldN) { try { msg('社内チェック済みの地点への古い更新 ' + heldN + '件は、チェック済みを戻さないよう保留しました（未送信に残っています）', 6000); } catch (e) {} }
      while (S.queue.some(o => !o.heldChecked)) {
        const op = S.queue.find(o => !o.heldChecked);
        if (op.fn === 'deletePoint' && op.holdUntil && Date.now() < op.holdUntil) break;   // 取り消し待ちは送らない
        try {
          if (op.fn === 'saveSurvey') {
            const d = Object.assign({}, op.d, { token: TOKEN });
            if (S.tmap[d.mslink]) d.mslink = S.tmap[d.mslink];
            let tmpKey = op.tmp || null;
            if (op.tmp && S.tmap[op.tmp]) { d.isNew = false; d.mslink = S.tmap[op.tmp]; }
            if (/^仮/.test(String(d.mslink))) {
              const lp = ptOf(d.mslink);
              if (!d.temp && lp && lp[5] === '新規') { tmpKey = String(d.mslink); d.isNew = true; d.mslink = ''; }
              else break;   // 正式番号が分かるまで待つ（手動の「ドライブに更新」で扱う）
            }
            const r = await api('saveSurvey', [d]);
            if (tmpKey) S.tmap[tmpKey] = String(r.mslink);
            applySentIds(op, r);   // v20.75：回転・撮り直しした写真の目印をドライブのIDへ差し替える
          } else if (op.fn === 'resetSurvey') {
            const ms = S.tmap[op.ms] || op.ms;
            if (!/^仮/.test(ms)) await api('resetSurvey', [ms, TOKEN]);
          } else if (op.fn === 'deletePoint') {
            const ms = S.tmap[op.ms] || op.ms;
            if (!/^仮/.test(ms)) {
              await api('deletePoint', [ms, TOKEN]);
              if (S.lastDelete && S.lastDelete.deleteOpId === op.id) S.lastDelete.sent = true;
            }
          } else break;
        } catch (e) {
          break;   // 通信・サーバーエラー時は端末に残して次回に送る（二重送信を避ける）
        }
        removeOp(op); sent++; S.syncDone.push(op.id);
        if (op.d) op.d = null;
        try { await kdel('q:' + op.id, []); persistedIds.delete(op.id); } catch (e) {}
        await backupDel(op.id);   // サーバー到着を確認できたので控えは消す
        await saveProgress();
        try { await kset('queueIds', S.queue.map(o => o.id).concat(missingIds), []); } catch (e) {}
        badge();
        await new Promise(w => setTimeout(w, 20));
      }
    } finally {
      autoSending = false; S.syncing = false; badge();
      if (sent) { try { msg('自動送信しました（' + sent + '件）。未送信 ' + S.queue.length + '件', 2500); } catch (e) {} }
      if (S.queue.some(o => !o.heldChecked) && navigator.onLine !== false) scheduleAutoSend(60000);   // 残りは1分後にまた試す（保留分は手動更新で再判定）
    }
  }

  // ---------- 「ドライブに更新」 ----------
  async function sync(autoRetry) {   // autoRetry：接続切れで自動再開した回数（ボタンから押したときは未指定）
    if (autoSending) {   // 自動送信中は終わるまで待ってから手動送信する（同時送信で未送信を消さない）
      msg('自動送信中です。終わってから更新します…');
      while (autoSending) await new Promise(w => setTimeout(w, 200));
    }
    if (S.syncing) return;
    S.syncing = true; badge();   // 読み込みを待つ前に送信中にする（連打で二重に走らせない）
    if (typeof cur !== 'undefined' && cur) { S.syncing = false; badge(); msg('入力中は更新できません（登録か一時保存をしてから）', 2500); return; }
    if (navigator.onLine === false) { S.syncing = false; badge(); msg('電波がありません。電波のある所で押してください', 2500); return; }
    if (!TOKEN) { S.syncing = false; badge(); showLogin('ドライブに送るには、ログインしてください'); return; }
    msg('未送信分を読み込んでいます…そのままお待ちください');
    try { await ensureReady(); }
    catch (e) { S.syncing = false; badge(); msg(e.message, 8000); return; }   // 保存場所につながらないときは、やり方を出して止まる（未送信分は端末に残っている）
    const total = S.queue.length;
    const localBefore = S.data;   // 取り込み直しで端末の変更が消えないよう、取り込み前の状態を覚えておく
    try { await kdel('queueBackup'); } catch (e) {}   // 旧版の複製を消して空きを作る（複製は容量圧迫の原因になるため作らない）
    let done = 0;
    const deferred = [];   // 取り消し可能時間内の新規削除（今回は送らず、次回の更新で送る）
    const failed = [];        // エラーでスキップした分（端末に残して次回また送る）
    const failedWhy = [];
    let netStreak = 0;        // v20.69：通信エラーの連続回数。続くときは早めに止めて残りを端末に残す
    let stoppedNet = false;   // （全件を順に試して何十分も固まったように見えるのを防ぐ）
    let heldCheckedN = 0;
    try {
      heldCheckedN = await guardCheckedBeforeSend(true);
      while (S.queue.some(o => !o.heldChecked)) {
        const op = S.queue.find(o => !o.heldChecked);
        if (op.fn === 'deletePoint' && op.holdUntil && Date.now() < op.holdUntil) {
          removeOp(op); deferred.push(op); continue;   // 取り消せる間はサーバーへ送らない
        }
        msg('ドライブに送信中… ' + (done + failed.length + deferred.length + 1) + '／' + total + '（画面を閉じないでください）');
        // v20.69：上書きで済む登録・戻す操作だけ、通信エラー時に1回だけ間を置いて送り直す
        // （新規登録・削除は二重登録を避けるため送り直さず、未送信に残す）
        const retryable = op.fn === 'resetSurvey' || (op.fn === 'saveSurvey' && !op.tmp && !(op.d && op.d.isNew));
        for (let attempt = 0; ; attempt++) {
        try {
          if (op.fn === 'saveSurvey') {
            const d = Object.assign({}, op.d, { token: TOKEN });
            if (S.tmap[d.mslink]) d.mslink = S.tmap[d.mslink];
            if (op.tmp && S.tmap[op.tmp]) { d.isNew = false; d.mslink = S.tmap[op.tmp]; }   // 途中で止まったときの続き
            let tmpKey = op.tmp || null;
            if (/^仮/.test(String(d.mslink))) {
              const lp = ptOf(d.mslink);
              if (!d.temp && lp && lp[5] === '新規') {
                // 端末で作った新規の人孔が仮番号のまま送られようとした場合は、新規登録として送り直して正式なリンクキーを採番してもらう
                tmpKey = String(d.mslink); d.isNew = true; d.mslink = '';
              } else {
                throw new Error('仮番号 ' + d.mslink + ' の正式なリンクキーが分かりません');
              }
            }
            const r = await api('saveSurvey', [d]);
            if (tmpKey) S.tmap[tmpKey] = String(r.mslink);
            applySentIds(op, r);   // v20.75：回転・撮り直しした写真の目印をドライブのIDへ差し替える
          } else if (op.fn === 'resetSurvey') {
            const ms = S.tmap[op.ms] || op.ms;
            if (!/^仮/.test(ms)) await api('resetSurvey', [ms, TOKEN]);
          } else if (op.fn === 'deletePoint') {
            const ms = S.tmap[op.ms] || op.ms;
            if (!/^仮/.test(ms)) {
              try {
                await api('deletePoint', [ms, TOKEN]);
                if (S.lastDelete && S.lastDelete.deleteOpId === op.id) S.lastDelete.sent = true;   // 送ったら取り消しはサーバー復元頼みになる
              }
              catch (e) {
                const m = String(e.message || e);
                if (m.indexOf('不明な呼び出し') >= 0) {
                  // サーバーがまだ削除に対応していない：点を元に戻し、この送信待ちは使い切る
                  if (op.p && S.data && !ptOf(op.ms)) S.data.pts.push(op.p);
                  op.dead = true;
                  throw new Error('サーバーがまだ削除に対応していません（点は元に戻しました）');
                }
                throw e;
              }
            }
          }
          removeOp(op); done++; S.syncDone.push(op.id); netStreak = 0;
          if (op.d) op.d = null;   // 送れた分の写真をメモリから手放す
          try { await kdel('q:' + op.id, []); persistedIds.delete(op.id); } catch (e) {}
          await backupDel(op.id);
          break;
        } catch (e) {
          if (retryable && attempt === 0 && (e.net || e.timeout) && !idbLost(e)
              && String(e.message || e).indexOf('LOGIN_REQUIRED') < 0) {
            await new Promise(w => setTimeout(w, 2000));
            continue;
          }
          const m = String(e.message || e);
          if (m.indexOf('LOGIN_REQUIRED') >= 0) throw e;   // ログイン切れは全体を止める
          if (idbLost(e)) throw e;   // 端末の保存場所との接続切れは、スキップ扱いにせず全体でつなぎ直して続きから送る
          removeOp(op);
          failed.push(op);
          failedWhy.push((op.tmp || (op.d && op.d.mslink) || op.ms || '不明') + '：' + (/[ぁ-んァ-ヶ一-龠]/.test(m) ? m : '通信またはサーバーでエラー'));
          if (e.net || e.timeout) netStreak++; else netStreak = 0;
          break;
        }
        }
        // 1件ごとに全体を保存し直すと接続が切れるため、小さな進捗だけ保存する。失敗しても送信は続ける
        await saveProgress();
        badge();
        await new Promise(w => setTimeout(w, 20));   // 画面表示とメモリ回収に少し譲る（件数が多くても固まらない）
        if (netStreak >= 3 && S.queue.some(o => !o.heldChecked)) { stoppedNet = true; break; }   // 通信が続けて失敗したら止めて、残りは次回に送る
      }
      // スキップした分は端末に残す（キューの先頭に戻す。次回の更新でまた送る）
      if (deferred.length) S.queue = deferred.concat(S.queue);
      if (failed.length) S.queue = failed.filter(o => !o.dead).concat(S.queue);
      try { await saveAll(true); } catch (e) { await saveProgress(); }
      if (failed.length) {
        // スキップ分があるときは取り込み直しをしない（端末の表示が消えないように）
        S.syncing = false; badge();
        load();
        msg('ドライブに更新しました（' + done + '件）。' + failed.length + '件はエラーでスキップしました（' + failedWhy.join('／') + '）。' + (stoppedNet ? '通信が続けて失敗したため途中で止めました（未送信は合計' + S.queue.length + '件）。' : '') + '残りは端末に残っています。電波の良い所でもう一度「ドライブに更新」を押すと続きから送ります', 8000);
        return;
      }
      msg('最新の状況をドライブから取り込み中…');
      let r;
      try { r = await api('getMapData', [TOKEN]); }
      catch (e) {
        // v20.73：ログイン期限切れ（12時間）を「電波」のせいにせず、ログイン画面を出す
        if (String(e.message || e).indexOf('LOGIN_REQUIRED') >= 0) {
          S.syncing = false; badge();
          TOKEN = ''; try { localStorage.removeItem('futaToken'); } catch (x) {}
          msg('', 1);
          showLogin('ログインの期限が切れました。ログイン後にもう一度「ドライブに更新」を押してください');
          return;
        }
        // 通信の失敗は少し待ってもう一度だけ取り込む
        if (e.net && !e.timeout) {
          await new Promise(w => setTimeout(w, 2000));
          try { r = await api('getMapData', [TOKEN]); } catch (e2) { e = e2; }
        }
        if (!r) {
          S.syncing = false; badge();
          const why = String(e.message || e);
          msg((done ? 'ドライブに更新しました（' + done + '件）。最新の状況の取り込みだけ失敗しました。' : '最新の状況を取り込めませんでした。')
            + (/[ぁ-んァ-ヶ一-龠]/.test(why) ? why : '電波を確認してもう一度押してください'), 8000);
          return;
        }
      }
      const fresh = JSON.parse(r);
      fresh.pts.forEach(p => { p[0] = String(p[0]); });
      // 削除待ち（取り消し保留中を含む）の点は、サーバーにまだ残っていても表示に戻さない
      const delSet = new Set(S.queue.filter(o => o.fn === 'deletePoint').map(o => String(S.tmap[o.ms] || o.ms)));
      if (delSet.size) fresh.pts = fresh.pts.filter(p => !delSet.has(String(p[0])));
      // 端末にだけ残っている変更（サーバーに届いていない分）があれば、取り込みで消さずに保持して送り直す
      let kept = 0;
      if (localBefore && localBefore.pts) {
        const fmap = {};
        fresh.pts.forEach(p => { fmap[String(p[0])] = p; });
        localBefore.pts.forEach(lp => {
          if (!lp[14]) return;
          const ms = String(lp[0]);
          if (/^仮/.test(ms) && S.tmap[ms]) return;   // 採番済みの新規分はサーバー側にある
          const fp = fmap[ms];
          // v20.76：サーバーが社内チェック済みなら、古い端末分で戻さない（チェック済みが正）
          if (fp && isChkDoneStatus(fp[4]) && lp[4] !== fp[4]) return;
          // サーバーに届いているかの判定は、状態と「下書き・調査データがあるか」だけで見る（細かい表記の違いで送り直しを繰り返さない）
          const same = !!fp && String(fp[4] || '') === String(lp[4] || '') && (!lp[11] || !!fp[11]) && (!(lp[13] && Object.keys(lp[13]).length) || !!(fp[13] && Object.keys(fp[13]).length));
          if (same) return;
          if (fp) { fp[4] = lp[4]; fp[11] = lp[11]; fp[13] = lp[13]; fp[14] = 1; }
          else fresh.pts.push(lp);
          if (lp[4] === '一時保存' && lp[11]) {
            S.queue.push({ id: ++S.seq, fn: 'saveSurvey', at: new Date().toISOString(), d: { mslink: ms, temp: true, draft: lp[11], chosain: lp[11].chosain || '', status: lp[11].status || '' } });
          } else if (lp[4]) {
            const sv = Object.assign({}, lp[13] || {}); const wk = sv._worker || ''; delete sv._worker; delete sv._date;
            const pos = (sv._lat && sv._lon) ? { lat: sv._lat, lon: sv._lon } : null; delete sv._lat; delete sv._lon;
            S.queue.push({ id: ++S.seq, fn: 'saveSurvey', at: new Date().toISOString(), d: { mslink: ms, sv: sv, status: lp[4], chosain: wk, pos: pos } });
          }
          kept++;
        });
      }
      S.data = fresh;
      S.tmap = {};
      try { await saveAll(true); } catch (e) { await saveProgress(); }   // 送信済み分は進捗に残っているので、保存失敗でも二重送信にならない
      S.syncing = false; badge();
      load();
      const heldNow = S.queue.filter(o => o.heldChecked).length;
      setTimeout(() => msg((done ? 'ドライブに更新しました（' + done + '件）' : '最新の状況を取り込みました') + (deferred.length ? '。新規削除' + deferred.length + '件は取り消し待ちのため、次回の「ドライブに更新」で送ります' : '') + (kept ? '。端末に残っていた' + kept + '件は保持しました（未送信にあります。もう一度「ドライブに更新」を押すと送ります）' : '') + (heldNow ? '。社内チェック済みを戻さないよう保留中の更新が' + heldNow + '件あります（未送信に残っています）' : ''), (kept || deferred.length || heldNow) ? 7000 : 3000), 400);
    } catch (e) {
      // ログイン切れなどで全体が止まったとき：スキップ分をキューに戻してから終わる
      if (deferred.length) S.queue = deferred.concat(S.queue);
      if (failed.length) { S.queue = failed.filter(o => !o.dead).concat(S.queue); try { await saveAll(); } catch (x) {} }
      S.syncing = false; badge();
      const m = String(e.message || e);
      if (m.indexOf('LOGIN_REQUIRED') >= 0) {
        TOKEN = ''; try { localStorage.removeItem('futaToken'); } catch (x) {}
        msg('', 1);
        showLogin('ログインの期限が切れました。ログイン後にもう一度「ドライブに更新」を押してください');
        return;
      }
      const rest = S.queue.length;
      if (idbLost(e) && (autoRetry || 0) < 3 && rest) {
        // 端末の保存場所との接続が切れただけなら、ページを開き直さなくても
        // つなぎ直して、未送信分の続きから自動で送り直す（送れた分はキューから消えているので二重にならない）
        resetDb();
        msg('端末の保存場所との接続が切れました。つなぎ直して続きを送ります…（' + done + '／' + total + '件 送信済み。残り' + rest + '件）', 5000);
        await new Promise(w => setTimeout(w, 1500));
        return sync((autoRetry || 0) + 1);
      }
      // 英語の生エラー文はそのまま出さず、日本語で何件送れて何件残っているか分かるようにする
      const jp = idbLost(e)
        ? '端末の保存場所につながりませんでした。このページのタブを全部閉じて開き直してから、もう一度「ドライブに更新」を押してください。ブラウザの「Webサイトデータ」は消さないでください（未送信データが消えてしまいます）'
        : (/[ぁ-んァ-ヶ一-龠]/.test(m) ? m : '通信またはサーバーでエラーになりました。電波を確認して、もう一度「ドライブに更新」を押してください');
      msg('途中で止まりました（' + done + '／' + total + '件 送信済み。残り' + rest + '件は端末に残っています）。' + jp, 8000);
    }
  }

  // 未送信分をファイルに書き出す（救出用）。端末の保存場所が読めるうちに控えを残せる
  async function exportQueue() {
    try { await ensureReady(); } catch (e) { msg(e.message, 8000); return; }
    if (!S.queue.length) { msg('未送信はありません', 2500); return; }
    const blob = new Blob([JSON.stringify({ at: new Date().toISOString(), queue: S.queue, tmap: S.tmap, seq: S.seq })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'futa-misoushin-' + S.queue.length + 'ken.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    msg('未送信 ' + S.queue.length + '件を書き出しました', 4000);
  }

  // ---------- 地図（背景）を端末に保存 ----------
  function tileList(tmpl, b, z0, z1) {
    const out = [];
    for (let z = z0; z <= z1; z++) {
      const n = Math.pow(2, z);
      const x0 = Math.floor((b.getWest() + 180) / 360 * n), x1 = Math.floor((b.getEast() + 180) / 360 * n);
      const ty = lat => Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n);
      const y0 = ty(b.getNorth()), y1 = ty(b.getSouth());
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(tmpl.replace('{z}', z).replace('{x}', x).replace('{y}', y));
    }
    return out;
  }
  async function saveTiles() {
    if (navigator.onLine === false) { msg('電波がありません', 2000); return; }
    if (!window.caches) { msg('この端末では地図を保存できません', 2500); return; }
    let lyr = null;
    map.eachLayer(l => { if (l._url && /cyberjapandata/.test(l._url)) lyr = l; });
    if (!lyr) {
      if (!confirm('地図を保存できるのは「地理院」の地図です。\n「地理院 淡色地図」に切り替えて保存しますか？')) return;
      map.eachLayer(l => { if (l._url && /openstreetmap/.test(l._url)) map.removeLayer(l); });
      base['地理院 淡色地図'].addTo(map); lyr = base['地理院 淡色地図'];
    }
    const z = map.getZoom();
    if (z < 13) { msg('もう少し拡大して（調査する範囲を画面に出して）から押してください', 3000); return; }
    const urls = tileList(lyr._url.replace('{s}', 'a'), map.getBounds().pad(0.1), Math.max(13, z - 2), 18);
    const mb = Math.round(urls.length * (/seamlessphoto/.test(lyr._url) ? 0.035 : 0.012));
    if (urls.length > 6000) { msg('範囲が広すぎます（' + urls.length + '枚）。もう少し拡大してから押してください', 3500); return; }
    if (!confirm('今の画面の範囲の地図（' + urls.length + '枚・約' + mb + 'MB）をこの端末に保存します。\nWi-Fiなど電波の良い所で行ってください。よろしいですか？')) return;
    const c = await caches.open('futa-tiles');
    let i = 0, ok = 0;
    async function worker() {
      while (i < urls.length) {
        const u = urls[i++];
        try {
          if (await c.match(u)) { ok++; continue; }
          let res;
          try { res = await fetch(u, { mode: 'cors' }); } catch (e) { res = await fetch(u, { mode: 'no-cors' }); }
          if (res.ok || res.type === 'opaque') { await c.put(u, res); ok++; }
        } catch (e) {}
        if (i % 25 === 0) msg('地図を保存中… ' + i + '／' + urls.length);
      }
    }
    await Promise.all([1, 2, 3, 4, 5, 6].map(worker));
    msg('地図を保存しました（' + ok + '／' + urls.length + '枚）。電波がなくてもこの範囲は表示されます', 3500);
  }

  // ---------- 画面に「端末版」の操作ボタンを追加 ----------
  function badge() {
    const b = document.getElementById('dvBox'); if (!b) return;
    const n = S.queue.length + missingIds.length;   // v20.70：中身が読めなかった分も未送信として数える（消えたように見せない）
    document.getElementById('dvCount').textContent = (S.syncing || autoSending) ? '送信中…' : (n ? '未送信 ' + n + '件' : '未送信なし');
    document.getElementById('dvCount').style.color = n ? '#c62828' : '#2e7d32';
    document.getElementById('dvCount').style.fontWeight = n ? 'bold' : 'normal';
    document.getElementById('dvNet').textContent = navigator.onLine === false ? '圏外' : '電波あり';
    document.getElementById('dvNet').style.background = navigator.onLine === false ? '#9e9e9e' : '#1e88e5';
  }
  function addUi() {
    const css = document.createElement('style');
    css.textContent =
      // v20261210b：パネルを右下から右上（上部バーの下）へ移動。右下のレイヤー選択コントロールと重ならないようにするため
      // v20261210c：パネルを一回り小さくした（後藤さん指示「表示ボックスももう一回り小さく」）。フォント・余白・ボタンの高さを一段詰めた。位置（右上）・中身は不変
      '#dvBox{position:absolute;top:64px;right:10px;max-width:46vw;z-index:1000;background:rgba(255,255,255,.95);padding:6px 8px;border-radius:7px;' +
      'box-shadow:0 1px 4px rgba(0,0,0,.3);font-size:12px;text-align:right;line-height:1.4}' +
      '#dvBox button{display:block;width:100%;margin-top:5px;padding:7px 8px;border:0;border-radius:6px;font-size:13px}' +
      '#dvSync{background:#e65100;color:#fff;font-weight:bold}#dvTiles{background:#eceff1;color:#1f4e78}' +
      '#dvNet{display:inline-block;color:#fff;border-radius:4px;padding:0 5px;margin-right:5px;font-size:11px}' +
      '@media (min-width:700px){#dvBox{bottom:auto;top:74px;max-width:none;font-size:13px}#dvBox button{font-size:14px}}';
    document.head.appendChild(css);
    const box = document.createElement('div');
    box.id = 'dvBox';
    box.innerHTML = '<div><b style="color:#e65100">端末版</b>　<span id="dvNet"></span><span id="dvCount"></span></div>' +
      '<button id="dvSync" type="button">⇅ ドライブに更新</button>' +
      '<button id="dvTiles" type="button">🗺 この範囲の地図を保存</button>' +
      '<a href="#" id="dvExport" style="display:block;margin-top:5px;font-size:11px;color:#1f4e78">未送信を書き出す（救出用）</a>' +
      '<a href="#" id="dvTest" style="display:block;margin-top:5px;font-size:11px;color:#1f4e78">接続テスト</a>';
    document.body.appendChild(box);
    const dg = document.createElement('div');
    dg.id = 'dvDiag';
    dg.style.cssText = 'position:fixed;inset:0;z-index:6000;background:rgba(0,0,0,.5);display:none;align-items:center;justify-content:center';
    dg.innerHTML = '<div style="background:#fff;border-radius:12px;padding:16px;width:min(560px,92vw)"><b style="font-size:17px">接続テスト</b>' +
      '<pre id="dvDiagT" style="white-space:pre-wrap;font-size:13px;line-height:1.6;max-height:60vh;overflow:auto;margin:10px 0"></pre>' +
      '<button type="button" onclick="document.getElementById(\'dvDiag\').style.display=\'none\'" style="width:100%;padding:12px;font-size:16px;border:0;border-radius:8px;background:#1f4e78;color:#fff">閉じる</button></div>';
    document.body.appendChild(dg);
    const lb = document.querySelector('#login .lbox');
    if (lb) {
      const t = document.createElement('a');
      t.href = '#'; t.textContent = '接続テスト（つながらないとき）';
      t.style.cssText = 'display:block;text-align:center;margin-top:12px;font-size:14px;color:#1f4e78';
      t.onclick = ev => { ev.preventDefault(); diagnose(); };
      lb.appendChild(t);
    }
    document.getElementById('dvSync').onclick = sync;
    document.getElementById('dvTiles').onclick = saveTiles;
    document.getElementById('dvTest').onclick = ev => { ev.preventDefault(); diagnose(); };
    document.getElementById('dvExport').onclick = ev => { ev.preventDefault(); exportQueue(); };
    window.addEventListener('online', () => { badge(); scheduleAutoSend(500); });   // v20.71：電波が戻ったら自動送信
    window.addEventListener('offline', badge);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleAutoSend(500); });
    setInterval(() => { if (S.queue.length) scheduleAutoSend(0); }, 60000);
    window.addEventListener('beforeunload', e => {
      if (S.queue.length) { e.preventDefault(); e.returnValue = '未送信が' + S.queue.length + '件あります'; }
    });
    S.ready.then(badge);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addUi); else addUi();

  // ---------- オフラインでも開けるようにする ----------
  if ('serviceWorker' in navigator) {
    // v20.60：古い版がキャッシュに残らないよう、更新確認を毎回取りに行く
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        .then(r => { try { r.update(); } catch (e) {} }).catch(() => {});
    });
  }
  window.futaDevice = { sync: sync, autoSend: autoSend, scheduleAutoSend: scheduleAutoSend, saveTiles: saveTiles, diagnose: diagnose, exportQueue: exportQueue, api: api, S: S,
    ensureReady: ensureReady, onIdbStatus: cb => { idbStatusCb = cb; } };
})();
