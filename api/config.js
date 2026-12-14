const cleanUrl = u => { try { return u ? new URL(u.trim()).origin : ''; } catch (_) { return (u || '').trim().replace(/\/+$/, ''); } };
module.exports = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ url: cleanUrl(process.env.SUPABASE_URL), anon: (process.env.SUPABASE_ANON_KEY || '').trim() });
};
