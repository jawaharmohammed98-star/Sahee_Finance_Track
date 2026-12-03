-- Personal Finance Tracker | PostgreSQL Schema

DROP TABLE IF EXISTS login_otps CASCADE;
DROP TABLE IF EXISTS goals CASCADE;
DROP TABLE IF EXISTS budgets CASCADE;
DROP TABLE IF EXISTS transactions CASCADE;
DROP TABLE IF EXISTS categories CASCADE;
DROP TABLE IF EXISTS users CASCADE;

-- 1) USERS
CREATE TABLE users (
  user_id       SERIAL PRIMARY KEY,
  name          VARCHAR(100) NOT NULL,
  email         VARCHAR(150) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  avatar        TEXT         NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2) CATEGORIES (each user has their own income/expense categories)
CREATE TABLE categories (
  category_id SERIAL PRIMARY KEY,
  user_id     INT         NOT NULL,
  name        VARCHAR(60) NOT NULL,
  type        VARCHAR(10) NOT NULL CHECK (type IN ('income', 'expense')),
  CONSTRAINT fk_categories_user
    FOREIGN KEY (user_id) REFERENCES users(user_id)
    ON DELETE CASCADE,
  CONSTRAINT uq_category_per_user UNIQUE (user_id, name, type)
);

-- 3) TRANSACTIONS
CREATE TABLE transactions (
  transaction_id   SERIAL PRIMARY KEY,
  user_id          INT           NOT NULL,
  category_id      INT           NOT NULL,
  amount           DECIMAL(10,2) NOT NULL CHECK (amount > 0),
  description      VARCHAR(255)  NULL,
  transaction_date DATE          NOT NULL,
  created_at       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_transactions_user
    FOREIGN KEY (user_id) REFERENCES users(user_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_transactions_category
    FOREIGN KEY (category_id) REFERENCES categories(category_id)
    ON DELETE RESTRICT
);

CREATE INDEX idx_transactions_user_date ON transactions (user_id, transaction_date);

-- 4) BUDGETS (monthly limit per expense category)
CREATE TABLE budgets (
  budget_id     SERIAL PRIMARY KEY,
  user_id       INT           NOT NULL,
  category_id   INT           NOT NULL,
  monthly_limit DECIMAL(10,2) NOT NULL CHECK (monthly_limit > 0),
  month         SMALLINT      NOT NULL CHECK (month BETWEEN 1 AND 12),
  year          SMALLINT      NOT NULL,
  CONSTRAINT fk_budgets_user
    FOREIGN KEY (user_id) REFERENCES users(user_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_budgets_category
    FOREIGN KEY (category_id) REFERENCES categories(category_id)
    ON DELETE CASCADE,
  CONSTRAINT uq_budget UNIQUE (user_id, category_id, month, year)
);

-- 5) GOALS (savings targets)
CREATE TABLE goals (
  goal_id    SERIAL PRIMARY KEY,
  user_id    INT           NOT NULL,
  name       VARCHAR(80)   NOT NULL,
  target     DECIMAL(10,2) NOT NULL CHECK (target > 0),
  saved      DECIMAL(10,2) NOT NULL DEFAULT 0,
  image      TEXT          NULL,
  created_at TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_goals_user
    FOREIGN KEY (user_id) REFERENCES users(user_id)
    ON DELETE CASCADE
);

-- 6) LOGIN OTPS
CREATE TABLE login_otps (
  user_id    INT          NOT NULL PRIMARY KEY,
  otp_hash   VARCHAR(255) NOT NULL,
  expires_at TIMESTAMP    NOT NULL,
  attempts   SMALLINT     NOT NULL DEFAULT 0,
  created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_login_otps_user
    FOREIGN KEY (user_id) REFERENCES users(user_id)
    ON DELETE CASCADE
);
