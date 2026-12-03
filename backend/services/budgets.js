const pool = require('../config/db');

// Budgets of one month, with how much is already spent in that category.
// Used by the budgets route and by the dashboard alerts.
async function getBudgets(userId, month, year) {
  const { rows } = await pool.query(
    `SELECT b.budget_id, b.category_id, c.name AS category,
            b.monthly_limit, b.month, b.year,
            COALESCE((
              SELECT SUM(t.amount)
              FROM transactions t
              WHERE t.user_id = b.user_id
                AND t.category_id = b.category_id
                AND EXTRACT(YEAR FROM t.transaction_date) = b.year
                AND EXTRACT(MONTH FROM t.transaction_date) = b.month
            ), 0) AS spent
     FROM budgets b
     JOIN categories c ON c.category_id = b.category_id
     WHERE b.user_id = $1 AND b.month = $2 AND b.year = $3
     ORDER BY c.name`,
    [userId, month, year]
  );

  return rows.map((r) => {
    const spent = Number(r.spent);
    const limit = Number(r.monthly_limit);
    return {
      ...r,
      monthly_limit: limit,
      spent,
      remaining: Math.round((limit - spent) * 100) / 100,
      percent_used: Math.round((spent / limit) * 100),
      over_budget: spent > limit,
    };
  });
}

module.exports = { getBudgets };