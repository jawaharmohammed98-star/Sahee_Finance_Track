const express = require('express');
const { body, param, query } = require('express-validator');
const pool = require('../config/db');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const { getBudgets } = require('../services/budgets');

const router = express.Router();
router.use(auth); // every route in this file needs a logged-in user

const idRule = param('id').isInt({ min: 1 }).withMessage('Invalid id');

const limitRule = body('monthly_limit')
  .isFloat({ gt: 0, max: 99999999.99 })
  .withMessage('Monthly limit must be greater than 0')
  .toFloat();

const createRules = [
  body('category_id').isInt({ min: 1 }).withMessage('Category is required').toInt(),
  limitRule,
  body('month').isInt({ min: 1, max: 12 }).withMessage('Month must be 1-12').toInt(),
  body('year').isInt({ min: 2000, max: 2100 }).withMessage('Invalid year').toInt(),
];

const filterRules = [
  query('month').optional({ checkFalsy: true }).isInt({ min: 1, max: 12 }).withMessage('Month must be 1-12'),
  query('year').optional({ checkFalsy: true }).isInt({ min: 2000, max: 2100 }).withMessage('Invalid year'),
];

// READ: GET /api/budgets?month=11&year=2026  (default: current month)
router.get('/', filterRules, validate, async (req, res) => {
  try {
    const now = new Date();
    const month = Number(req.query.month) || now.getMonth() + 1;
    const year = Number(req.query.year) || now.getFullYear();
    res.json(await getBudgets(req.user.user_id, month, year));
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

// CREATE: POST /api/budgets
router.post('/', createRules, validate, async (req, res) => {
  const { category_id, monthly_limit, month, year } = req.body;
  try {
    // Budget is only for the user's own EXPENSE categories
    const { rows: cats } = await pool.query(
      'SELECT type FROM categories WHERE category_id = $1 AND user_id = $2',
      [category_id, req.user.user_id]
    );
    if (cats.length === 0) {
      return res.status(400).json({ errors: ['Invalid category'] });
    }
    if (cats[0].type !== 'expense') {
      return res.status(400).json({ errors: ['Budgets are only for expense categories'] });
    }

    const { rows } = await pool.query(
      `INSERT INTO budgets (user_id, category_id, monthly_limit, month, year)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING budget_id`,
      [req.user.user_id, category_id, monthly_limit, month, year]
    );
    res.status(201).json({ budget_id: rows[0].budget_id });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ errors: ['A budget for this category and month already exists'] });
    }
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

// UPDATE: PUT /api/budgets/:id  (change the limit)
router.put('/:id', [idRule, limitRule], validate, async (req, res) => {
  try {
    const result = await pool.query(
      'UPDATE budgets SET monthly_limit = $1 WHERE budget_id = $2 AND user_id = $3',
      [req.body.monthly_limit, req.params.id, req.user.user_id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ errors: ['Budget not found'] });
    }
    res.json({ message: 'Budget updated' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

// DELETE: DELETE /api/budgets/:id
router.delete('/:id', [idRule], validate, async (req, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM budgets WHERE budget_id = $1 AND user_id = $2',
      [req.params.id, req.user.user_id]
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ errors: ['Budget not found'] });
    }
    res.json({ message: 'Budget deleted' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ errors: ['Server error'] });
  }
});

module.exports = router;