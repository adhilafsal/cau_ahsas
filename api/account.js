const s = require('./_s');
const bad = (res, c, m) => res.status(c).json({ error: m });
module.exports = async (req, res) => {
  if (req.method !== 'POST') return bad(res, 405, 'POST only');
  try {
    const u = await s.userFromToken(req);
    if (!u) return bad(res, 401, 'Please sign in again.');
    const me = await s.member(u.id);
    if (!me) return bad(res, 403, 'No access.');
    const b = s.body(req);

    if (b.action === 'self') {
      const chk = await fetch(s.URL_ + '/auth/v1/token?grant_type=password', {
        method: 'POST', headers: { apikey: s.AK, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: u.email, password: b.current || '' })
      });
      if (!chk.ok) return bad(res, 400, 'Current password is wrong.');
      const nu = String(b.username || '').toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(nu)) return bad(res, 400, 'Username: 3-30 letters, numbers, . _ -');
      const ex = await s.rest('members?username=eq.' + encodeURIComponent(nu) + '&select=id');
      if ((ex.json || []).some(r => r.id !== u.id)) return bad(res, 400, 'That username is already taken.');
      const p = { email: s.mail(nu), email_confirm: true };
      if (b.password) {
        if (b.password.length < 6) return bad(res, 400, 'New password needs at least 6 characters.');
        if (b.password === me.union_key + '@123') return bad(res, 400, 'Please choose a password different from the default password.');
        p.password = b.password;
        p.user_metadata = { ...(u.user_metadata || {}), must_change_password: false };
      }
      const r = await s.adminUpdate(u.id, p);
      if (!r.ok) return bad(res, 400, 'Could not update login.');
      await s.rest('members?id=eq.' + u.id, { method: 'PATCH', body: JSON.stringify({ username: nu }) });
      return res.status(200).json({ ok: true });
    }

    if (me.role !== 'admin') return bad(res, 403, 'Admin only.');
    const t = (await s.rest('members?union_key=eq.' + encodeURIComponent(b.union || '') + '&select=*')).json?.[0];
    if (!t) return bad(res, 404, 'Unknown union.');
    if (b.action === 'admin-set') {
      if (!b.password || b.password.length < 6) return bad(res, 400, 'Password needs at least 6 characters.');
      const r = await s.adminUpdate(t.id, { password: b.password, user_metadata: { must_change_password: !!b.forceChange } });
      return r.ok ? res.status(200).json({ ok: true }) : bad(res, 400, 'Could not change password.');
    }
    if (b.action === 'reset') {
      const r = await s.adminUpdate(t.id, { email: s.mail(t.union_key), password: t.union_key + '@123', email_confirm: true, user_metadata: { must_change_password: false } });
      if (!r.ok) return bad(res, 400, 'Could not reset.');
      await s.rest('members?id=eq.' + t.id, { method: 'PATCH', body: JSON.stringify({ username: t.union_key }) });
      return res.status(200).json({ ok: true });
    }
    return bad(res, 400, 'Unknown action.');
  } catch (e) { return bad(res, 500, 'Server error.'); }
};
