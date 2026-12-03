const express = require('express');
const { query } = require('express-validator');
const pool = require('../config/db');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const { fmt, shiftMonths, totalsBetween } = require('../services/totals');

const router = express.Router();
router.use(auth);

const MONTHS_BACK = { month: 1, quarter: 3, year: 12 };
const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Empty chart slots: days for a month, weeks for 3 months, months for a year
function buckets(range, start, end) {
  const list = [];
  if (range === 'year') {
    for (let i = 0; i < 12; i++) {
      const from = new Date(start.getFullYear(), start.getMonth() + i, 1);
      list.push({ from: fmt(from), label: SHORT[from.getMonth()], total: 0 });
    }
    return list;
  }
  const step = range === 'month' ? 1 : 7;
  // "This month" shows every day of the month, like a calendar
  const last = range === 'month' ? new Date(start.getFullYear(), start.getMonth() + 1, 0) : end;
  for (let d = new Date(start); d <= last; d.setDate(d.getDate() + step)) {
    list.push({
      from: fmt(d),
      label: range === 'month' ? String(d.getDate()) : `${d.getDate()} ${SHORT[d.getMonth()]}`,
      total: 0,
    });
  }
  return list;
}

// GET /api/analytics?range=month|quarter|year&today=YYYY-MM-DD
router.get(
  '/',
  [
    query('range').isIn(Object.keys(MONTHS_BACK)).withMessage('Invalid range'),
    query('today').isDate({ format: 'YYYY-MM-DD', strictMode: true }).withMessage('Invalid date'),
  ],
  validate,
  async (req, res) => {
    try {
      const userId = req.user.user_id;
      const { range } = req.query;
      const today = new Date(`${req.query.today}T00:00:00`);
      const length = MONTHS_BACK[range];
      const start = new Date(today.getFullYear(), today.getMonth() - (length - 1), 1);

      const totals = await totalsBetween(userId, fmt(start), fmt(today));
      const previous = await totalsBetween(userId, fmt(shiftMonths(start, -length)), fmt(shiftMonths(today, -length)));

      const { rows: days } = await pool.query(
        `SELECT t.transaction_date AS d, SUM(t.amount) AS total
         FROM transactions t
         JOIN categories c ON c.category_id = t.category_id
         WHERE t.user_id = $1 AND c.type = 'expense' AND t.transaction_date >= $2 AND t.transaction_date <= $3
         GROUP BY t.transaction_date`,
        [userId, fmt(start), fmt(today)]
      );
      const series = buckets(range, start, today);
      days.forEach((row) => {
        const slot = series.findLast((b) => b.from <= row.d);
        if (slot) slot.total += Number(row.total);
      });

      const { rows: categories } = await pool.query(
        `SELECT c.name AS category, SUM(t.amount) AS total
         FROM transactions t
         JOIN categories c ON c.category_id = t.category_id
         WHERE t.user_id = $1 AND c.type = 'expense' AND t.transaction_date >= $2 AND t.transaction_date <= $3
         GROUP BY c.category_id, c.name
         ORDER BY total DESC`,
        [userId, fmt(start), fmt(today)]
      );

      res.json({
        total: totals.expense,
        previous: previous.expense,
        series,
        by_category: categories.map((r) => ({ category: r.category, total: Number(r.total) })),
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ errors: ['Server error'] });
    }
  }
);

module.exports = router;
