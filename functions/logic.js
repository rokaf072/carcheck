// 조사요청 알람: 누구에게 언제 울릴지. 요청 내용(번호, 이름)은 휴대폰에서 잠근 채로 오가서 여기서는 볼 수 없음
// db: get(path) → 값, update({path: 값|null}) / send(tokens, data) → 더는 못 쓰는 토큰 목록
const OPEN = 6 * 60 + 30, SHUT = 19 * 60 + 30, MIN = 60000;
const HELP_AFTER = 3 * MIN, AGAIN_AFTER = 10 * MIN, STOP_AFTER = 60 * MIN;
function seoul(ms) { const d = new Date(ms + 9 * 3600000); return { day: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; }
const duty = ms => { const { min } = seoul(ms); return min >= OPEN && min < SHUT; };

async function people(db, rid, bell, now) {
  const [push, members] = await Promise.all([db.get(`push/${rid}`), db.get(`rooms/${rid}/members`)]); const today = seoul(now).day;
  return Object.entries(push || {}).filter(([uid, p]) => p && p.t && members?.[uid] && p.off !== today && (bell.to === 't' ? uid === bell.u : uid !== bell.u && (bell.to === 'a' || p.r === bell.to))).map(([uid, p]) => ({ uid, t: p.t }));
}
async function tell(db, send, rid, id, bell, kind, list) {
  if (!list.length) return 0;
  const data = { k: kind, rid, id, at: String(bell.at), to: bell.to, u: bell.u, x: bell.x || '', no: String(bell.no || 0) }; if (bell.take) { data.tu = bell.take.u; data.tn = bell.take.n || ''; }
  const dead = await send(list.map(p => p.t), data), gone = {};
  for (const p of list) if (dead.includes(p.t)) gone[`push/${rid}/${p.uid}`] = null;
  if (Object.keys(gone).length) await db.update(gone);
  return list.length;
}
const ring = async (db, send, rid, id, bell, now, only = () => true) => tell(db, send, rid, id, bell, 'ring', (await people(db, rid, bell, now)).filter(p => !bell.ok?.[p.uid] && only(p)));

/** 알람 줄이 새로 생기거나 바뀌었을 때 */
async function changed(db, send, rid, id, was, bell, now, sleep = ms => new Promise(f => setTimeout(f, ms))) {
  if (!bell) return 'none'; const key = `${rid}/${id}`;
  if (!was) {
    if (bell.to === 't') { await sleep(8000); await ring(db, send, rid, id, bell, now); await db.update({ [`rooms/${rid}/bells/${id}/end`]: now }); return 'test'; }
    if (!duty(now)) return 'night'; if (bell.end) return 'none';
    await db.update({ [`alarm/${key}`]: bell.at }); const n = await ring(db, send, rid, id, bell, now); await db.update({ [`rooms/${rid}/bells/${id}/n`]: n }); return 'ring';
  }
  if (bell.to === 't') return 'none';
  if (!was.end && bell.end) { await db.update({ [`alarm/${key}`]: null }); await tell(db, send, rid, id, bell, 'end', await people(db, rid, bell, now)); return 'end'; }
  if (bell.end || !duty(now)) return 'none';
  if (!was.take && bell.take) { await tell(db, send, rid, id, bell, 'take', (await people(db, rid, bell, now)).filter(p => p.uid !== bell.take.u)); return 'take'; }
  if (was.take && !bell.take) { await ring(db, send, rid, id, bell, now); return 'again'; }
  // 울리는 중에 차가 더해짐: 맡은 사람이 있으면 그 사람에게만 짧게, 없으면 울리던 알람의 내용만 바뀜(소리는 새로 안 남)
  if (was.x !== bell.x && bell.to === was.to) { const l = await people(db, rid, bell, now); if (bell.take) { await tell(db, send, rid, id, bell, 'add', l.filter(p => p.uid === bell.take.u)); return 'add'; } await tell(db, send, rid, id, bell, 'ring', l.filter(p => !bell.ok?.[p.uid])); return 'more'; }
  if (was.to !== 'a' && bell.to === 'a' && !bell.take) { const push = await db.get(`push/${rid}`); const n = await ring(db, send, rid, id, bell, now, p => push?.[p.uid]?.r !== was.to); await db.update({ [`rooms/${rid}/bells/${id}/n`]: (bell.n || 0) + n }); return 'help'; }
  return 'none';
}

/** 1분마다: 3분 동안 아무도 안 맡으면 보안요원도, 맡고 10분 소식이 없으면 다시, 아직 확인 안 한 폰에는 한 번 더 */
async function tick(db, send, now) {
  const all = await db.get('alarm'), did = []; if (!all) return did;
  for (const [rid, l] of Object.entries(all)) for (const id of Object.keys(l)) {
    const path = `rooms/${rid}/bells/${id}`, bell = await db.get(path);
    if (!bell || !bell.at || bell.end || now - bell.at > 12 * 60 * MIN || seoul(now).day !== seoul(bell.at).day) { await db.update({ [`alarm/${rid}/${id}`]: null }); did.push('drop'); continue; }
    if (!duty(now)) continue;
    if (bell.take) { if (now - bell.take.at >= AGAIN_AFTER) { await db.update({ [`${path}/take`]: null, [`${path}/ok`]: null, [`${path}/no`]: (bell.no || 0) + 1, [`${path}/from`]: now }); did.push('again'); } continue; }
    const age = now - Math.max(bell.at, bell.from || 0);
    if (bell.to === 'p' && age >= HELP_AFTER) { await db.update({ [`${path}/to`]: 'a', [`${path}/auto`]: true }); did.push('help'); continue; }
    if (age < STOP_AFTER) { await ring(db, send, rid, id, bell, now); did.push('ring'); }
  }
  return did;
}
/** 상황실이 답함: 물어본 사람 휴대폰에만. 보낸 뒤 줄은 지움. 물어본 사람은 일하는 중이니 시간을 안 가림 */
async function answered(db, send, rid, id, b) { if (!b || !b.w) return 'none'; const [p, m] = await Promise.all([db.get(`push/${rid}/${b.w}`), db.get(`rooms/${rid}/members/${b.w}`)]); const gone = { [`rooms/${rid}/backs/${id}`]: null };
  if (p?.t && m) { const dead = await send([p.t], { k: 'back', rid, id, at: String(b.at), to: 'q', u: b.u, x: b.x }); if (dead.includes(p.t)) gone[`push/${rid}/${b.w}`] = null; } await db.update(gone); return p?.t && m ? 'back' : 'none'; }
/** 이틀 지난 알람 줄 치우기 */
async function sweep(db, rooms, now) { const gone = {}; for (const rid of rooms) for (const [id, b] of Object.entries(await db.get(`rooms/${rid}/bells`) || {})) if (now - (b?.at || 0) > 2 * 864e5) gone[`rooms/${rid}/bells/${id}`] = null; if (Object.keys(gone).length) await db.update(gone); return Object.keys(gone).length; }
module.exports = { answered, changed, tick, sweep, duty, seoul };
