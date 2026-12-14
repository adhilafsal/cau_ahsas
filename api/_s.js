const cleanUrl = u => { try { return u ? new URL(u.trim()).origin : ''; } catch (_) { return (u || '').trim().replace(/\/+$/, ''); } };
const URL_ = cleanUrl(process.env.SUPABASE_URL);
const SK = process.env.SUPABASE_SERVICE_ROLE_KEY, AK = process.env.SUPABASE_ANON_KEY;
const H = (k, x) => ({ apikey: k, ...(k && k.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + k }), 'Content-Type': 'application/json', ...x });
const mail = u => u + '@cau-portal.app';
const body = req => (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {});
async function userFromToken(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return null;
  const r = await fetch(URL_ + '/auth/v1/user', { headers: { apikey: AK, Authorization: 'Bearer ' + t } });
  return r.ok ? r.json() : null;
}
async function rest(path, opt = {}) {
  const r = await fetch(URL_ + '/rest/v1/' + path, { ...opt, headers: H(SK, opt.headers) });
  const t = await r.text();
  let json = null;
  try { json = t ? JSON.parse(t) : null; } catch (_) { json = { message: t }; }
  return { ok: r.ok, status: r.status, json };
}
const member = async id => (await rest('members?id=eq.' + id + '&select=*')).json?.[0] || null;
const adminUpdate = (id, b) => fetch(URL_ + '/auth/v1/admin/users/' + id, { method: 'PUT', headers: H(SK), body: JSON.stringify(b) });
module.exports = { URL_, SK, AK, H, mail, body, userFromToken, rest, member, adminUpdate };
