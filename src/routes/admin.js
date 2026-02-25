const express = require('express');
const router = express.Router();
const db = require('../config/database');
const bcrypt = require('bcryptjs');
const { authenticate, adminRequired, generateToken } = require('../middleware/auth');
const { successResponse, createdResponse, badRequestResponse, notFoundResponse, errorResponse } = require('../utils/response');
const { buildAbsoluteUri, slugify } = require('../utils/helpers');
const { uploadProductImage, uploadCategoryImage, uploadBrandLogo, uploadBannerImage, filePathToUrl } = require('../middleware/upload');

// All admin routes require auth + staff
router.use(authenticate);
router.use(adminRequired);

// ============================================================================
// DASHBOARD
// ============================================================================
router.get('/dashboard', (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const totalOrders = db.prepare('SELECT COUNT(*) as count FROM orders').get().count;
    const totalCustomers = db.prepare('SELECT COUNT(*) as count FROM accounts_user WHERE is_staff = 0').get().count;
    const todaysOrders = db.prepare("SELECT COUNT(*) as count FROM orders WHERE date(created_at) = ?").get(today).count;
    const totalProducts = db.prepare('SELECT COUNT(*) as count FROM products WHERE is_active = 1').get().count;

    // Top selling products
    const topSelling = db.prepare(`
      SELECT p.id, p.title, p.slug, SUM(oi.quantity) as total_sold
      FROM products p
      JOIN order_items oi ON p.id = oi.product_id
      GROUP BY p.id
      HAVING total_sold > 0
      ORDER BY total_sold DESC
      LIMIT 5
    `).all();

    // Low stock products
    const lowStock = db.prepare(`
      SELECT pv.id, pv.sku, pv.stock, pv.is_active, p.title as product_title
      FROM product_variants pv
      JOIN products p ON pv.product_id = p.id
      WHERE pv.stock <= 10 AND pv.is_active = 1
      ORDER BY pv.stock ASC
      LIMIT 10
    `).all();

    return successResponse(res, {
      data: {
        total_orders: totalOrders,
        total_customers: totalCustomers,
        todays_orders: todaysOrders,
        total_products: totalProducts,
        top_selling_products: topSelling,
        low_stock_products: lowStock,
      },
      message: 'Dashboard data retrieved successfully',
    });
  } catch (err) {
    console.error('Dashboard error:', err);
    return errorResponse(res, { message: 'Failed to get dashboard data', statusCode: 500 });
  }
});

// ============================================================================
// USER MANAGEMENT
// ============================================================================
router.get('/users', (req, res) => {
  try {
    let sql = 'SELECT * FROM accounts_user WHERE 1=1';
    const params = [];

    if (req.query.search) {
      sql += ' AND (email LIKE ? OR name LIKE ? OR phone LIKE ?)';
      const s = `%${req.query.search}%`;
      params.push(s, s, s);
    }
    if (req.query.is_staff !== undefined && req.query.is_staff !== '') {
      sql += ' AND is_staff = ?';
      params.push(req.query.is_staff === 'true' ? 1 : 0);
    }
    if (req.query.is_active !== undefined && req.query.is_active !== '') {
      sql += ' AND is_active = ?';
      params.push(req.query.is_active === 'true' ? 1 : 0);
    }
    sql += ' ORDER BY date_joined DESC';

    const users = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: users.map(u => ({
        id: u.id, email: u.email, name: u.name, phone: u.phone || '',
        is_staff: !!u.is_staff, is_active: !!u.is_active, is_superuser: !!u.is_superuser,
        date_joined: u.date_joined, last_login: u.last_login,
      })),
      message: 'Users retrieved successfully',
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get users', statusCode: 500 });
  }
});

