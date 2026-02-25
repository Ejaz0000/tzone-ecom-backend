const jwt = require('jsonwebtoken');
const db = require('../config/database');

const JWT_SECRET = process.env.JWT_SECRET || 'your-super-secret-jwt-key';

/**
 * Authenticate JWT token - Required auth
 */
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      status: false,
      status_code: 401,
      message: 'Authentication required',
      data: {},
    });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(decoded.user_id);
    if (!user || !user.is_active) {
      return res.status(401).json({
        status: false,
        status_code: 401,
        message: 'Invalid or expired token',
        data: {},
      });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({
      status: false,
      status_code: 401,
      message: 'Invalid or expired token',
      data: {},
    });
  }
}

/**
 * Optional auth - sets req.user if token present, continues otherwise
 */
function optionalAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(decoded.user_id);
      if (user && user.is_active) {
        req.user = user;
      }
    } catch (err) {
      // Ignore invalid tokens for optional auth
    }
  }
  next();
}

/**
 * Admin required middleware
 */
function adminRequired(req, res, next) {
  if (!req.user || !req.user.is_staff) {
    return res.status(403).json({
      status: false,
      status_code: 403,
      message: 'Admin access required',
      data: {},
    });
  }
  next();
}

/**
 * Generate JWT token for user
 */
function generateToken(user) {
  return jwt.sign(
    { user_id: user.id, email: user.email },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

module.exports = { authenticate, optionalAuth, adminRequired, generateToken };
