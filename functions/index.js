const { initializeApp } = require('firebase-admin/app'), { getDatabase } = require('firebase-admin/database'), { getMessaging } = require('firebase-admin/messaging');
const { onValueWritten } = require('firebase-functions/v2/database'), { onSchedule } = require('firebase-functions/v2/scheduler'), { setGlobalOptions } = require('firebase-functions/v2');
const logic = require('./logic');
initializeApp(); setGlobalOptions({ region: 'asia-southeast1', maxInstances: 5, memory: '256MiB' });
const db = { get: async p => (await getDatabase().ref(p).get()).val(), update: o => getDatabase().ref().update(o) };
async function send(tokens, data) {
  const dead = [];
  for (let i = 0; i < tokens.length; i += 400) { const part = tokens.slice(i, i + 400); const r = await getMessaging().sendEachForMulticast({ tokens: part, data, android: { priority: 'high', ttl: 600000 } });
    r.responses.forEach((x, k) => { if (x.success) return; const c = x.error?.code || ''; if (/registration-token-not-registered|invalid-registration-token|invalid-argument/.test(c)) dead.push(part[k]); else console.error('send', c); }); }
  return dead;
}
exports.bell = onValueWritten({ ref: '/rooms/{rid}/bells/{id}', instance: 'carcheck-desk-default-rtdb', timeoutSeconds: 60 }, e => logic.changed(db, send, e.params.rid, e.params.id, e.data.before.val(), e.data.after.val(), Date.now()));
exports.back = onValueWritten({ ref: '/rooms/{rid}/backs/{id}', instance: 'carcheck-desk-default-rtdb', timeoutSeconds: 60 }, e => logic.answered(db, send, e.params.rid, e.params.id, e.data.after.val()));
exports.minute = onSchedule({ schedule: '* 6-19 * * *', timeZone: 'Asia/Seoul', timeoutSeconds: 50, retryCount: 0 }, async () => { await logic.tick(db, send, Date.now()); });
exports.night = onSchedule({ schedule: '10 3 * * *', timeZone: 'Asia/Seoul' }, async () => { await logic.sweep(db, Object.keys(await db.get('push') || {}), Date.now()); });
