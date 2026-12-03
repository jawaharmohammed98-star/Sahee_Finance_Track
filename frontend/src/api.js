import axios from 'axios';
import { notify } from './utils/toast';

const api = axios.create({ baseURL: import.meta.env.VITE_API_URL || '/api' });

// Attach the JWT token to every request automatically
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

const LABELS = { categories: 'Category', transactions: 'Transaction', budgets: 'Budget', goals: 'Goal' };
const VERBS = { post: 'added', put: 'updated', delete: 'deleted' };
const firstName = (user) => (user?.name || '').split(' ')[0];

// Show a toast card after every successful save / update / delete
const toastForSuccess = (res) => {
  const method = res.config.method;
  const url = res.config.url || '';

  if (method === 'post' && (url === '/auth/login' || url === '/auth/login/verify-otp')) {
    notify('success', `Welcome back, ${firstName(res.data.user)}`);
  } else if (method === 'post' && url === '/auth/register') {
    notify('success', `Account created. Welcome, ${firstName(res.data.user)}!`);
  } else if (method === 'put' && url === '/auth/profile') {
    notify('success', 'Profile updated');
  } else if (method === 'put' && url === '/auth/password') {
    notify('success', 'Password changed');
  } else if (method === 'put' && url === '/auth/avatar') {
    notify('success', 'Profile photo updated');
  } else if (method === 'delete' && url === '/auth/avatar') {
    notify('info', 'Profile photo removed');
  } else if (method === 'delete' && url === '/auth/me') {
    notify('info', 'Your account was deleted');
  } else {
    const resource = url.split('/')[1]; // '/categories/5' -> 'categories'
    if (LABELS[resource] && VERBS[method]) {
      notify('success', `${LABELS[resource]} ${VERBS[method]}`);
    }
  }
};

// Token expired or invalid -> clear session and go to login
// (a wrong password on the login page is also 401, so we skip that one)
api.interceptors.response.use(
  (res) => {
    toastForSuccess(res);
    return res;
  },
  (err) => {
    const isLogin = err.config?.url?.startsWith('/auth/login');
    if (err.response?.status === 401 && !isLogin) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

// Turn any error into a list of messages to show the user
export const getErrors = (err) =>
  err.response?.data?.errors || ['Cannot reach the server. Check your connection and try again.'];

export default api;