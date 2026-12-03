// Demo data for the lecturer demo (6 months of transactions + this month's budgets).
//
//   node seed.js                          -> shows the registered users
//   node seed.js --all --reset            -> demo data for EVERY registered user (easiest)
//   node seed.js you@example.com --reset  -> demo data for one user (deletes that user's old transactions first)
//                                            (the user is created with password demo12345 if it does not exist)
//   node seed.js you@example.com          -> adds demo data only if that user has no transactions yet
//
// All dates are relative to today, so the dashboard always looks "live".
require('dotenv').config();
const bcrypt = require('bcryptjs');
const pool = require('./config/db');

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const round50 = (n) => Math.round(n / 50) * 50;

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

// Previous months: [day of month, category, base amount, description]
const MONTH_TEMPLATE = [
  [1, 'Salary', 85000, 'Monthly salary'],
  [3, 'Bills', 7200, 'Electricity bill'],
  [4, 'Bills', 4200, 'Internet'],
  [6, 'Food', 5200, 'Weekly groceries'],
  [8, 'Transport', 3600, 'Fuel'],
  [10, 'Shopping', 9500, 'Clothes'],
  [12, 'Food', 3400, 'Dinner out'],
  [14, 'Entertainment', 2800, 'Movie night'],
  [16, 'Food', 6100, 'Groceries'],
  [18, 'Health', 3200, 'Pharmacy'],
  [20, 'Transport', 3300, 'Bus pass and rides'],
  [22, 'Bills', 2400, 'Water bill'],
  [24, 'Food', 4800, 'Groceries'],
  [26, 'Entertainment', 3100, 'Streaming and games'],
];
const FACTORS = [0.9, 1.05, 0.86, 1.1, 0.97]; // spending changes from month to month (5..1 months ago)
const FREELANCE = { 4: 18000, 2: 25000 }; // months ago -> amount

// This month: fixed amounts (day is cut to today's date so nothing is in the future)
const CURRENT_MONTH = [
  [1, 'Salary', 85000, 'Monthly salary'],
  [10, 'Freelance', 22000, 'Website project'],
  [1, 'Bills', 7500, 'Electricity bill'],
  [4, 'Bills', 4200, 'Internet'],
  [9, 'Bills', 2300, 'Water bill'],
  [2, 'Food', 4800, 'Groceries'],
  [5, 'Food', 3200, 'Lunch with friends'],
  [8, 'Food', 6500, 'Weekly groceries'],
  [11, 'Food', 2900, 'Dinner out'],
  [14, 'Food', 4600, 'Groceries'],
  [3, 'Transport', 2500, 'Bus pass'],
  [7, 'Transport', 3800, 'Fuel'],
  [12, 'Transport', 3200, 'Taxi rides'],
  [6, 'Shopping', 8900, 'New shoes'],
  [13, 'Shopping', 3100, 'Phone accessories'],
  [10, 'Health', 3500, 'Pharmacy'],
  [9, 'Entertainment', 2400, 'Movie night'],
  [13, 'Entertainment', 3300, 'Concert ticket'],
];

// Small items for each of the last 7 days (makes the "This week" bars interesting)
const LAST_7_DAYS = [
  [0, 'Food', 850, 'Coffee and snacks'],
  [1, 'Transport', 600, 'Tuk ride'],
  [2, 'Food', 1250, 'Lunch'],
  [3, 'Shopping', 1800, 'Stationery'],
  [4, 'Entertainment', 1100, 'Streaming subscription'],
  [5, 'Food', 3400, 'Groceries'],
  [6, 'Bills', 1000, 'Mobile reload'],
];

// Budgets are sized from this month's real spending so the demo shows every state:
// Food about 88% (warning), Transport over budget, Entertainment about 95% (warning), others on track
const BUDGET_PLAN = {
  Food: { ratio: 0.88, round: 'ceil', fallback: 25000 },
  Transport: { ratio: 1.19, round: 'floor', fallback: 8000 },
  Bills: { ratio: 0.78, round: 'ceil', fallback: 18000 },
  Shopping: { ratio: 0.6, round: 'ceil', fallback: 20000 },
  Entertainment: { ratio: 0.95, round: 'ceil', fallback: 6000 },
};

function buildTransactions(today) {
  const list = [];
  const add = (date, category, amount, description) => list.push({ date: fmt(date), category, amount, description });

  // last 5 months
  for (let ago = 5; ago >= 1; ago--) {
    const factor = FACTORS[5 - ago];
    MONTH_TEMPLATE.forEach(([day, category, base, description]) => {
      const amount = category === 'Salary' ? base : round50(base * factor);
      add(new Date(today.getFullYear(), today.getMonth() - ago, day), category, amount, description);
    });
    if (FREELANCE[ago]) {
      add(new Date(today.getFullYear(), today.getMonth() - ago, 15), 'Freelance', FREELANCE[ago], 'Logo design project');
    }
  }

  // this month
  CURRENT_MONTH.forEach(([day, category, amount, description]) => {
    add(new Date(today.getFullYear(), today.getMonth(), Math.min(day, today.getDate())), category, amount, description);
  });

  // last 7 days
  LAST_7_DAYS.forEach(([daysAgo, category, amount, description]) => {
    add(new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo), category, amount, description);
  });

  return list;
}

function budgetLimit(spent, plan) {
  if (!spent) return plan.fallback;
  const raw = spent / plan.ratio / 500;
  const steps = plan.round === 'floor' ? Math.floor(raw) : Math.ceil(raw);
  return Math.max(steps * 500, 500);
}

