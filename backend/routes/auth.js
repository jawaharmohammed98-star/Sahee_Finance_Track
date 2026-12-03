const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const pool = require('../config/db');
const auth = require('../middleware/auth');
const passwordStamp = require('../services/passwordStamp');
const { passwordLimit, registerLimit } = require('../middleware/rateLimit');
const crypto = require('crypto');
const nodemailer = require('nodemailer');

const router = express.Router();

const signToken = (userId, passwordHash) =>
  jwt.sign({ user_id: userId, stamp: passwordStamp(passwordHash) }, process.env.JWT_SECRET, { expiresIn: '7d' });

// Every new user gets these starter categories
const DEFAULT_CATEGORIES = [
  ['Salary', 'income'],
  ['Freelance', 'income'],
  ['Other Income', 'income'],
  ['Food', 'expense'],
  ['Transport', 'expense'],
  ['Bills', 'expense'],
  ['Shopping', 'expense'],
  ['Health', 'expense'],
  ['Entertainment', 'expense'],
];

// Sanitization: remove < and > so no HTML/script tags can be stored
const stripTags = (v) => String(v).replace(/[<>]/g, '');

const registerRules = [
  body('name')
    .trim()
    .customSanitizer(stripTags)
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be 2-100 characters'),
  body('email')
    .trim()
    .toLowerCase()
    .isEmail()
    .withMessage('Enter a valid email'),
  body('password')
    .isLength({ min: 8, max: 72 })
    .withMessage('Password must be 8-72 characters'),
];

const loginRules = [
  body('email').trim().toLowerCase().isEmail().withMessage('Enter a valid email'),
  body('password').notEmpty().withMessage('Password is required'),
];

const sendValidationErrors = (req, res) => {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ errors: errors.array().map((e) => e.msg) });
  return true;
};

// POST /api/auth/register
router.post('/register', registerLimit, registerRules, async (req, res) => {
  if (sendValidationErrors(req, res)) return;

  const { name, email, password } = req.body;
  let conn;

  try {
    conn = await pool.connect();
    const { rows: existing } = await conn.query(
      'SELECT user_id FROM users WHERE email = $1',
      [email]
    );
    if (existing.length > 0) {
      return res.status(409).json({ errors: ['Email already registered'] });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    // Transaction: user + default categories saved together, or not at all
    await conn.query('BEGIN');

    const { rows: userRows } = await conn.query(
      'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING user_id',
      [name, email, passwordHash]
    );
    const userId = userRows[0].user_id;

    await conn.query(
      'INSERT INTO categories (user_id, name, type) SELECT $1, x.name, x.type FROM UNNEST($2::text[], $3::text[]) AS x(name, type)',
      [userId, DEFAULT_CATEGORIES.map(([n]) => n), DEFAULT_CATEGORIES.map(([, t]) => t)]
    );

    await conn.query('COMMIT');

    res.status(201).json({
      token: signToken(userId, passwordHash),
      user: { user_id: userId, name, email },
    });
  } catch (err) {
    if (conn) await conn.query('ROLLBACK');
    // two sign-ups with the same email at the same moment
    if (err.code === '23505') {
      return res.status(409).json({ errors: ['Email already registered'] });
    }
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  } finally {
    if (conn) conn.release();
  }
});

// Email OTP login. The password is checked before an OTP is sent.
const createMailer = () => {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS || !process.env.SMTP_FROM) {
    throw new Error('Email service is not configured');
  }
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE).toLowerCase() === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
};

