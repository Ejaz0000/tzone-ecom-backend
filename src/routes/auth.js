const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const multer = require('multer');
const upload = multer();
const db = require('../config/database');
const { authenticate, optionalAuth, generateToken } = require('../middleware/auth');
const { successResponse, errorResponse, createdResponse, badRequestResponse, notFoundResponse, unauthorizedResponse } = require('../utils/response');

// POST /api/auth/register/
router.post('/register', upload.none(), (req, res) => {
  try {
    const { email, name, password, phone } = req.body;

    if (!email || !name || !password) {
      return badRequestResponse(res, { message: 'Email, name, and password are required' });
    }

    const existing = db.prepare('SELECT id FROM accounts_user WHERE email = ?').get(email.toLowerCase());
    if (existing) {
      return badRequestResponse(res, {
        message: 'Registration failed',
        errors: { email: ['User with this email already exists.'] },
      });
    }

    if (password.length < 8) {
      return badRequestResponse(res, {
        message: 'Registration failed',
        errors: { password: ['Password must be at least 8 characters.'] },
      });
    }

    const hashedPassword = bcrypt.hashSync(password, 12);
    const now = new Date().toISOString();

    const result = db.prepare(`
      INSERT INTO accounts_user (email, name, phone, password, is_active, is_staff, is_superuser, date_joined, last_login)
      VALUES (?, ?, ?, ?, 1, 0, 0, ?, ?)
    `).run(email.toLowerCase(), name, phone || '', hashedPassword, now, now);

    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(result.lastInsertRowid);
    const token = generateToken(user);

    return createdResponse(res, {
      data: {
        user: formatUser(user),
        token,
      },
      message: 'User registered successfully',
    });
  } catch (err) {
    console.error('Register error:', err);
    return errorResponse(res, { message: 'Registration failed', statusCode: 500 });
  }
});

// POST /api/auth/login/
router.post('/login', upload.none(), (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return badRequestResponse(res, { message: 'Email and password are required' });
    }

    const user = db.prepare('SELECT * FROM accounts_user WHERE email = ?').get(email.toLowerCase());

    if (!user || !bcrypt.compareSync(password, user.password)) {
      return unauthorizedResponse(res, { message: 'Invalid credentials' });
    }

    if (!user.is_active) {
      return unauthorizedResponse(res, { message: 'User account is disabled' });
    }

    // Update last_login
    db.prepare('UPDATE accounts_user SET last_login = ? WHERE id = ?').run(new Date().toISOString(), user.id);

    const token = generateToken(user);

    return successResponse(res, {
      data: {
        user: formatUser(user),
        token,
      },
      message: 'Login successful',
    });
  } catch (err) {
    console.error('Login error:', err);
    return errorResponse(res, { message: 'Login failed', statusCode: 500 });
  }
});

// GET /api/auth/profile/
router.get('/profile', authenticate, (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(req.user.id);
    const addresses = db.prepare('SELECT * FROM accounts_address WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);

    return successResponse(res, {
      data: {
        ...formatUser(user),
        addresses: addresses.map(formatAddress),
      },
      message: 'Profile retrieved successfully',
    });
  } catch (err) {
    console.error('Profile error:', err);
    return errorResponse(res, { message: 'Failed to retrieve profile', statusCode: 500 });
  }
});

