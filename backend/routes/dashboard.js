const express = require('express');
const { query } = require('express-validator');
const pool = require('../config/db');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const { getBudgets } = require('../services/budgets');
const { totalsBetween, shiftMonths, fmt: ymd } = require('../services/totals');

const router = express.Router();
router.use(auth);

const pad = (n) => String(n).padStart(2, '0');

// GET /api/dashboard/summary?month=11&year=2026
// One call gives the React dashboard everything it needs for cards + charts.
router.get(
  '/summary',
  [
    query('month').optional({ checkFalsy: true }).isInt({ min: 1, max: 12 }).withMessage('Month must be 1-12'),
    query('year').optional({ checkFalsy: true }).isInt({ min: 2000, max: 2100 }).withMessage('Invalid year'),
    query('today').optional({ checkFalsy: true }).isDate({ format: 'YYYY-MM-DD', strictMode: true }).withMessage('Invalid date'),
  ],
  validate,
  async (req, res) => {
    try {
      const userId = req.user.user_id;
      // "today" comes from the browser, so it follows the user's time zone, not the server's
      const now = req.query.today ? new Date(`${req.query.today}T00:00:00`) : new Date();
      const month = Number(req.query.month) || now.getMonth() + 1;
      const year = Number(req.query.year) || now.getFullYear();

      // 1) Totals for the month (income, expense, balance) -> summary cards
      const { rows: totalRows } = await pool.query(
        `SELECT c.type, COALESCE(SUM(t.amount), 0) AS total
         FROM transactions t
         JOIN categories c ON c.category_id = t.category_id
         WHERE t.user_id = $1 AND EXTRACT(YEAR FROM t.transaction_date) = $2 AND EXTRACT(MONTH FROM t.transaction_date) = $3
         GROUP BY c.type`,
        [userId, year, month]
      );
      let income = 0;
      let expense = 0;
      totalRows.forEach((r) => {
        if (r.type === 'income') income = Number(r.total);
        else expense = Number(r.total);
      });

      // 2) Expense per category -> pie / doughnut chart
      const { rows: byCategory } = await pool.query(
        `SELECT c.name AS category, SUM(t.amount) AS total
         FROM transactions t
         JOIN categories c ON c.category_id = t.category_id
         WHERE t.user_id = $1 AND c.type = 'expense'
           AND EXTRACT(YEAR FROM t.transaction_date) = $2 AND EXTRACT(MONTH FROM t.transaction_date) = $3
         GROUP BY c.category_id, c.name
         ORDER BY total DESC`,
        [userId, year, month]
      );

      // 3) Last 6 months income vs expense -> bar / line chart
      const startDate = `${new Date(year, month - 6, 1).getFullYear()}-${pad(
        new Date(year, month - 6, 1).getMonth() + 1
      )}-01`;
      const nextMonth = new Date(year, month, 1);
      const endDate = `${nextMonth.getFullYear()}-${pad(nextMonth.getMonth() + 1)}-01`;

      const { rows: trendRows } = await pool.query(
        `SELECT TO_CHAR(t.transaction_date, 'YYYY-MM') AS ym, c.type, SUM(t.amount) AS total
         FROM transactions t
         JOIN categories c ON c.category_id = t.category_id
         WHERE t.user_id = $1 AND t.transaction_date >= $2 AND t.transaction_date < $3
         GROUP BY ym, c.type`,
        [userId, startDate, endDate]
      );

      // Fill months that have no data with 0
      const trend = [];
      for (let i = 5; i >= 0; i--) {
        const d = new Date(year, month - 1 - i, 1);
        const ym = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
        const row = { month: ym, income: 0, expense: 0 };
        trendRows.filter((r) => r.ym === ym).forEach((r) => {
          row[r.type] = Number(r.total);
        });
        trend.push(row);
      }

      // 4) Budget alerts: 80% or more used
      const budgets = await getBudgets(userId, month, year);
      const alerts = budgets.filter((b) => b.percent_used >= 80);

      // 5) Latest 5 transactions (all time) -> "Recent transactions" card
      const { rows: recent } = await pool.query(
        `SELECT t.transaction_id, t.amount, t.description, t.transaction_date,
                c.name AS category, c.type
         FROM transactions t
         JOIN categories c ON c.category_id = t.category_id
         WHERE t.user_id = $1
         ORDER BY t.transaction_date DESC, t.transaction_id DESC
         LIMIT 5`,
        [userId]
      );

      // 6) Last 7 days (today included) -> "This week" bars
      const today = now;
      const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const dayOffset = (n) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - n);

      const { rows: weekRows } = await pool.query(
        `SELECT t.transaction_date AS d, c.type, SUM(t.amount) AS total
         FROM transactions t
         JOIN categories c ON c.category_id = t.category_id
         WHERE t.user_id = $1 AND t.transaction_date >= $2 AND t.transaction_date <= $3
         GROUP BY t.transaction_date, c.type`,
        [userId, fmt(dayOffset(6)), fmt(today)]
      );

      const week = [];
      for (let i = 6; i >= 0; i--) {
        const day = fmt(dayOffset(i));
        const row = { date: day, income: 0, expense: 0 };
        weekRows.filter((r) => r.d === day).forEach((r) => {
          row[r.type] = Number(r.total);
        });
        week.push(row);
      }

      // 7) All-time balance and a fair comparison: the same days of last month
      const thisStart = new Date(today.getFullYear(), today.getMonth(), 1);
      const all = await totalsBetween(userId, '1000-01-01', '9999-12-31');
      const untilLastMonth = await totalsBetween(userId, '1000-01-01', ymd(new Date(today.getFullYear(), today.getMonth(), 0)));
      const current = await totalsBetween(userId, ymd(thisStart), ymd(today));
      const previous = await totalsBetween(userId, ymd(shiftMonths(thisStart, -1)), ymd(shiftMonths(today, -1)));

      res.json({
        overall: {
          balance: all.balance,
          last_month_balance: untilLastMonth.balance,
          saved: current.balance,
          saved_before: previous.balance,
        },
        month,
        year,
        totals: { income, expense, balance: Math.round((income - expense) * 100) / 100 },
        by_category: byCategory.map((r) => ({ category: r.category, total: Number(r.total) })),
        trend,
        alerts,
        budgets,
        recent: recent.map((r) => ({ ...r, amount: Number(r.amount) })),
        week,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ errors: ['Server error'] });
    }
  }
);

module.exports = router;