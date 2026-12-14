const s = require('./_s');
const UNIONS = ['asyut', 'fatah', 'fikra', 'itqan', 'abrar', 'usra', 'suhba', 'civil', 'hadith'];
module.exports = async (req, res) => {
  if (!process.env.SETUP_KEY || req.query.key !== process.env.SETUP_KEY) return res.status(403).send('Forbidden');
  try {
    const list = [['cau', 'admin', 'cau2123', 'admin'], ...UNIONS.map(k => [k, k, k + '@123', 'union'])];
    const lr = await fetch(s.URL_ + '/auth/v1/admin/users?per_page=200', { headers: s.H(s.SK) });
    const existing = {};
    ((await lr.json()).users || []).forEach(x => (existing[x.email] = x.id));
    const out = [];
    for (const [username, key, pw, role] of list) {
      let id = existing[s.mail(username)];
      if (!id) {
        const r = await fetch(s.URL_ + '/auth/v1/admin/users', { method: 'POST', headers: s.H(s.SK), body: JSON.stringify({ email: s.mail(username), password: pw, email_confirm: true, user_metadata: { must_change_password: role !== 'admin' } }) });
        const j = await r.json();
        if (!r.ok) { out.push(username + ': FAILED ' + (j.msg || j.message || r.status)); continue; }
        id = j.id;
      }
      const m = await s.rest('members', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ id, union_key: key, role, username }) });
      out.push(username + ': ' + (m.ok ? 'ok' : 'member row FAILED (' + (m.json?.message || m.json?.error || m.status) + ')'));
    }
    res.status(200).send(out.join('\n'));
  } catch (e) { res.status(500).send('Setup error: ' + e.message); }
};
