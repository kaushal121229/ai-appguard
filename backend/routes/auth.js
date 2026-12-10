const crypto = require('node:crypto');
const express = require('express');

const TOKEN_SECRET = process.env.AUTH_SECRET || 'ai-appguard-local-dev-secret';
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function signToken(user) {
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      name: user.name,
      exp: Date.now() + TOKEN_TTL_MS,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded.exp || decoded.exp < Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    dob: row.dob || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  if (header.toLowerCase().startsWith('bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

function createAuthRouter(db) {
  const router = express.Router();

  router.post('/register', (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const dob = String(body.dob || '').trim();
    const password = String(body.password || '');
    const termsAccepted = Boolean(body.termsAccepted);

    if (!name || name.length < 2) {
      return res.status(400).json({
        ok: false,
        message: 'Name must be at least 2 characters.',
        error: { code: 'VALIDATION_ERROR', message: 'Name must be at least 2 characters.' },
      });
    }
    if (!email || !email.includes('@')) {
      return res.status(400).json({
        ok: false,
        message: 'Please provide a valid email address.',
        error: { code: 'VALIDATION_ERROR', message: 'Please provide a valid email address.' },
      });
    }
    if (!password || password.length < 8) {
      return res.status(400).json({
        ok: false,
        message: 'Password must be at least 8 characters.',
        error: { code: 'VALIDATION_ERROR', message: 'Password must be at least 8 characters.' },
      });
    }
    if (!termsAccepted) {
      return res.status(400).json({
        ok: false,
        message: 'Please accept the Terms and Conditions.',
        error: { code: 'VALIDATION_ERROR', message: 'Please accept the Terms and Conditions.' },
      });
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({
        ok: false,
        message: 'An account with this email already exists. Please sign in.',
        error: { code: 'EMAIL_EXISTS', message: 'An account with this email already exists. Please sign in.' },
      });
    }

    const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const { salt, hash } = hashPassword(password);

    db.prepare(`
      INSERT INTO users (id, name, email, dob, password_hash, password_salt, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, email, dob, hash, salt, now, now);

    const created = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const user = sanitizeUser(created);
    const token = signToken(user);

    return res.status(201).json({
      ok: true,
      message: 'Account created successfully!',
      data: { user, token },
      user,
      token,
    });
  });

  router.post('/login', (req, res) => {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!email || !password) {
      return res.status(400).json({
        ok: false,
        message: 'Email and password are required.',
        error: { code: 'VALIDATION_ERROR', message: 'Email and password are required.' },
      });
    }

    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!row || !verifyPassword(password, row.password_salt, row.password_hash)) {
      return res.status(401).json({
        ok: false,
        message: 'Invalid email or password.',
        error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
      });
    }

    const user = sanitizeUser(row);
    const token = signToken(user);

    return res.json({
      ok: true,
      message: 'Signed in successfully.',
      data: { user, token },
      user,
      token,
    });
  });

  router.get('/me', (req, res) => {
    const decoded = verifyToken(extractBearerToken(req));
    if (!decoded) {
      return res.status(401).json({
        ok: false,
        message: 'Unauthorized',
        error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session token.' },
      });
    }

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(decoded.sub);
    if (!row) {
      return res.status(404).json({
        ok: false,
        message: 'User not found.',
        error: { code: 'NOT_FOUND', message: 'User not found.' },
      });
    }

    const user = sanitizeUser(row);
    return res.json({ ok: true, data: { user }, user });
  });

  router.patch('/profile', (req, res) => {
    const decoded = verifyToken(extractBearerToken(req));
    if (!decoded) {
      return res.status(401).json({
        ok: false,
        message: 'Unauthorized',
        error: { code: 'UNAUTHORIZED', message: 'Invalid or expired session token.' },
      });
    }

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(decoded.sub);
    if (!row) {
      return res.status(404).json({
        ok: false,
        message: 'User not found.',
        error: { code: 'NOT_FOUND', message: 'User not found.' },
      });
    }

    const body = req.body || {};
    const name = body.name !== undefined ? String(body.name).trim() : row.name;
    const email = body.email !== undefined ? String(body.email).trim().toLowerCase() : row.email;
    if (!name || !email || !email.includes('@')) {
      return res.status(400).json({
        ok: false,
        message: 'Valid name and email are required.',
        error: { code: 'VALIDATION_ERROR', message: 'Valid name and email are required.' },
      });
    }

    const conflict = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, row.id);
    if (conflict) {
      return res.status(409).json({
        ok: false,
        message: 'That email is already in use by another account.',
        error: { code: 'EMAIL_EXISTS', message: 'That email is already in use by another account.' },
      });
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE users SET name = ?, email = ?, updated_at = ? WHERE id = ?').run(name, email, now, row.id);

    const updated = sanitizeUser(db.prepare('SELECT * FROM users WHERE id = ?').get(row.id));
    const token = signToken(updated);
    return res.json({
      ok: true,
      message: 'Profile updated successfully.',
      data: { user: updated, token },
      user: updated,
      token,
    });
  });

  return router;
}

module.exports = { createAuthRouter };
