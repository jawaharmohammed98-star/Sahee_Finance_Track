const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const passwordStamp = require('../services/passwordStamp');

// Protects routes: request must send  Authorization: Bearer <token>
// The token carries a stamp of the password it was issued for, so changing the
// password (or deleting the account) makes older tokens stop working at once.
module.exports = async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) return res.status(401).json({ errors: ['Not authorized'] });

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ errors: ['Invalid or expired token'] });
  }

  try {
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE user_id = $1', [decoded.user_id]);
    if (rows.length === 0 || decoded.stamp !== passwordStamp(rows[0].password_hash)) {
      return res.status(401).json({ errors: ['Session expired. Please log in again.'] });
    }
    req.user = { user_id: decoded.user_id };
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
};