// Adds the categories, 6 months of transactions and this month's budgets for ONE user
async function seedOne(userId, email, reset) {
  // 1) make sure the default categories exist
  await pool.query(
    `INSERT INTO categories (user_id, name, type)
     SELECT $1, x.name, x.type FROM UNNEST($2::text[], $3::text[]) AS x(name, type)
     ON CONFLICT (user_id, name, type) DO NOTHING`,
    [userId, DEFAULT_CATEGORIES.map(([name]) => name), DEFAULT_CATEGORIES.map(([, type]) => type)]
  );
  const { rows: cats } = await pool.query('SELECT category_id, name FROM categories WHERE user_id = $1', [userId]);
  const idByName = Object.fromEntries(cats.map((c) => [c.name, c.category_id]));

  // 2) existing data?
  const { rows: [{ n }] } = await pool.query('SELECT COUNT(*) AS n FROM transactions WHERE user_id = $1', [userId]);
  if (n > 0 && !reset) {
    console.log(`  This user already has ${n} transactions, so nothing was added.`);
    console.log(`  To replace them with the demo data run:  node seed.js ${email} --reset`);
    return false;
  }
  if (reset) {
    await pool.query('DELETE FROM budgets WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM transactions WHERE user_id = $1', [userId]);
    if (n > 0) console.log(`  Old data deleted (${n} transactions).`);
  }

  // 3) transactions
  const today = new Date();
  const plan = buildTransactions(today);
  await pool.query(
    `INSERT INTO transactions (user_id, category_id, amount, description, transaction_date)
     SELECT $1, x.category_id, x.amount, x.description, x.transaction_date
     FROM UNNEST($2::int[], $3::numeric[], $4::text[], $5::date[]) AS x(category_id, amount, description, transaction_date)`,
    [
      userId,
      plan.map((t) => idByName[t.category]),
      plan.map((t) => t.amount),
      plan.map((t) => t.description),
      plan.map((t) => t.date),
    ]
  );

  // 4) budgets for this month, sized from the real spending
  const month = today.getMonth() + 1;
  const year = today.getFullYear();
  const { rows: spentRows } = await pool.query(
    `SELECT c.name, SUM(t.amount) AS total
     FROM transactions t JOIN categories c ON c.category_id = t.category_id
     WHERE t.user_id = $1 AND EXTRACT(YEAR FROM t.transaction_date) = $2 AND EXTRACT(MONTH FROM t.transaction_date) = $3
     GROUP BY c.name`,
    [userId, year, month]
  );
  const spentByName = Object.fromEntries(spentRows.map((r) => [r.name, Number(r.total)]));

  const budgetRows = [];
  Object.entries(BUDGET_PLAN).forEach(([name, p]) => {
    if (!idByName[name]) return;
    const limit = budgetLimit(spentByName[name] || 0, p);
    budgetRows.push([userId, idByName[name], limit, month, year]);
    const pct = Math.round(((spentByName[name] || 0) / limit) * 100);
    console.log(`  Budget ${name.padEnd(14)} limit ${String(limit).padStart(6)}   used ${pct}%`);
  });
  await pool.query(
    `INSERT INTO budgets (user_id, category_id, monthly_limit, month, year)
     SELECT $1, x.category_id, x.monthly_limit, $3, $4
     FROM UNNEST($2::int[], $5::numeric[]) AS x(category_id, monthly_limit)
     ON CONFLICT (user_id, category_id, month, year) DO NOTHING`,
    [
      userId,
      budgetRows.map((r) => r[1]),
      month,
      year,
      budgetRows.map((r) => r[2]),
    ]
  );

  console.log(`  Done: ${plan.length} transactions and ${budgetRows.length} budgets added.`);
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  const reset = args.includes('--reset');
  const all = args.includes('--all');
  const email = (args.find((a) => !a.startsWith('--')) || '').trim().toLowerCase();

  const { rows: users } = await pool.query('SELECT user_id, name, email FROM users ORDER BY user_id');

  // node seed.js --all  -> every registered user
  if (all) {
    if (users.length === 0) {
      console.log('\nNo users yet. Register in the app first (or run: node seed.js you@example.com).\n');
      return;
    }
    let added = 0;
    for (const u of users) {
      console.log(`\n${u.name} <${u.email}>`);
      if (await seedOne(u.user_id, u.email, reset)) added++;
    }
    console.log(`\nFinished. Demo data added for ${added} of ${users.length} users. Refresh the app in the browser.\n`);
    return;
  }

  // node seed.js  -> just show who is registered
  if (!email) {
    console.log('\nRegistered users:');
    users.forEach((u) => console.log(`  ${u.email}   (${u.name})`));
    console.log('\nNext, run ONE of these:');
    console.log('  node seed.js --all --reset                 (demo data for every user above)');
    console.log('  node seed.js your-login-email --reset      (demo data for one user)\n');
    return;
  }

  // node seed.js you@example.com [--reset]
  let userId;
  const found = users.find((u) => u.email === email);
  if (found) {
    userId = found.user_id;
    console.log(`\nUsing the existing user: ${found.name} <${email}>`);
  } else {
    const hash = await bcrypt.hash('demo12345', 10);
    const { rows } = await pool.query(
      'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING user_id',
      ['Demo User', email, hash]
    );
    userId = rows[0].user_id;
    console.log(`\nNo user with that email existed, so a NEW user was created.`);
    console.log(`  Email: ${email}   Password: demo12345   (log in with these to see the data)`);
    if (users.length > 0) {
      console.log('  Tip: if you wanted your existing account, check the email spelling (node seed.js shows the list).');
    }
  }

  if (await seedOne(userId, email, reset)) console.log('\nRefresh the app in the browser.\n');
}

module.exports = { buildTransactions, budgetLimit, BUDGET_PLAN };

if (require.main === module) {
  main()
    .catch((err) => {
      console.error('Seed failed:', err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}