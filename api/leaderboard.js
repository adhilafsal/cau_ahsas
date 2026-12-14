const s = require('./_s');

const KEYS = ['asyut', 'fatah', 'fikra', 'itqan', 'abrar', 'usra', 'suhba', 'civil', 'hadith'];

module.exports = async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const u = await s.userFromToken(req);
    if (!u) return res.status(401).json({ error: 'Please sign in again.' });
    const me = await s.member(u.id);
    if (!me || me.role !== 'admin') return res.status(403).json({ error: 'Admin only.' });

    const [subRes, revRes] = await Promise.all([
      s.rest('docs?col=eq.submissions&select=id,owner,data'),
      s.rest('docs?col=eq.reviews&select=id,data')
    ]);
    if (!subRes.ok || !revRes.ok) {
      return res.status(500).json({ error: 'Could not load leaderboard.' });
    }

    const revMap = {};
    (revRes.json || []).forEach(r => {
      revMap[r.id] = r.data || {};
    });

    const totals = {};
    KEYS.forEach(k => {
      totals[k] = { id: k, approved: 0, marks: 0 };
    });

    (subRes.json || []).forEach(sub => {
      const uid = sub.owner || (sub.data && sub.data.union);
      if (!totals[uid]) return;
      const rev = revMap[sub.id];
      if (rev && rev.status === 'approved') {
        totals[uid].approved += 1;
        totals[uid].marks += Number(rev.marks) || 0;
      }
    });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ rows: Object.values(totals) });
  } catch (e) {
    return res.status(500).json({ error: 'Server error.' });
  }
};
