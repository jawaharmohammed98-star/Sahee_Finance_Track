const express = require('express');
const { body, param } = require('express-validator');
const pool = require('../config/db');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');

const router = express.Router();
router.use(auth);

const MAX = 99999999.99;
const IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

const idRule = param('id').isInt({ min: 1 }).withMessage('Invalid id');
const rules = [
  body('name').trim().customSanitizer(validate.stripTags).isLength({ min: 1, max: 80 }).withMessage('Name must be 1-80 characters'),
  body('target').isFloat({ gt: 0, max: MAX }).withMessage('Target must be greater than 0').toFloat(),
  body('saved').isFloat({ min: 0, max: MAX }).withMessage('Saved amount cannot be negative').toFloat(),
  body('image')
    .optional({ values: 'null' })
    .custom((v) => typeof v === 'string' && v.length <= 80000 && IMAGE.test(v))
    .withMessage('Photo must be a small JPEG, PNG or WebP image'),
];

const fail = (res, err) => {
  console.error(err);
  const message = err.code === '42P01' ? 'Goals table is missing. Import database/finance_tracker_pg.sql.' : 'Server error';
  res.status(500).json({ errors: [message] });
};
const notFound = (res) => res.status(404).json({ errors: ['Goal not found'] });

router.get('/', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT goal_id, name, target, saved, image FROM goals WHERE user_id = $1 ORDER BY goal_id',
      [req.user.user_id]
    );
    res.json(rows.map((r) => ({ ...r, target: Number(r.target), saved: Number(r.saved) })));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/', rules, validate, async (req, res) => {
  const { name, target, saved, image } = req.body;
  try {
    const { rows } = await pool.query(
      'INSERT INTO goals (user_id, name, target, saved, image) VALUES ($1, $2, $3, $4, $5) RETURNING goal_id',
      [req.user.user_id, name, target, saved, image || null]
    );
    res.status(201).json({ goal_id: rows[0].goal_id });
  } catch (err) {
    fail(res, err);
  }
});

router.put('/:id', [idRule, ...rules], validate, async (req, res) => {
  const { name, target, saved, image } = req.body;
  try {
    const result = await pool.query(
      'UPDATE goals SET name = $1, target = $2, saved = $3, image = $4 WHERE goal_id = $5 AND user_id = $6',
      [name, target, saved, image || null, req.params.id, req.user.user_id]
    );
    if (result.rowCount === 0) return notFound(res);
    res.json({ message: 'Goal updated' });
  } catch (err) {
    fail(res, err);
  }
});

// "Transfer": move money into a goal
router.post(
  '/:id/add',
  [idRule, body('amount').isFloat({ gt: 0, max: MAX }).withMessage('Amount must be greater than 0').toFloat()],
  validate,
  async (req, res) => {
    try {
      const result = await pool.query(
        'UPDATE goals SET saved = LEAST(saved + $1, $2) WHERE goal_id = $3 AND user_id = $4',
        [req.body.amount, MAX, req.params.id, req.user.user_id]
      );
      if (result.rowCount === 0) return notFound(res);
      res.json({ message: 'Money added' });
    } catch (err) {
      fail(res, err);
    }
  }
);

router.delete('/:id', [idRule], validate, async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM goals WHERE goal_id = $1 AND user_id = $2', [req.params.id, req.user.user_id]);
    if (result.rowCount === 0) return notFound(res);
    res.json({ message: 'Goal deleted' });
  } catch (err) {
    fail(res, err);
  }
});

module.exports = router;