// PATCH /api/auth/profile/
router.patch('/profile', authenticate, upload.none(), (req, res) => {
  try {
    const { name, phone } = req.body;
    const updates = [];
    const params = [];

    if (name !== undefined) { updates.push('name = ?'); params.push(name); }
    if (phone !== undefined) { updates.push('phone = ?'); params.push(phone); }

    if (updates.length > 0) {
      params.push(req.user.id);
      db.prepare(`UPDATE accounts_user SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }

    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(req.user.id);
    const addresses = db.prepare('SELECT * FROM accounts_address WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);

    return successResponse(res, {
      data: {
        ...formatUser(user),
        addresses: addresses.map(formatAddress),
      },
      message: 'Profile updated successfully',
    });
  } catch (err) {
    console.error('Profile update error:', err);
    return errorResponse(res, { message: 'Profile update failed', statusCode: 500 });
  }
});

// POST /api/auth/change-password/
router.post('/change-password', authenticate, upload.none(), (req, res) => {
  try {
    const { old_password, new_password } = req.body;

    if (!old_password || !new_password) {
      return badRequestResponse(res, { message: 'Old and new password are required' });
    }

    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(req.user.id);
    if (!bcrypt.compareSync(old_password, user.password)) {
      return badRequestResponse(res, {
        message: 'Password change failed',
        errors: { old_password: ['Incorrect password'] },
      });
    }

    if (old_password === new_password) {
      return badRequestResponse(res, {
        message: 'Password change failed',
        errors: { new_password: ['New password must be different from old password'] },
      });
    }

    if (new_password.length < 8) {
      return badRequestResponse(res, {
        message: 'Password change failed',
        errors: { new_password: ['Password must be at least 8 characters'] },
      });
    }

    const hashed = bcrypt.hashSync(new_password, 12);
    db.prepare('UPDATE accounts_user SET password = ? WHERE id = ?').run(hashed, req.user.id);

    return successResponse(res, { message: 'Password changed successfully' });
  } catch (err) {
    console.error('Change password error:', err);
    return errorResponse(res, { message: 'Password change failed', statusCode: 500 });
  }
});

// GET /api/auth/addresses/
router.get('/addresses', authenticate, (req, res) => {
  try {
    const addresses = db.prepare('SELECT * FROM accounts_address WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
    return successResponse(res, {
      data: addresses.map(formatAddress),
      message: 'Addresss retrieved successfully',
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to retrieve addresses', statusCode: 500 });
  }
});

// POST /api/auth/addresses/
router.post('/addresses', authenticate, upload.none(), (req, res) => {
  try {
    const { label, street, city, state, postal_code, country, phone, address_type, is_default_billing, is_default_shipping } = req.body;

    if (!label || !street || !city || !state || !postal_code || !phone) {
      return badRequestResponse(res, { message: 'All address fields are required' });
    }

    // If setting as default, unset others
    if (is_default_billing) {
      db.prepare('UPDATE accounts_address SET is_default_billing = 0 WHERE user_id = ? AND is_default_billing = 1').run(req.user.id);
    }
    if (is_default_shipping) {
      db.prepare('UPDATE accounts_address SET is_default_shipping = 0 WHERE user_id = ? AND is_default_shipping = 1').run(req.user.id);
    }

    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO accounts_address (user_id, label, street, city, state, postal_code, country, phone, address_type, is_default_billing, is_default_shipping, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.user.id, label, street, city, state, postal_code,
      country || 'Bangladesh', phone, address_type || 'shipping',
      is_default_billing ? 1 : 0, is_default_shipping ? 1 : 0, now, now
    );

    const address = db.prepare('SELECT * FROM accounts_address WHERE id = ?').get(result.lastInsertRowid);
    return createdResponse(res, { data: formatAddress(address), message: 'Address created successfully' });
  } catch (err) {
    console.error('Address create error:', err);
    return errorResponse(res, { message: 'Address creation failed', statusCode: 500 });
  }
});

// GET /api/auth/addresses/:id/
router.get('/addresses/:id', authenticate, (req, res) => {
  try {
    const address = db.prepare('SELECT * FROM accounts_address WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!address) return notFoundResponse(res, { message: 'Address not found' });
    return successResponse(res, { data: formatAddress(address), message: 'Address retrieved successfully' });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to retrieve address', statusCode: 500 });
  }
});

// PATCH /api/auth/addresses/:id/
router.patch('/addresses/:id', authenticate, upload.none(), (req, res) => {
  try {
    const address = db.prepare('SELECT * FROM accounts_address WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!address) return notFoundResponse(res, { message: 'Address not found' });

    const { label, street, city, state, postal_code, country, phone, address_type, is_default_billing, is_default_shipping } = req.body;

    if (is_default_billing && !address.is_default_billing) {
      db.prepare('UPDATE accounts_address SET is_default_billing = 0 WHERE user_id = ? AND is_default_billing = 1 AND id != ?').run(req.user.id, address.id);
    }
    if (is_default_shipping && !address.is_default_shipping) {
      db.prepare('UPDATE accounts_address SET is_default_shipping = 0 WHERE user_id = ? AND is_default_shipping = 1 AND id != ?').run(req.user.id, address.id);
    }

    const now = new Date().toISOString();
    db.prepare(`
      UPDATE accounts_address SET label = ?, street = ?, city = ?, state = ?, postal_code = ?, country = ?, phone = ?, address_type = ?, is_default_billing = ?, is_default_shipping = ?, updated_at = ?
      WHERE id = ? AND user_id = ?
    `).run(
      label ?? address.label, street ?? address.street, city ?? address.city,
      state ?? address.state, postal_code ?? address.postal_code,
      country ?? address.country, phone ?? address.phone,
      address_type ?? address.address_type,
      is_default_billing !== undefined ? (is_default_billing ? 1 : 0) : address.is_default_billing,
      is_default_shipping !== undefined ? (is_default_shipping ? 1 : 0) : address.is_default_shipping,
      now, address.id, req.user.id
    );

    const updated = db.prepare('SELECT * FROM accounts_address WHERE id = ?').get(address.id);
    return successResponse(res, { data: formatAddress(updated), message: 'Address updated successfully' });
  } catch (err) {
    console.error('Address update error:', err);
    return errorResponse(res, { message: 'Address update failed', statusCode: 500 });
  }
});

// DELETE /api/auth/addresses/:id/
router.delete('/addresses/:id', authenticate, (req, res) => {
  try {
    const address = db.prepare('SELECT * FROM accounts_address WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!address) return notFoundResponse(res, { message: 'Address not found' });
    db.prepare('DELETE FROM accounts_address WHERE id = ?').run(address.id);
    return successResponse(res, { message: 'Address deleted successfully' });
  } catch (err) {
    return errorResponse(res, { message: 'Address deletion failed', statusCode: 500 });
  }
});

// POST /api/auth/forgot-password/
router.post('/forgot-password', upload.none(), (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return badRequestResponse(res, { message: 'Email is required' });

    const user = db.prepare('SELECT * FROM accounts_user WHERE email = ?').get(email.toLowerCase());

    // Always return success to prevent email enumeration
    if (!user) {
      return successResponse(res, {
        message: 'If an account exists with this email, you will receive a password reset link shortly.',
      });
    }

    // Invalidate old tokens
    db.prepare('UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0').run(user.id);

    // Generate new token
    const token = crypto.randomBytes(32).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000); // 1 hour

    db.prepare(`
      INSERT INTO password_reset_tokens (user_id, token, created_at, expires_at, used)
      VALUES (?, ?, ?, ?, 0)
    `).run(user.id, token, now.toISOString(), expiresAt.toISOString());

    // In production, send email here
    console.log(`Password reset link: ${process.env.FRONTEND_URL}/reset-password?token=${token}`);

    return successResponse(res, {
      message: 'If an account exists with this email, you will receive a password reset link shortly.',
    });
  } catch (err) {
    console.error('Forgot password error:', err);
    return errorResponse(res, { message: 'Failed to process request', statusCode: 500 });
  }
});

// POST /api/auth/verify-reset-token/
router.post('/verify-reset-token', upload.none(), (req, res) => {
  try {
    const { token } = req.body;
    if (!token) return badRequestResponse(res, { message: 'Token is required' });

    const resetToken = db.prepare(`
      SELECT prt.*, u.email FROM password_reset_tokens prt
      JOIN accounts_user u ON u.id = prt.user_id
      WHERE prt.token = ? AND prt.used = 0 AND prt.expires_at > ?
    `).get(token, new Date().toISOString());

    if (!resetToken) {
      return badRequestResponse(res, { message: 'Invalid or expired token' });
    }

    return successResponse(res, {
      data: { valid: true, email: resetToken.email },
      message: 'Token is valid',
    });
  } catch (err) {
    return errorResponse(res, { message: 'Token verification failed', statusCode: 500 });
  }
});

// POST /api/auth/reset-password/
router.post('/reset-password', upload.none(), (req, res) => {
  try {
    const { token, new_password, confirm_password } = req.body;

    if (!token || !new_password || !confirm_password) {
      return badRequestResponse(res, { message: 'All fields are required' });
    }

    if (new_password !== confirm_password) {
      return badRequestResponse(res, {
        message: 'Password reset failed',
        errors: { confirm_password: ['Passwords do not match'] },
      });
    }

    if (new_password.length < 8) {
      return badRequestResponse(res, {
        message: 'Password reset failed',
        errors: { new_password: ['Password must be at least 8 characters'] },
      });
    }

    const resetToken = db.prepare(`
      SELECT * FROM password_reset_tokens WHERE token = ? AND used = 0 AND expires_at > ?
    `).get(token, new Date().toISOString());

    if (!resetToken) {
      return badRequestResponse(res, { message: 'Invalid or expired token' });
    }

    const hashed = bcrypt.hashSync(new_password, 12);
    db.prepare('UPDATE accounts_user SET password = ? WHERE id = ?').run(hashed, resetToken.user_id);
    db.prepare('UPDATE password_reset_tokens SET used = 1 WHERE user_id = ?').run(resetToken.user_id);

    const user = db.prepare('SELECT email FROM accounts_user WHERE id = ?').get(resetToken.user_id);

    return successResponse(res, {
      data: { email: user.email },
      message: 'Password reset successfully. You can now login with your new password.',
    });
  } catch (err) {
    console.error('Reset password error:', err);
    return errorResponse(res, { message: 'Password reset failed', statusCode: 500 });
  }
});

// Helper formatters
function formatUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    phone: user.phone || '',
    date_joined: user.date_joined,
    is_staff: !!user.is_staff,
    is_active: !!user.is_active,
  };
}

function formatAddress(addr) {
  return {
    id: addr.id,
    label: addr.label,
    street: addr.street,
    city: addr.city,
    state: addr.state,
    postal_code: addr.postal_code,
    country: addr.country,
    phone: addr.phone,
    address_type: addr.address_type,
    is_default_billing: !!addr.is_default_billing,
    is_default_shipping: !!addr.is_default_shipping,
    created_at: addr.created_at,
  };
}

module.exports = router;
