const pool = require('../config/db');

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Same day, n months away (31 March - 1 month = last day of February)
const shiftMonths = (d, n) => {
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last));
};

async function totalsBetween(userId, from, to) {
  const { rows } = await pool.query(
    `SELECT c.type, SUM(t.amount) AS total
     FROM transactions t
     JOIN categories c ON c.category_id = t.category_id
     WHERE t.user_id = $1 AND t.transaction_date >= $2 AND t.transaction_date <= $3
     GROUP BY c.type`,
    [userId, from, to]
  );
  const get = (type) => Number(rows.find((r) => r.type === type)?.total || 0);
  const income = get('income');
  const expense = get('expense');
  return { income, expense, balance: Math.round((income - expense) * 100) / 100 };
}

module.exports = { fmt, shiftMonths, totalsBetween };