// POST /api/auth/login/send-otp
router.post('/login/send-otp', passwordLimit, loginRules, async (req, res) => {
  if (sendValidationErrors(req, res)) return;
  const email = req.body.email.trim().toLowerCase();
  try {
    const { rows } = await pool.query(
      'SELECT user_id, name, email, password_hash FROM users WHERE email = $1', [email]
    );
    const user = rows[0];
    const ok = user && (await bcrypt.compare(req.body.password, user.password_hash));
    if (!ok) return res.status(401).json({ errors: ['Invalid email or password'] });

    const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const otpHash = await bcrypt.hash(otp, 8);
    await pool.query(
      `INSERT INTO login_otps (user_id, otp_hash, expires_at, attempts)
       VALUES ($1, $2, (NOW() AT TIME ZONE 'UTC') + INTERVAL '10 minutes', 0)
       ON CONFLICT (user_id) DO UPDATE
       SET otp_hash = EXCLUDED.otp_hash,
           expires_at = EXCLUDED.expires_at,
           attempts = 0`,
      [user.user_id, otpHash]
    );

    try {
      const transporter = createMailer();
      await transporter.sendMail({
        from: process.env.SMTP_FROM,
        to: user.email,
        subject: 'Your Finora login verification code',
        text: `Your Finora verification code is ${otp}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
        html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:24px;color:#222"><h2>Finora login verification</h2><p>Use this code to complete your login:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;padding:16px 0">${otp}</div><p>This code expires in 10 minutes. If you did not request it, ignore this email.</p></div>`,
      });
    } catch (mailErr) {
      await pool.query('DELETE FROM login_otps WHERE user_id = $1', [user.user_id]);
      console.error('OTP email could not be sent:', mailErr.message);
      return res.status(503).json({ errors: ['Could not send verification email. Check the email settings and try again.'] });
    }
    res.json({ message: 'OTP sent to your email', email: user.email });
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

// POST /api/auth/login/verify-otp
router.post('/login/verify-otp', passwordLimit, [
  body('email').trim().toLowerCase().isEmail().withMessage('Enter a valid email'),
  body('password').notEmpty().withMessage('Password is required'),
  body('otp').matches(/^\d{6}$/).withMessage('Enter the 6-digit OTP'),
], async (req, res) => {
  if (sendValidationErrors(req, res)) return;
  const email = req.body.email.trim().toLowerCase();
  try {
    const { rows } = await pool.query(
      `SELECT u.user_id, u.name, u.email, u.password_hash, u.avatar,
              o.otp_hash, o.expires_at, o.attempts,
              (o.expires_at <= (NOW() AT TIME ZONE 'UTC')) AS is_expired
       FROM users u JOIN login_otps o ON o.user_id = u.user_id
       WHERE u.email = $1`, [email]
    );
    const user = rows[0];
    if (!user || user.is_expired) {
      if (user) await pool.query('DELETE FROM login_otps WHERE user_id = $1', [user.user_id]);
      return res.status(400).json({ errors: ['OTP expired or not found. Please request a new code.'] });
    }
    if (user.attempts >= 5) {
      await pool.query('DELETE FROM login_otps WHERE user_id = $1', [user.user_id]);
      return res.status(429).json({ errors: ['Too many incorrect OTP attempts. Request a new code.'] });
    }
    const passwordOk = await bcrypt.compare(req.body.password, user.password_hash);
    if (!passwordOk) return res.status(401).json({ errors: ['Invalid email or password'] });
    const otpOk = await bcrypt.compare(req.body.otp, user.otp_hash);
    if (!otpOk) {
      await pool.query('UPDATE login_otps SET attempts = attempts + 1 WHERE user_id = $1', [user.user_id]);
      return res.status(400).json({ errors: ['Incorrect OTP. Please try again.'] });
    }
    await pool.query('DELETE FROM login_otps WHERE user_id = $1', [user.user_id]);
    res.json({
      token: signToken(user.user_id, user.password_hash),
      user: { user_id: user.user_id, name: user.name, email: user.email, avatar: user.avatar },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

// GET /api/auth/me  (protected: needs a valid token)
router.get('/me', auth, async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT user_id, name, email, avatar, created_at FROM users WHERE user_id = $1',
      [req.user.user_id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ errors: ['User not found'] });
    }
    res.json({ user: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});


// GET /api/auth/stats  (counts shown on the profile page)
router.get('/stats', auth, async (req, res) => {
  try {
    const id = req.user.user_id;
    const { rows } = await pool.query(
      `SELECT
         (SELECT COUNT(*) FROM transactions WHERE user_id = $1) AS transactions,
         (SELECT COUNT(*) FROM categories   WHERE user_id = $1) AS categories,
         (SELECT COUNT(*) FROM budgets      WHERE user_id = $1) AS budgets`,
      [id]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

// PUT /api/auth/profile  (change name)
router.put(
  '/profile',
  auth,
  [
    body('name')
      .trim()
      .customSanitizer(stripTags)
      .isLength({ min: 2, max: 100 })
      .withMessage('Name must be 2-100 characters'),
  ],
  async (req, res) => {
    if (sendValidationErrors(req, res)) return;
    try {
      await pool.query('UPDATE users SET name = $1 WHERE user_id = $2', [
        req.body.name,
        req.user.user_id,
      ]);
      const { rows } = await pool.query(
        'SELECT user_id, name, email FROM users WHERE user_id = $1',
        [req.user.user_id]
      );
      res.json({ user: rows[0] });
    } catch (err) {
      console.error(err);
      res.status(500).json({ errors: ['Server error'] });
    }
  }
);

// PUT /api/auth/password  (change password)
// A wrong current password returns 400 (not 401), because the frontend
// treats 401 as "session expired" and logs the user out.
router.put(
  '/password',
  auth,
  passwordLimit,
  [
    body('currentPassword').notEmpty().withMessage('Current password is required'),
    body('newPassword')
      .isLength({ min: 8, max: 72 })
      .withMessage('New password must be 8-72 characters')
      .custom((value, { req }) => value !== req.body.currentPassword)
      .withMessage('New password must be different from the current one'),
  ],
  async (req, res) => {
    if (sendValidationErrors(req, res)) return;
    const { currentPassword, newPassword } = req.body;
    try {
      const { rows } = await pool.query(
        'SELECT password_hash FROM users WHERE user_id = $1',
        [req.user.user_id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ errors: ['User not found'] });
      }
      const ok = await bcrypt.compare(currentPassword, rows[0].password_hash);
      if (!ok) {
        return res.status(400).json({ errors: ['Current password is incorrect'] });
      }
      const hash = await bcrypt.hash(newPassword, 10);
      await pool.query('UPDATE users SET password_hash = $1 WHERE user_id = $2', [
        hash,
        req.user.user_id,
      ]);
      // a fresh token keeps this device logged in; all older tokens stop working
      res.json({ message: 'Password updated', token: signToken(req.user.user_id, hash) });
    } catch (err) {
      console.error(err);
      res.status(500).json({ errors: ['Server error'] });
    }
  }
);

// DELETE /api/auth/me  (delete account; needs the password)
// ON DELETE CASCADE removes the user's categories, transactions and budgets too.
router.delete(
  '/me',
  auth,
  passwordLimit,
  [body('password').notEmpty().withMessage('Password is required')],
  async (req, res) => {
    if (sendValidationErrors(req, res)) return;
    try {
      const { rows } = await pool.query(
        'SELECT password_hash FROM users WHERE user_id = $1',
        [req.user.user_id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ errors: ['User not found'] });
      }
      const ok = await bcrypt.compare(req.body.password, rows[0].password_hash);
      if (!ok) {
        return res.status(400).json({ errors: ['Password is incorrect'] });
      }
      // Transactions go first: they block the deletion of their categories (ON DELETE RESTRICT)
      const conn = await pool.connect();
      try {
        await conn.query('BEGIN');
        await conn.query('DELETE FROM transactions WHERE user_id = $1', [req.user.user_id]);
        await conn.query('DELETE FROM users WHERE user_id = $1', [req.user.user_id]);
        await conn.query('COMMIT');
      } catch (err) {
        await conn.query('ROLLBACK');
        throw err;
      } finally {
        conn.release();
      }
      res.json({ message: 'Account deleted' });
    } catch (err) {
      console.error(err);
      res.status(500).json({ errors: ['Server error'] });
    }
  }
);


// Profile photo: the frontend shrinks the picture to a small JPEG and sends it
// as a data URL (data:image/jpeg;base64,...). Only real image data URLs are accepted.
const AVATAR_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

// PUT /api/auth/avatar
router.put(
  '/avatar',
  auth,
  [
    body('avatar')
      .isString()
      .withMessage('Photo is required')
      .bail()
      .isLength({ max: 80000 })
      .withMessage('Photo is too large')
      .bail()
      .matches(AVATAR_PATTERN)
      .withMessage('Photo must be a JPEG, PNG or WebP image'),
  ],
  async (req, res) => {
    if (sendValidationErrors(req, res)) return;
    try {
      await pool.query('UPDATE users SET avatar = $1 WHERE user_id = $2', [
        req.body.avatar,
        req.user.user_id,
      ]);
      res.json({ message: 'Photo updated' });
    } catch (err) {
      console.error(err);
      res.status(500).json({ errors: ['Server error'] });
    }
  }
);

// DELETE /api/auth/avatar  (remove the photo)
router.delete('/avatar', auth, async (req, res) => {
  try {
    await pool.query('UPDATE users SET avatar = NULL WHERE user_id = $1', [
      req.user.user_id,
    ]);
    res.json({ message: 'Photo removed' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

module.exports = router;