router.post('/users', (req, res) => {
  try {
    const { email, name, phone, password, is_staff, is_active } = req.body;
    if (!email || !name || !password) {
      return badRequestResponse(res, { message: 'Email, name, and password are required' });
    }
    const existing = db.prepare('SELECT id FROM accounts_user WHERE email = ?').get(email.toLowerCase());
    if (existing) return badRequestResponse(res, { message: 'A user with this email already exists' });

    const hashed = bcrypt.hashSync(password, 12);
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO accounts_user (email, name, phone, password, is_staff, is_active, is_superuser, date_joined, last_login)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(email.toLowerCase(), name, phone || '', hashed, is_staff ? 1 : 0, is_active !== false ? 1 : 0, now, now);

    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(result.lastInsertRowid);
    return createdResponse(res, { data: formatAdminUser(user), message: `User "${name}" created successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to create user', statusCode: 500 });
  }
});

router.get('/users/:id', (req, res) => {
  const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(req.params.id);
  if (!user) return notFoundResponse(res, { message: 'User not found' });
  return successResponse(res, { data: formatAdminUser(user) });
});

router.patch('/users/:id', (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(req.params.id);
    if (!user) return notFoundResponse(res, { message: 'User not found' });

    const { name, email, phone, is_staff, is_active, new_password } = req.body;
    const updates = [];
    const params = [];

    if (name !== undefined) { updates.push('name = ?'); params.push(name); }
    if (email !== undefined) { updates.push('email = ?'); params.push(email.toLowerCase()); }
    if (phone !== undefined) { updates.push('phone = ?'); params.push(phone); }
    if (is_staff !== undefined) { updates.push('is_staff = ?'); params.push(is_staff ? 1 : 0); }
    if (is_active !== undefined) { updates.push('is_active = ?'); params.push(is_active ? 1 : 0); }
    if (new_password) { updates.push('password = ?'); params.push(bcrypt.hashSync(new_password, 12)); }

    if (updates.length) {
      params.push(user.id);
      db.prepare(`UPDATE accounts_user SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    }

    const updated = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(user.id);
    return successResponse(res, { data: formatAdminUser(updated), message: `User "${updated.name}" updated successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update user', statusCode: 500 });
  }
});

router.delete('/users/:id', (req, res) => {
  try {
    const user = db.prepare('SELECT * FROM accounts_user WHERE id = ?').get(req.params.id);
    if (!user) return notFoundResponse(res, { message: 'User not found' });
    if (user.id === req.user.id) return badRequestResponse(res, { message: 'You cannot delete your own account.' });
    db.prepare('DELETE FROM accounts_user WHERE id = ?').run(user.id);
    return successResponse(res, { message: `User "${user.name}" (${user.email}) deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete user', statusCode: 500 });
  }
});

// ============================================================================
// CATEGORY MANAGEMENT
// ============================================================================
router.get('/categories', (req, res) => {
  try {
    let sql = 'SELECT c.*, pc.name as parent_name FROM categories c LEFT JOIN categories pc ON c.parent_id = pc.id WHERE 1=1';
    const params = [];
    if (req.query.search) { sql += ' AND c.name LIKE ?'; params.push(`%${req.query.search}%`); }
    if (req.query.is_active !== undefined && req.query.is_active !== '') {
      sql += ' AND c.is_active = ?'; params.push(req.query.is_active === 'true' ? 1 : 0);
    }
    if (req.query.parent) {
      if (req.query.parent === 'none') sql += ' AND c.parent_id IS NULL';
      else { sql += ' AND c.parent_id = ?'; params.push(parseInt(req.query.parent)); }
    }
    sql += ' ORDER BY c.display_order, c.name';
    const categories = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: categories.map(c => ({
        id: c.id, name: c.name, slug: c.slug, description: c.description,
        image: c.image ? buildAbsoluteUri(req, c.image) : null,
        parent_id: c.parent_id, parent_name: c.parent_name,
        is_active: !!c.is_active, display_order: c.display_order,
        created_at: c.created_at, updated_at: c.updated_at,
        products_count: db.prepare('SELECT COUNT(*) as c FROM products WHERE category_id = ?').get(c.id).c,
        children_count: db.prepare('SELECT COUNT(*) as c FROM categories WHERE parent_id = ?').get(c.id).c,
      })),
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get categories', statusCode: 500 });
  }
});

router.post('/categories', uploadCategoryImage.single('image'), (req, res) => {
  try {
    const { name, description, parent_id, is_active, display_order } = req.body;
    if (!name) return badRequestResponse(res, { message: 'Category name is required' });
    const slug = req.body.slug || slugify(name);
    const existing = db.prepare('SELECT id FROM categories WHERE slug = ?').get(slug);
    if (existing) return badRequestResponse(res, { message: 'A category with this slug already exists' });

    const imagePath = req.file ? filePathToUrl(req.file.path) : null;
    const now = new Date().toISOString();

    const result = db.prepare(`
      INSERT INTO categories (name, slug, parent_id, description, image, is_active, display_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, slug, parent_id || null, description || '', imagePath, is_active !== 'false' ? 1 : 0, parseInt(display_order) || 0, now, now);

    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(result.lastInsertRowid);
    return createdResponse(res, { data: cat, message: `Category "${name}" created successfully!` });
  } catch (err) {
    console.error('Category create error:', err);
    return errorResponse(res, { message: 'Failed to create category', statusCode: 500 });
  }
});

router.get('/categories/:id', (req, res) => {
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
  if (!cat) return notFoundResponse(res, { message: 'Category not found' });
  cat.image = cat.image ? buildAbsoluteUri(req, cat.image) : null;
  return successResponse(res, { data: cat });
});

router.patch('/categories/:id', uploadCategoryImage.single('image'), (req, res) => {
  try {
    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
    if (!cat) return notFoundResponse(res, { message: 'Category not found' });

    const { name, slug, description, parent_id, is_active, display_order } = req.body;
    const newSlug = slug || (name ? slugify(name) : cat.slug);
    const imagePath = req.file ? filePathToUrl(req.file.path) : cat.image;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE categories SET name = ?, slug = ?, parent_id = ?, description = ?, image = ?, is_active = ?, display_order = ?, updated_at = ?
      WHERE id = ?
    `).run(
      name || cat.name, newSlug, parent_id !== undefined ? (parent_id || null) : cat.parent_id,
      description !== undefined ? description : cat.description, imagePath,
      is_active !== undefined ? (is_active === 'true' || is_active === true ? 1 : 0) : cat.is_active,
      display_order !== undefined ? parseInt(display_order) : cat.display_order, now, cat.id
    );

    const updated = db.prepare('SELECT * FROM categories WHERE id = ?').get(cat.id);
    updated.image = updated.image ? buildAbsoluteUri(req, updated.image) : null;
    return successResponse(res, { data: updated, message: `Category "${updated.name}" updated successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update category', statusCode: 500 });
  }
});

router.delete('/categories/:id', (req, res) => {
  try {
    const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
    if (!cat) return notFoundResponse(res, { message: 'Category not found' });
    db.prepare('DELETE FROM categories WHERE id = ?').run(cat.id);
    return successResponse(res, { message: `Category "${cat.name}" deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete category', statusCode: 500 });
  }
});

// ============================================================================
// BRAND MANAGEMENT
// ============================================================================
router.get('/brands', (req, res) => {
  try {
    let sql = 'SELECT * FROM brands WHERE 1=1';
    const params = [];
    if (req.query.search) { sql += ' AND name LIKE ?'; params.push(`%${req.query.search}%`); }
    if (req.query.is_active !== undefined && req.query.is_active !== '') {
      sql += ' AND is_active = ?'; params.push(req.query.is_active === 'true' ? 1 : 0);
    }
    sql += ' ORDER BY name';
    const brands = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: brands.map(b => ({
        ...b, logo: b.logo ? buildAbsoluteUri(req, b.logo) : null,
        is_active: !!b.is_active,
        products_count: db.prepare('SELECT COUNT(*) as c FROM products WHERE brand_id = ?').get(b.id).c,
      })),
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get brands', statusCode: 500 });
  }
});

router.post('/brands', uploadBrandLogo.single('logo'), (req, res) => {
  try {
    const { name, description, website, is_active } = req.body;
    if (!name) return badRequestResponse(res, { message: 'Brand name is required' });
    const slug = req.body.slug || slugify(name);
    const existing = db.prepare('SELECT id FROM brands WHERE slug = ?').get(slug);
    if (existing) return badRequestResponse(res, { message: 'A brand with this slug already exists' });

    const logoPath = req.file ? filePathToUrl(req.file.path) : null;
    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO brands (name, slug, description, logo, website, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, slug, description || '', logoPath, website || '', is_active !== 'false' ? 1 : 0, now, now);

    const brand = db.prepare('SELECT * FROM brands WHERE id = ?').get(result.lastInsertRowid);
    return createdResponse(res, { data: brand, message: `Brand "${name}" created successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to create brand', statusCode: 500 });
  }
});

router.get('/brands/:id', (req, res) => {
  const brand = db.prepare('SELECT * FROM brands WHERE id = ?').get(req.params.id);
  if (!brand) return notFoundResponse(res, { message: 'Brand not found' });
  brand.logo = brand.logo ? buildAbsoluteUri(req, brand.logo) : null;
  return successResponse(res, { data: brand });
});

router.patch('/brands/:id', uploadBrandLogo.single('logo'), (req, res) => {
  try {
    const brand = db.prepare('SELECT * FROM brands WHERE id = ?').get(req.params.id);
    if (!brand) return notFoundResponse(res, { message: 'Brand not found' });

    const { name, slug, description, website, is_active } = req.body;
    const newSlug = slug || (name ? slugify(name) : brand.slug);
    const logoPath = req.file ? filePathToUrl(req.file.path) : brand.logo;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE brands SET name = ?, slug = ?, description = ?, logo = ?, website = ?, is_active = ?, updated_at = ?
      WHERE id = ?
    `).run(
      name || brand.name, newSlug, description !== undefined ? description : brand.description,
      logoPath, website !== undefined ? website : brand.website,
      is_active !== undefined ? (is_active === 'true' || is_active === true ? 1 : 0) : brand.is_active,
      now, brand.id
    );

    const updated = db.prepare('SELECT * FROM brands WHERE id = ?').get(brand.id);
    updated.logo = updated.logo ? buildAbsoluteUri(req, updated.logo) : null;
    return successResponse(res, { data: updated, message: `Brand "${updated.name}" updated successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update brand', statusCode: 500 });
  }
});

router.delete('/brands/:id', (req, res) => {
  try {
    const brand = db.prepare('SELECT * FROM brands WHERE id = ?').get(req.params.id);
    if (!brand) return notFoundResponse(res, { message: 'Brand not found' });
    db.prepare('DELETE FROM brands WHERE id = ?').run(brand.id);
    return successResponse(res, { message: `Brand "${brand.name}" deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete brand', statusCode: 500 });
  }
});

// ============================================================================
// PRODUCT MANAGEMENT
// ============================================================================
router.get('/products', (req, res) => {
  try {
    let sql = `SELECT p.*, c.name as category_name, b.name as brand_name
               FROM products p LEFT JOIN categories c ON p.category_id = c.id LEFT JOIN brands b ON p.brand_id = b.id WHERE 1=1`;
    const params = [];
    if (req.query.search) { sql += ' AND p.title LIKE ?'; params.push(`%${req.query.search}%`); }
    if (req.query.is_active !== undefined && req.query.is_active !== '') {
      sql += ' AND p.is_active = ?'; params.push(req.query.is_active === 'true' ? 1 : 0);
    }
    if (req.query.category) { sql += ' AND p.category_id = ?'; params.push(parseInt(req.query.category)); }
    if (req.query.brand) { sql += ' AND p.brand_id = ?'; params.push(parseInt(req.query.brand)); }
    sql += ' ORDER BY p.created_at DESC';

    const products = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: products.map(p => {
        const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(p.id);
        const variantCount = db.prepare('SELECT COUNT(*) as c FROM product_variants WHERE product_id = ?').get(p.id).c;
        return {
          id: p.id, title: p.title, slug: p.slug,
          category: p.category_name ? { id: p.category_id, name: p.category_name } : null,
          brand: p.brand_name ? { id: p.brand_id, name: p.brand_name } : null,
          price: p.price, sale_price: p.sale_price, stock: p.stock,
          is_active: !!p.is_active, authentic: !!p.authentic,
          primary_image: img ? buildAbsoluteUri(req, img.image) : null,
          variant_count: variantCount,
          created_at: p.created_at,
        };
      }),
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get products', statusCode: 500 });
  }
});

router.post('/products', uploadProductImage.array('images', 20), (req, res) => {
  try {
    const { title, description, category_id, brand_id, price, sale_price, stock, low_stock_threshold, weight, length, width, height, is_active, authentic, meta_title, meta_description } = req.body;
    if (!title) return badRequestResponse(res, { message: 'Product title is required' });

    const slug = req.body.slug || slugify(title);
    const now = new Date().toISOString();

    const result = db.prepare(`
      INSERT INTO products (title, slug, brand_id, category_id, description, price, sale_price, stock, low_stock_threshold, weight, length, width, height, is_active, authentic, meta_title, meta_description, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      title, slug, brand_id || null, category_id || null, description || '',
      parseFloat(price) || 0, sale_price ? parseFloat(sale_price) : null,
      parseInt(stock) || 0, parseInt(low_stock_threshold) || 5,
      weight ? parseFloat(weight) : null, length ? parseFloat(length) : null,
      width ? parseFloat(width) : null, height ? parseFloat(height) : null,
      is_active !== 'false' ? 1 : 0, authentic !== 'false' ? 1 : 0,
      meta_title || '', meta_description || '', now, now
    );

    const productId = result.lastInsertRowid;

    // Handle images
    if (req.files && req.files.length) {
      const positions = req.body.image_positions ? (Array.isArray(req.body.image_positions) ? req.body.image_positions : [req.body.image_positions]) : [];
      req.files.forEach((file, idx) => {
        const position = positions[idx] !== undefined ? parseInt(positions[idx]) : idx;
        db.prepare(`
          INSERT INTO product_images (product_id, image, alt_text, position, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(productId, filePathToUrl(file.path), `${title} - Image ${position + 1}`, position, now);
      });
    }

    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    return createdResponse(res, { data: product, message: `Product "${title}" created successfully!` });
  } catch (err) {
    console.error('Product create error:', err);
    return errorResponse(res, { message: 'Failed to create product', statusCode: 500 });
  }
});

router.get('/products/:id', (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
    if (!p) return notFoundResponse(res, { message: 'Product not found' });
    const images = db.prepare('SELECT * FROM product_images WHERE product_id = ? ORDER BY position').all(p.id);
    const variants = db.prepare('SELECT * FROM product_variants WHERE product_id = ?').all(p.id);
    const cat = p.category_id ? db.prepare('SELECT id, name FROM categories WHERE id = ?').get(p.category_id) : null;
    const brand = p.brand_id ? db.prepare('SELECT id, name FROM brands WHERE id = ?').get(p.brand_id) : null;

    return successResponse(res, {
      data: {
        ...p, is_active: !!p.is_active, authentic: !!p.authentic,
        category: cat, brand,
        images: images.map(i => ({ ...i, image: buildAbsoluteUri(req, i.image) })),
        variants: variants.map(v => ({ ...v, is_active: !!v.is_active })),
      },
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get product', statusCode: 500 });
  }
});

router.patch('/products/:id', uploadProductImage.array('images', 20), (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
    if (!p) return notFoundResponse(res, { message: 'Product not found' });

    const { title, slug, description, category_id, brand_id, price, sale_price, stock, low_stock_threshold, weight, length, width, height, is_active, authentic, meta_title, meta_description, delete_images } = req.body;
    const newSlug = slug || (title ? slugify(title) : p.slug);
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE products SET title = ?, slug = ?, brand_id = ?, category_id = ?, description = ?, price = ?, sale_price = ?, stock = ?, low_stock_threshold = ?, weight = ?, length = ?, width = ?, height = ?, is_active = ?, authentic = ?, meta_title = ?, meta_description = ?, updated_at = ?
      WHERE id = ?
    `).run(
      title || p.title, newSlug, brand_id !== undefined ? (brand_id || null) : p.brand_id,
      category_id !== undefined ? (category_id || null) : p.category_id,
      description !== undefined ? description : p.description,
      price !== undefined ? parseFloat(price) : p.price,
      sale_price !== undefined ? (sale_price ? parseFloat(sale_price) : null) : p.sale_price,
      stock !== undefined ? parseInt(stock) : p.stock,
      low_stock_threshold !== undefined ? parseInt(low_stock_threshold) : p.low_stock_threshold,
      weight !== undefined ? (weight ? parseFloat(weight) : null) : p.weight,
      length !== undefined ? (length ? parseFloat(length) : null) : p.length,
      width !== undefined ? (width ? parseFloat(width) : null) : p.width,
      height !== undefined ? (height ? parseFloat(height) : null) : p.height,
      is_active !== undefined ? (is_active === 'true' || is_active === true ? 1 : 0) : p.is_active,
      authentic !== undefined ? (authentic === 'true' || authentic === true ? 1 : 0) : p.authentic,
      meta_title !== undefined ? meta_title : p.meta_title,
      meta_description !== undefined ? meta_description : p.meta_description,
      now, p.id
    );

    // Handle new images
    if (req.files && req.files.length) {
      const positions = req.body.image_positions ? (Array.isArray(req.body.image_positions) ? req.body.image_positions : [req.body.image_positions]) : [];
      req.files.forEach((file, idx) => {
        const maxPos = db.prepare('SELECT MAX(position) as mp FROM product_images WHERE product_id = ?').get(p.id);
        const position = positions[idx] !== undefined ? parseInt(positions[idx]) : (maxPos?.mp ?? -1) + 1;
        db.prepare(`INSERT INTO product_images (product_id, image, alt_text, position, created_at) VALUES (?, ?, ?, ?, ?)`)
          .run(p.id, filePathToUrl(file.path), `${title || p.title} - Image ${position + 1}`, position, now);
      });
    }

    // Delete images
    if (delete_images) {
      const ids = Array.isArray(delete_images) ? delete_images : [delete_images];
      ids.forEach(id => db.prepare('DELETE FROM product_images WHERE id = ? AND product_id = ?').run(parseInt(id), p.id));
    }

    const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(p.id);
    return successResponse(res, { data: updated, message: `Product "${updated.title}" updated successfully!` });
  } catch (err) {
    console.error('Product update error:', err);
    return errorResponse(res, { message: 'Failed to update product', statusCode: 500 });
  }
});

router.delete('/products/:id', (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
    if (!p) return notFoundResponse(res, { message: 'Product not found' });
    db.prepare('DELETE FROM product_images WHERE product_id = ?').run(p.id);
    db.prepare('DELETE FROM product_variants WHERE product_id = ?').run(p.id);
    db.prepare('DELETE FROM products WHERE id = ?').run(p.id);
    return successResponse(res, { message: `Product "${p.title}" deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete product', statusCode: 500 });
  }
});

// ============================================================================
// PRODUCT VARIANT MANAGEMENT
// ============================================================================
router.get('/products/:productId/variants', (req, res) => {
  try {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.productId);
    if (!product) return notFoundResponse(res, { message: 'Product not found' });

    let sql = 'SELECT * FROM product_variants WHERE product_id = ?';
    const params = [product.id];
    if (req.query.search) { sql += ' AND sku LIKE ?'; params.push(`%${req.query.search}%`); }
    if (req.query.status === 'active') { sql += ' AND is_active = 1'; }
    else if (req.query.status === 'inactive') { sql += ' AND is_active = 0'; }
    sql += ' ORDER BY sku';

    const variants = db.prepare(sql).all(...params);
    const result = variants.map(v => {
      const attrs = db.prepare(`
        SELECT av.value, at.name as type FROM variant_attributes va
        JOIN attribute_values av ON va.attribute_value_id = av.id
        JOIN attribute_types at ON av.attribute_type_id = at.id
        WHERE va.product_variant_id = ?
      `).all(v.id);
      return { ...v, is_active: !!v.is_active, attributes: attrs };
    });

    return successResponse(res, { data: { product: { id: product.id, title: product.title }, variants: result } });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get variants', statusCode: 500 });
  }
});

router.post('/products/:productId/variants', (req, res) => {
  try {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.productId);
    if (!product) return notFoundResponse(res, { message: 'Product not found' });

    const { sku, price, sale_price, stock, weight, is_active, attributes } = req.body;
    if (!sku) return badRequestResponse(res, { message: 'SKU is required' });

    const existing = db.prepare('SELECT id FROM product_variants WHERE sku = ?').get(sku);
    if (existing) return badRequestResponse(res, { message: 'A variant with this SKU already exists' });

    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO product_variants (product_id, sku, price, sale_price, stock, weight, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(product.id, sku, parseFloat(price) || 0, sale_price ? parseFloat(sale_price) : null, parseInt(stock) || 0, weight ? parseFloat(weight) : null, is_active !== false ? 1 : 0, now, now);

    const variantId = result.lastInsertRowid;

    // Add attributes
    if (attributes && typeof attributes === 'object') {
      for (const [attrTypeId, attrValueId] of Object.entries(attributes)) {
        if (attrValueId) {
          db.prepare('INSERT INTO variant_attributes (product_variant_id, attribute_value_id) VALUES (?, ?)').run(variantId, parseInt(attrValueId));
        }
      }
    }

    const variant = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(variantId);
    return createdResponse(res, { data: variant, message: `Variant "${sku}" created successfully` });
  } catch (err) {
    console.error('Variant create error:', err);
    return errorResponse(res, { message: 'Failed to create variant', statusCode: 500 });
  }
});

router.patch('/variants/:id', (req, res) => {
  try {
    const v = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(req.params.id);
    if (!v) return notFoundResponse(res, { message: 'Variant not found' });

    const { sku, price, sale_price, stock, weight, is_active, attributes } = req.body;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE product_variants SET sku = ?, price = ?, sale_price = ?, stock = ?, weight = ?, is_active = ?, updated_at = ?
      WHERE id = ?
    `).run(
      sku || v.sku, price !== undefined ? parseFloat(price) : v.price,
      sale_price !== undefined ? (sale_price ? parseFloat(sale_price) : null) : v.sale_price,
      stock !== undefined ? parseInt(stock) : v.stock,
      weight !== undefined ? (weight ? parseFloat(weight) : null) : v.weight,
      is_active !== undefined ? (is_active ? 1 : 0) : v.is_active, now, v.id
    );

    // Update attributes
    if (attributes && typeof attributes === 'object') {
      db.prepare('DELETE FROM variant_attributes WHERE product_variant_id = ?').run(v.id);
      for (const [attrTypeId, attrValueId] of Object.entries(attributes)) {
        if (attrValueId) {
          db.prepare('INSERT INTO variant_attributes (product_variant_id, attribute_value_id) VALUES (?, ?)').run(v.id, parseInt(attrValueId));
        }
      }
    }

    const updated = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(v.id);
    return successResponse(res, { data: updated, message: `Variant "${updated.sku}" updated successfully` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update variant', statusCode: 500 });
  }
});

router.delete('/variants/:id', (req, res) => {
  try {
    const v = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(req.params.id);
    if (!v) return notFoundResponse(res, { message: 'Variant not found' });
    db.prepare('DELETE FROM variant_attributes WHERE product_variant_id = ?').run(v.id);
    db.prepare('DELETE FROM product_variants WHERE id = ?').run(v.id);
    return successResponse(res, { message: `Variant "${v.sku}" deleted successfully` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete variant', statusCode: 500 });
  }
});

// ============================================================================
// ATTRIBUTE MANAGEMENT
// ============================================================================
router.get('/attributes', (req, res) => {
  try {
    let sql = 'SELECT * FROM attribute_types WHERE 1=1';
    const params = [];
    if (req.query.search) { sql += ' AND name LIKE ?'; params.push(`%${req.query.search}%`); }
    sql += ' ORDER BY display_order, name';
    const attrs = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: attrs.map(a => ({
        ...a, values_count: db.prepare('SELECT COUNT(*) as c FROM attribute_values WHERE attribute_type_id = ?').get(a.id).c,
      })),
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get attributes', statusCode: 500 });
  }
});

router.post('/attributes', (req, res) => {
  try {
    const { name, display_order } = req.body;
    if (!name) return badRequestResponse(res, { message: 'Attribute name is required' });
    const slug = req.body.slug || slugify(name);

    const result = db.prepare('INSERT INTO attribute_types (name, slug, display_order) VALUES (?, ?, ?)').run(name, slug, parseInt(display_order) || 0);
    const attr = db.prepare('SELECT * FROM attribute_types WHERE id = ?').get(result.lastInsertRowid);
    return createdResponse(res, { data: attr, message: `Attribute "${name}" created successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to create attribute', statusCode: 500 });
  }
});

router.patch('/attributes/:id', (req, res) => {
  try {
    const attr = db.prepare('SELECT * FROM attribute_types WHERE id = ?').get(req.params.id);
    if (!attr) return notFoundResponse(res, { message: 'Attribute not found' });

    const { name, slug, display_order } = req.body;
    db.prepare('UPDATE attribute_types SET name = ?, slug = ?, display_order = ? WHERE id = ?').run(
      name || attr.name, slug || (name ? slugify(name) : attr.slug), display_order !== undefined ? parseInt(display_order) : attr.display_order, attr.id
    );

    const updated = db.prepare('SELECT * FROM attribute_types WHERE id = ?').get(attr.id);
    return successResponse(res, { data: updated, message: `Attribute "${updated.name}" updated successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update attribute', statusCode: 500 });
  }
});

router.delete('/attributes/:id', (req, res) => {
  try {
    const attr = db.prepare('SELECT * FROM attribute_types WHERE id = ?').get(req.params.id);
    if (!attr) return notFoundResponse(res, { message: 'Attribute not found' });
    db.prepare('DELETE FROM attribute_values WHERE attribute_type_id = ?').run(attr.id);
    db.prepare('DELETE FROM attribute_types WHERE id = ?').run(attr.id);
    return successResponse(res, { message: `Attribute "${attr.name}" deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete attribute', statusCode: 500 });
  }
});

// Attribute Values
router.get('/attributes/:attrId/values', (req, res) => {
  try {
    const attr = db.prepare('SELECT * FROM attribute_types WHERE id = ?').get(req.params.attrId);
    if (!attr) return notFoundResponse(res, { message: 'Attribute not found' });

    let sql = 'SELECT * FROM attribute_values WHERE attribute_type_id = ?';
    const params = [attr.id];
    if (req.query.search) { sql += ' AND value LIKE ?'; params.push(`%${req.query.search}%`); }
    sql += ' ORDER BY display_order, value';

    const values = db.prepare(sql).all(...params);
    return successResponse(res, { data: { attribute: attr, values } });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get attribute values', statusCode: 500 });
  }
});

router.post('/attributes/:attrId/values', (req, res) => {
  try {
    const attr = db.prepare('SELECT * FROM attribute_types WHERE id = ?').get(req.params.attrId);
    if (!attr) return notFoundResponse(res, { message: 'Attribute not found' });

    const { value, display_order } = req.body;
    if (!value) return badRequestResponse(res, { message: 'Value is required' });

    const result = db.prepare('INSERT INTO attribute_values (attribute_type_id, value, display_order) VALUES (?, ?, ?)').run(attr.id, value, parseInt(display_order) || 0);
    const val = db.prepare('SELECT * FROM attribute_values WHERE id = ?').get(result.lastInsertRowid);
    return createdResponse(res, { data: val, message: `Value "${value}" added successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to add value', statusCode: 500 });
  }
});

router.patch('/attribute-values/:id', (req, res) => {
  try {
    const val = db.prepare('SELECT * FROM attribute_values WHERE id = ?').get(req.params.id);
    if (!val) return notFoundResponse(res, { message: 'Value not found' });

    const { value, display_order } = req.body;
    db.prepare('UPDATE attribute_values SET value = ?, display_order = ? WHERE id = ?').run(
      value || val.value, display_order !== undefined ? parseInt(display_order) : val.display_order, val.id
    );

    const updated = db.prepare('SELECT * FROM attribute_values WHERE id = ?').get(val.id);
    return successResponse(res, { data: updated, message: `Value "${updated.value}" updated successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update value', statusCode: 500 });
  }
});

router.delete('/attribute-values/:id', (req, res) => {
  try {
    const val = db.prepare('SELECT * FROM attribute_values WHERE id = ?').get(req.params.id);
    if (!val) return notFoundResponse(res, { message: 'Value not found' });
    db.prepare('DELETE FROM attribute_values WHERE id = ?').run(val.id);
    return successResponse(res, { message: `Value "${val.value}" deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete value', statusCode: 500 });
  }
});

// ============================================================================
// ORDER MANAGEMENT (Admin)
// ============================================================================
router.get('/orders', (req, res) => {
  try {
    let sql = `SELECT o.*, u.email as user_email, u.name as user_name, u.phone as user_phone
               FROM orders o LEFT JOIN accounts_user u ON o.user_id = u.id WHERE 1=1`;
    const params = [];
    if (req.query.search) {
      sql += ' AND (o.order_number LIKE ? OR u.email LIKE ? OR u.name LIKE ? OR o.guest_email LIKE ?)';
      const s = `%${req.query.search}%`;
      params.push(s, s, s, s);
    }
    if (req.query.status) { sql += ' AND o.status = ?'; params.push(req.query.status); }
    if (req.query.payment_status) { sql += ' AND o.payment_status = ?'; params.push(req.query.payment_status); }
    sql += ' ORDER BY o.created_at DESC';

    const orders = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: orders.map(o => {
        const itemCount = db.prepare('SELECT SUM(quantity) as total FROM order_items WHERE order_id = ?').get(o.id);
        // Determine customer info from either user or guest data
        const customerName = o.user_name || o.guest_email?.split('@')[0] || 'Guest';
        const customerEmail = o.user_email || o.guest_email || null;
        const customerPhone = o.user_phone || o.guest_phone || null;
        
        return {
          id: o.id, order_number: o.order_number, status: o.status, payment_status: o.payment_status,
          user: o.user_email ? { id: o.user_id, email: o.user_email, name: o.user_name, phone: o.user_phone } : null,
          guest_email: o.guest_email,
          guest_phone: o.guest_phone,
          customer_name: customerName,
          customer_email: customerEmail,
          customer_phone: customerPhone,
          total_items: itemCount?.total || 0, total_price: o.total_price,
          created_at: o.created_at, updated_at: o.updated_at,
        };
      }),
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get orders', statusCode: 500 });
  }
});

router.get('/orders/:id', (req, res) => {
  try {
    const order = db.prepare(`SELECT o.*, u.email as user_email, u.name as user_name, u.phone as user_phone FROM orders o LEFT JOIN accounts_user u ON o.user_id = u.id WHERE o.id = ?`).get(req.params.id);
    if (!order) return notFoundResponse(res, { message: 'Order not found' });

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
    const payment = db.prepare('SELECT * FROM payments WHERE order_id = ?').get(order.id);

    let billingAddress = null, shippingAddress = null;
    if (order.billing_address_id) {
      billingAddress = db.prepare('SELECT * FROM accounts_address WHERE id = ?').get(order.billing_address_id);
    } else if (order.guest_billing_address_data) {
      try { billingAddress = JSON.parse(order.guest_billing_address_data); } catch (e) {}
    }
    if (order.shipping_address_id) {
      shippingAddress = db.prepare('SELECT * FROM accounts_address WHERE id = ?').get(order.shipping_address_id);
    } else if (order.guest_shipping_address_data) {
      try { shippingAddress = JSON.parse(order.guest_shipping_address_data); } catch (e) {}
    }

    const formattedItems = items.map(item => {
      let productData = null;
      if (item.product_id) {
        const p = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id);
        if (p) {
          const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(p.id);
          productData = { id: p.id, title: p.title, slug: p.slug, primary_image: img ? buildAbsoluteUri(req, img.image) : null };
        }
      }
      return { ...item, product: productData };
    });

    const methodLabels = { cod: 'Cash on Delivery', card: 'Credit/Debit Card', bkash: 'bKash', nagad: 'Nagad' };
    
    // Determine customer info from either user or guest data
    const customerName = order.user_name || order.guest_email?.split('@')[0] || 'Guest';
    const customerEmail = order.user_email || order.guest_email || null;
    const customerPhone = order.user_phone || order.guest_phone || null;

    return successResponse(res, {
      data: {
        ...order,
        user: order.user_email ? { id: order.user_id, email: order.user_email, name: order.user_name, phone: order.user_phone } : null,
        customer_name: customerName,
        customer_email: customerEmail,
        customer_phone: customerPhone,
        items: formattedItems,
        billing_address: billingAddress,
        shipping_address: shippingAddress,
        payment: payment ? { ...payment, method_display: methodLabels[payment.method] || payment.method } : null,
        status_choices: [['pending', 'Pending'], ['processing', 'Processing'], ['shipped', 'Shipped'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled']],
        payment_status_choices: [['unpaid', 'Unpaid'], ['paid', 'Paid'], ['failed', 'Failed'], ['refunded', 'Refunded']],
      },
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get order details', statusCode: 500 });
  }
});

router.patch('/orders/:id/status', (req, res) => {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!order) return notFoundResponse(res, { message: 'Order not found' });

    const { status, payment_status, notes } = req.body;
    const validStatuses = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];
    const validPaymentStatuses = ['unpaid', 'paid', 'failed', 'refunded'];
    const msgs = [];

    if (status && validStatuses.includes(status)) {
      db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, order.id);
      msgs.push(`Order status updated to "${status}"`);
    }
    if (payment_status && validPaymentStatuses.includes(payment_status)) {
      db.prepare('UPDATE orders SET payment_status = ? WHERE id = ?').run(payment_status, order.id);
      msgs.push(`Payment status updated to "${payment_status}"`);
    }
    if (notes !== undefined) {
      db.prepare('UPDATE orders SET notes = ? WHERE id = ?').run(notes, order.id);
    }
    db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), order.id);

    return successResponse(res, { message: msgs.join('. ') || 'Order updated' });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update order', statusCode: 500 });
  }
});

// ============================================================================
// BANNER MANAGEMENT
// ============================================================================
router.get('/banners', (req, res) => {
  try {
    let sql = `SELECT b.*, p.title as link_product_title FROM banners b LEFT JOIN products p ON b.link_product_id = p.id WHERE 1=1`;
    const params = [];
    if (req.query.search) { sql += ' AND b.title LIKE ?'; params.push(`%${req.query.search}%`); }
    if (req.query.is_active !== undefined && req.query.is_active !== '') {
      sql += ' AND b.is_active = ?'; params.push(req.query.is_active === 'true' ? 1 : 0);
    }
    sql += ' ORDER BY b.display_order, b.created_at DESC';

    const banners = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: banners.map(b => ({
        ...b, is_active: !!b.is_active, authentic: !!b.authentic,
        image: b.image ? buildAbsoluteUri(req, b.image) : null,
        mobile_image: b.mobile_image ? buildAbsoluteUri(req, b.mobile_image) : null,
      })),
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get banners', statusCode: 500 });
  }
});

router.get('/banners/:id', (req, res) => {
  try {
    const banner = db.prepare(`SELECT b.*, p.title as link_product_title FROM banners b LEFT JOIN products p ON b.link_product_id = p.id WHERE b.id = ?`).get(req.params.id);
    if (!banner) return notFoundResponse(res, { message: 'Banner not found' });
    return successResponse(res, {
      data: {
        ...banner,
        is_active: !!banner.is_active,
        authentic: !!banner.authentic,
        image: banner.image ? buildAbsoluteUri(req, banner.image) : null,
        mobile_image: banner.mobile_image ? buildAbsoluteUri(req, banner.mobile_image) : null,
      },
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get banner', statusCode: 500 });
  }
});

router.post('/banners', uploadBannerImage.fields([{ name: 'image', maxCount: 1 }, { name: 'mobile_image', maxCount: 1 }]), (req, res) => {
  try {
    const { title, subtitle, button_text, link_product_id, display_order, is_active, authentic, start_date, end_date } = req.body;
    if (!title) return badRequestResponse(res, { message: 'Banner title is required' });

    const imagePath = req.files?.image?.[0] ? filePathToUrl(req.files.image[0].path) : null;
    const mobileImagePath = req.files?.mobile_image?.[0] ? filePathToUrl(req.files.mobile_image[0].path) : null;
    const now = new Date().toISOString();

    const result = db.prepare(`
      INSERT INTO banners (title, subtitle, image, mobile_image, link_product_id, button_text, display_order, is_active, authentic, start_date, end_date, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(title, subtitle || '', imagePath, mobileImagePath, link_product_id || null, button_text || 'Shop Now', parseInt(display_order) || 0,
      is_active !== 'false' ? 1 : 0, authentic !== 'false' ? 1 : 0, start_date || null, end_date || null, now, now);

    const banner = db.prepare('SELECT * FROM banners WHERE id = ?').get(result.lastInsertRowid);
    return createdResponse(res, { data: banner, message: `Banner "${title}" created successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to create banner', statusCode: 500 });
  }
});

router.patch('/banners/:id', uploadBannerImage.fields([{ name: 'image', maxCount: 1 }, { name: 'mobile_image', maxCount: 1 }]), (req, res) => {
  try {
    const banner = db.prepare('SELECT * FROM banners WHERE id = ?').get(req.params.id);
    if (!banner) return notFoundResponse(res, { message: 'Banner not found' });

    const { title, subtitle, button_text, link_product_id, display_order, is_active, authentic, start_date, end_date } = req.body;
    const imagePath = req.files?.image?.[0] ? filePathToUrl(req.files.image[0].path) : banner.image;
    const mobileImagePath = req.files?.mobile_image?.[0] ? filePathToUrl(req.files.mobile_image[0].path) : banner.mobile_image;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE banners SET title = ?, subtitle = ?, image = ?, mobile_image = ?, link_product_id = ?, button_text = ?, display_order = ?, is_active = ?, authentic = ?, start_date = ?, end_date = ?, updated_at = ?
      WHERE id = ?
    `).run(
      title || banner.title, subtitle !== undefined ? subtitle : banner.subtitle,
      imagePath, mobileImagePath,
      link_product_id !== undefined ? (link_product_id || null) : banner.link_product_id,
      button_text || banner.button_text, display_order !== undefined ? parseInt(display_order) : banner.display_order,
      is_active !== undefined ? (is_active === 'true' || is_active === true ? 1 : 0) : banner.is_active,
      authentic !== undefined ? (authentic === 'true' || authentic === true ? 1 : 0) : banner.authentic,
      start_date !== undefined ? (start_date || null) : banner.start_date,
      end_date !== undefined ? (end_date || null) : banner.end_date,
      now, banner.id
    );

    const updated = db.prepare('SELECT * FROM banners WHERE id = ?').get(banner.id);
    return successResponse(res, { data: updated, message: `Banner "${updated.title}" updated successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update banner', statusCode: 500 });
  }
});

router.delete('/banners/:id', (req, res) => {
  try {
    const banner = db.prepare('SELECT * FROM banners WHERE id = ?').get(req.params.id);
    if (!banner) return notFoundResponse(res, { message: 'Banner not found' });
    db.prepare('DELETE FROM banners WHERE id = ?').run(banner.id);
    return successResponse(res, { message: `Banner "${banner.title}" deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete banner', statusCode: 500 });
  }
});

router.post('/banners/:id/toggle-status', (req, res) => {
  try {
    const banner = db.prepare('SELECT * FROM banners WHERE id = ?').get(req.params.id);
    if (!banner) return notFoundResponse(res, { message: 'Banner not found' });
    const newStatus = banner.is_active ? 0 : 1;
    db.prepare('UPDATE banners SET is_active = ? WHERE id = ?').run(newStatus, banner.id);
    return successResponse(res, {
      data: { is_active: !!newStatus },
      message: `Banner "${banner.title}" ${newStatus ? 'activated' : 'deactivated'}`,
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to toggle banner status', statusCode: 500 });
  }
});

// ============================================================================
// FEATURED SECTION MANAGEMENT
// ============================================================================
router.get('/featured-sections', (req, res) => {
  try {
    let sql = 'SELECT * FROM featured_sections WHERE 1=1';
    const params = [];
    if (req.query.search) { sql += ' AND title LIKE ?'; params.push(`%${req.query.search}%`); }
    if (req.query.is_active !== undefined && req.query.is_active !== '') {
      sql += ' AND is_active = ?'; params.push(req.query.is_active === 'true' ? 1 : 0);
    }
    if (req.query.section_type) { sql += ' AND section_type = ?'; params.push(req.query.section_type); }
    sql += ' ORDER BY display_order, created_at DESC';

    const sections = db.prepare(sql).all(...params);
    return successResponse(res, {
      data: sections.map(s => {
        const productCount = db.prepare('SELECT COUNT(*) as c FROM featured_sections_products WHERE featuredsection_id = ?').get(s.id).c;
        return { ...s, is_active: !!s.is_active, products_count: productCount };
      }),
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get featured sections', statusCode: 500 });
  }
});

router.get('/featured-sections/:id', (req, res) => {
  try {
    const section = db.prepare('SELECT * FROM featured_sections WHERE id = ?').get(req.params.id);
    if (!section) return notFoundResponse(res, { message: 'Featured section not found' });
    
    const productIds = db.prepare('SELECT product_id FROM featured_sections_products WHERE featuredsection_id = ?').all(section.id).map(p => p.product_id);
    const products = productIds.length > 0 ? db.prepare(`SELECT id, title, slug FROM products WHERE id IN (${productIds.join(',')})`).all() : [];
    
    return successResponse(res, {
      data: {
        ...section,
        is_active: !!section.is_active,
        product_ids: productIds,
        products: products,
      },
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to get featured section', statusCode: 500 });
  }
});

router.post('/featured-sections', (req, res) => {
  try {
    const { title, subtitle, section_type, max_products, display_order, is_active, product_ids } = req.body;
    if (!title) return badRequestResponse(res, { message: 'Section title is required' });

    const now = new Date().toISOString();
    const result = db.prepare(`
      INSERT INTO featured_sections (title, subtitle, section_type, max_products, display_order, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(title, subtitle || '', section_type || 'custom', parseInt(max_products) || 8, parseInt(display_order) || 0, is_active !== false ? 1 : 0, now, now);

    const sectionId = result.lastInsertRowid;
    if (product_ids && Array.isArray(product_ids)) {
      for (const pid of product_ids) {
        db.prepare('INSERT INTO featured_sections_products (featuredsection_id, product_id) VALUES (?, ?)').run(sectionId, parseInt(pid));
      }
    }

    const section = db.prepare('SELECT * FROM featured_sections WHERE id = ?').get(sectionId);
    return createdResponse(res, { data: section, message: `Featured section "${title}" created successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to create featured section', statusCode: 500 });
  }
});

router.patch('/featured-sections/:id', (req, res) => {
  try {
    const section = db.prepare('SELECT * FROM featured_sections WHERE id = ?').get(req.params.id);
    if (!section) return notFoundResponse(res, { message: 'Section not found' });

    const { title, subtitle, section_type, max_products, display_order, is_active, product_ids } = req.body;
    const now = new Date().toISOString();

    db.prepare(`
      UPDATE featured_sections SET title = ?, subtitle = ?, section_type = ?, max_products = ?, display_order = ?, is_active = ?, updated_at = ?
      WHERE id = ?
    `).run(
      title || section.title, subtitle !== undefined ? subtitle : section.subtitle,
      section_type || section.section_type, max_products !== undefined ? parseInt(max_products) : section.max_products,
      display_order !== undefined ? parseInt(display_order) : section.display_order,
      is_active !== undefined ? (is_active ? 1 : 0) : section.is_active, now, section.id
    );

    if (product_ids && Array.isArray(product_ids)) {
      db.prepare('DELETE FROM featured_sections_products WHERE featuredsection_id = ?').run(section.id);
      for (const pid of product_ids) {
        db.prepare('INSERT INTO featured_sections_products (featuredsection_id, product_id) VALUES (?, ?)').run(section.id, parseInt(pid));
      }
    }

    const updated = db.prepare('SELECT * FROM featured_sections WHERE id = ?').get(section.id);
    return successResponse(res, { data: updated, message: `Featured section "${updated.title}" updated successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to update section', statusCode: 500 });
  }
});

router.delete('/featured-sections/:id', (req, res) => {
  try {
    const section = db.prepare('SELECT * FROM featured_sections WHERE id = ?').get(req.params.id);
    if (!section) return notFoundResponse(res, { message: 'Section not found' });
    db.prepare('DELETE FROM featured_sections_products WHERE featuredsection_id = ?').run(section.id);
    db.prepare('DELETE FROM featured_sections WHERE id = ?').run(section.id);
    return successResponse(res, { message: `Featured section "${section.title}" deleted successfully!` });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to delete section', statusCode: 500 });
  }
});

router.post('/featured-sections/:id/toggle-status', (req, res) => {
  try {
    const section = db.prepare('SELECT * FROM featured_sections WHERE id = ?').get(req.params.id);
    if (!section) return notFoundResponse(res, { message: 'Section not found' });
    const newStatus = section.is_active ? 0 : 1;
    db.prepare('UPDATE featured_sections SET is_active = ? WHERE id = ?').run(newStatus, section.id);
    return successResponse(res, {
      data: { is_active: !!newStatus },
      message: `Section "${section.title}" ${newStatus ? 'activated' : 'deactivated'}`,
    });
  } catch (err) {
    return errorResponse(res, { message: 'Failed to toggle section status', statusCode: 500 });
  }
});

// Helper
function formatAdminUser(u) {
  return {
    id: u.id, email: u.email, name: u.name, phone: u.phone || '',
    is_staff: !!u.is_staff, is_active: !!u.is_active, is_superuser: !!u.is_superuser,
    date_joined: u.date_joined, last_login: u.last_login,
  };
}

module.exports = router;
