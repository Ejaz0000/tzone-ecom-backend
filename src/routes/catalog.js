const express = require('express');
const db = require('../config/database');
const { successResponse, notFoundResponse } = require('../utils/response');
const { buildAbsoluteUri, getWatchPref } = require('../utils/helpers');
const { paginate } = require('../utils/pagination');

// ========== Products ==========
const products = express.Router();

// GET /api/products/
products.get('/', (req, res) => {
  try {
    const isAuthentic = getWatchPref(req);
    const authenticVal = isAuthentic ? 1 : 0;
    let whereClauses = ['p.is_active = 1', 'p.authentic = ?'];
    let params = [authenticVal];

    // Category filter
    const categoryParam = req.query.category;
    if (categoryParam) {
      const slugs = categoryParam.split(',').map(s => s.trim()).filter(Boolean);
      if (slugs.length) {
        whereClauses.push(`c.slug IN (${slugs.map(() => '?').join(',')})`);
        params.push(...slugs);
      }
    }

    // Brand filter
    const brandParam = req.query.brand;
    if (brandParam) {
      const slugs = brandParam.split(',').map(s => s.trim()).filter(Boolean);
      if (slugs.length) {
        whereClauses.push(`b.slug IN (${slugs.map(() => '?').join(',')})`);
        params.push(...slugs);
      }
    }

    // Price filter
    if (req.query.min_price) {
      whereClauses.push('p.price >= ?');
      params.push(parseFloat(req.query.min_price));
    }
    if (req.query.max_price) {
      whereClauses.push('p.price <= ?');
      params.push(parseFloat(req.query.max_price));
    }

    // Search
    if (req.query.search) {
      whereClauses.push('(p.title LIKE ? OR p.description LIKE ?)');
      params.push(`%${req.query.search}%`, `%${req.query.search}%`);
    }

    // On sale filter
    if (req.query.on_sale === 'true') {
      whereClauses.push('p.sale_price IS NOT NULL AND p.sale_price < p.price');
    }

    const whereStr = whereClauses.length ? 'WHERE ' + whereClauses.join(' AND ') : '';

    // Ordering
    let orderBy = 'ORDER BY p.created_at DESC';
    if (req.query.ordering) {
      const orderMap = {
        'price': 'ORDER BY p.price ASC',
        '-price': 'ORDER BY p.price DESC',
        'created_at': 'ORDER BY p.created_at ASC',
        '-created_at': 'ORDER BY p.created_at DESC',
        'title': 'ORDER BY p.title ASC',
        '-title': 'ORDER BY p.title DESC',
      };
      orderBy = orderMap[req.query.ordering] || orderBy;
    }

    const baseSql = `
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      ${whereStr}
    `;

    const countSql = `SELECT COUNT(DISTINCT p.id) as count ${baseSql}`;
    const querySql = `SELECT DISTINCT p.* ${baseSql} ${orderBy}`;

    const { items, pagination } = paginate(
      { sql: querySql, params },
      { sql: countSql, params },
      req,
    );

    const result = items.map(p => formatProductList(p, req));

    return res.json({
      status: true,
      status_code: 200,
      message: 'Data retrieved successfully',
      data: { items: result, pagination },
    });
  } catch (err) {
    console.error('Product list error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

// GET /api/products/:slug/
products.get('/:slug', (req, res) => {
  try {
    const product = db.prepare(`
      SELECT p.*, c.name as category_name, c.slug as category_slug, c.id as cat_id,
             b.name as brand_name, b.slug as brand_slug, b.id as brand_id_val
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      WHERE p.slug = ? AND p.is_active = 1
    `).get(req.params.slug);

    if (!product) return notFoundResponse(res, { message: 'Product not found' });

    const images = db.prepare('SELECT * FROM product_images WHERE product_id = ? ORDER BY position').all(product.id);
    const variants = db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY sku').all(product.id);

    const variantsWithAttrs = variants.map(v => {
      const attrs = db.prepare(`
        SELECT va.id, av.value, at.name as type
        FROM variant_attributes va
        JOIN attribute_values av ON va.attribute_value_id = av.id
        JOIN attribute_types at ON av.attribute_type_id = at.id
        WHERE va.product_variant_id = ?
        ORDER BY at.display_order
      `).all(v.id);
      return {
        id: v.id,
        sku: v.sku,
        price: v.price,
        sale_price: v.sale_price,
        stock: v.stock,
        is_on_sale: v.sale_price !== null && v.sale_price < v.price,
        discount_percentage: v.sale_price && v.sale_price < v.price
          ? Math.round(((v.price - v.sale_price) / v.price) * 100)
          : null,
        is_in_stock: v.stock > 0,
        attributes: attrs.map(a => ({ type: a.type, value: a.value })),
      };
    });

    // Collect available attributes
    const attributesMap = {};
    variantsWithAttrs.forEach(v => {
      v.attributes.forEach(a => {
        if (!attributesMap[a.type]) attributesMap[a.type] = new Set();
        attributesMap[a.type].add(a.value);
      });
    });
    const availableAttributes = Object.entries(attributesMap).map(([type, values]) => ({
      type,
      values: [...values].sort(),
    })).sort((a, b) => a.type.localeCompare(b.type));

    // Compute prices from variants
    const allPrices = variants.map(v => v.sale_price || v.price);
    const minPrice = allPrices.length ? Math.min(...allPrices) : product.price;
    const maxPrice = variants.length ? Math.max(...variants.map(v => v.price)) : product.price;

    // Discount
    const discounts = [];
    if (product.sale_price && product.sale_price < product.price) {
      discounts.push(((product.price - product.sale_price) / product.price) * 100);
    }
    variants.forEach(v => {
      if (v.sale_price && v.sale_price < v.price) {
        discounts.push(((v.price - v.sale_price) / v.price) * 100);
      }
    });

    const data = {
      id: product.id,
      title: product.title,
      slug: product.slug,
      description: product.description,
      category: product.cat_id ? {
        id: product.cat_id,
        name: product.category_name,
        slug: product.category_slug,
      } : null,
      brand: product.brand_id_val ? {
        id: product.brand_id_val,
        name: product.brand_name,
        slug: product.brand_slug,
      } : null,
      price: product.price,
      sale_price: product.sale_price,
      min_price: minPrice,
      max_price: maxPrice,
      is_on_sale: (product.sale_price && product.sale_price < product.price) || variants.some(v => v.sale_price !== null),
      discount_percentage: discounts.length ? Math.round(Math.max(...discounts)) : null,
      stock: product.stock,
      weight: product.weight,
      authentic: !!product.authentic,
      primary_image: images.length > 0 ? buildAbsoluteUri(req, images[0].image) : null,
      images: images.map(i => ({
        id: i.id,
        image: buildAbsoluteUri(req, i.image),
        alt_text: i.alt_text,
        position: i.position,
      })),
      variants: variantsWithAttrs,
      variant_count: variants.length,
      available_attributes: availableAttributes,
    };

    return successResponse(res, { data, message: 'Product retrieved successfully' });
  } catch (err) {
    console.error('Product detail error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

// ========== Categories ==========
const categories = express.Router();

// GET /api/categories/
categories.get('/', (req, res) => {
  try {
    const isAuthentic = getWatchPref(req);
    const authenticVal = isAuthentic ? 1 : 0;
    const cats = db.prepare('SELECT * FROM categories WHERE is_active = 1 ORDER BY display_order, name').all();
    const result = cats.map(cat => {
      const productCount = db.prepare(
        'SELECT COUNT(*) as count FROM products WHERE category_id = ? AND is_active = 1 AND authentic = ?'
      ).get(cat.id, authenticVal);
      return {
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        image: cat.image ? buildAbsoluteUri(req, cat.image) : null,
        parent_id: cat.parent_id,
        product_count: productCount.count,
      };
    });
    return successResponse(res, { data: result, message: 'Categorys retrieved successfully' });
  } catch (err) {
    console.error('Category list error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

// GET /api/categories/:slug/
categories.get('/:slug', (req, res) => {
  try {
    const isAuthentic = getWatchPref(req);
    const authenticVal = isAuthentic ? 1 : 0;
    const cat = db.prepare('SELECT * FROM categories WHERE slug = ? AND is_active = 1').get(req.params.slug);
    if (!cat) return notFoundResponse(res, { message: 'Category not found' });

    const products_list = db.prepare(`
      SELECT p.* FROM products p WHERE p.category_id = ? AND p.is_active = 1 AND p.authentic = ?
      ORDER BY p.created_at DESC
    `).all(cat.id, authenticVal);

    const productCount = db.prepare(
      'SELECT COUNT(*) as count FROM products WHERE category_id = ? AND is_active = 1 AND authentic = ?'
    ).get(cat.id, authenticVal);

    return successResponse(res, {
      data: {
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        image: cat.image ? buildAbsoluteUri(req, cat.image) : null,
        parent_id: cat.parent_id,
        product_count: productCount.count,
        products: products_list.map(p => formatProductList(p, req)),
      },
      message: 'Category retrieved successfully',
    });
  } catch (err) {
    console.error('Category detail error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

// ========== Brands ==========
const brands = express.Router();

// GET /api/brands/
brands.get('/', (req, res) => {
  try {
    const isAuthentic = getWatchPref(req);
    const authenticVal = isAuthentic ? 1 : 0;
    const allBrands = db.prepare('SELECT * FROM brands WHERE is_active = 1 ORDER BY name').all();
    const result = allBrands.map(brand => {
      const productCount = db.prepare(
        'SELECT COUNT(*) as count FROM products WHERE brand_id = ? AND is_active = 1 AND authentic = ?'
      ).get(brand.id, authenticVal);
      return {
        id: brand.id,
        name: brand.name,
        slug: brand.slug,
        description: brand.description,
        logo: brand.logo ? buildAbsoluteUri(req, brand.logo) : null,
        website: brand.website,
        product_count: productCount.count,
      };
    });
    return successResponse(res, { data: result, message: 'Brands retrieved successfully' });
  } catch (err) {
    console.error('Brand list error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

// GET /api/brands/:slug/
brands.get('/:slug', (req, res) => {
  try {
    const isAuthentic = getWatchPref(req);
    const authenticVal = isAuthentic ? 1 : 0;
    const brand = db.prepare('SELECT * FROM brands WHERE slug = ? AND is_active = 1').get(req.params.slug);
    if (!brand) return notFoundResponse(res, { message: 'Brand not found' });

    const products_list = db.prepare(`
      SELECT p.* FROM products p WHERE p.brand_id = ? AND p.is_active = 1 AND p.authentic = ?
      ORDER BY p.created_at DESC
    `).all(brand.id, authenticVal);

    const productCount = db.prepare(
      'SELECT COUNT(*) as count FROM products WHERE brand_id = ? AND is_active = 1 AND authentic = ?'
    ).get(brand.id, authenticVal);

    return successResponse(res, {
      data: {
        id: brand.id,
        name: brand.name,
        slug: brand.slug,
        description: brand.description,
        logo: brand.logo ? buildAbsoluteUri(req, brand.logo) : null,
        website: brand.website,
        product_count: productCount.count,
        products: products_list.map(p => formatProductList(p, req)),
      },
      message: 'Brand retrieved successfully',
    });
  } catch (err) {
    console.error('Brand detail error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

// ========== Search ==========
const search = express.Router();

// GET /api/search/?q=...
search.get('/', (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return successResponse(res, { data: [], message: 'Please provide a search query' });

    const isAuthentic = getWatchPref(req);
    const authenticVal = isAuthentic ? 1 : 0;

    const results = db.prepare(`
      SELECT DISTINCT p.id, p.title, p.slug
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      WHERE p.is_active = 1 AND p.authentic = ?
        AND (p.title LIKE ? OR c.name LIKE ? OR b.name LIKE ?)
      ORDER BY p.title
      LIMIT 20
    `).all(authenticVal, `%${q}%`, `%${q}%`, `%${q}%`);

    const data = results.map(p => {
      const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(p.id);
      return {
        title: p.title,
        slug: p.slug,
        image: img ? buildAbsoluteUri(req, img.image) : null,
      };
    });

    return successResponse(res, {
      data,
      message: `Found ${data.length} products matching '${q}'`,
    });
  } catch (err) {
    console.error('Search error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

// ========== Helpers ==========
function formatProductList(p, req) {
  // Get category & brand
  const cat = p.category_id
    ? db.prepare('SELECT id, name, slug, description, image FROM categories WHERE id = ?').get(p.category_id)
    : null;
  const brand = p.brand_id
    ? db.prepare('SELECT id, name, slug, description, logo, website FROM brands WHERE id = ?').get(p.brand_id)
    : null;

  // Primary image
  const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(p.id);

  // Variants
  const variants = db.prepare('SELECT * FROM product_variants WHERE product_id = ?').all(p.id);

  const allPrices = variants.map(v => v.sale_price || v.price);
  const minPrice = allPrices.length ? Math.min(...allPrices) : p.price;
  const maxPrice = variants.length ? Math.max(...variants.map(v => v.price)) : p.price;

  const isOnSale = (p.sale_price && p.sale_price < p.price) || variants.some(v => v.sale_price !== null);
  const discounts = [];
  if (p.sale_price && p.sale_price < p.price) {
    discounts.push(((p.price - p.sale_price) / p.price) * 100);
  }
  variants.forEach(v => {
    if (v.sale_price && v.sale_price < v.price) {
      discounts.push(((v.price - v.sale_price) / v.price) * 100);
    }
  });

  const isAuthentic = getWatchPref(req);
  const authenticVal = isAuthentic ? 1 : 0;

  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    category: cat ? {
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      description: cat.description,
      image: cat.image ? buildAbsoluteUri(req, cat.image) : null,
      product_count: db.prepare('SELECT COUNT(*) as count FROM products WHERE category_id = ? AND is_active = 1 AND authentic = ?').get(cat.id, authenticVal).count,
    } : null,
    brand: brand ? {
      id: brand.id,
      name: brand.name,
      slug: brand.slug,
      description: brand.description,
      logo: brand.logo ? buildAbsoluteUri(req, brand.logo) : null,
      website: brand.website,
      product_count: db.prepare('SELECT COUNT(*) as count FROM products WHERE brand_id = ? AND is_active = 1 AND authentic = ?').get(brand.id, authenticVal).count,
    } : null,
    price: p.price,
    sale_price: p.sale_price,
    min_price: minPrice,
    max_price: maxPrice,
    is_on_sale: isOnSale,
    discount_percentage: discounts.length ? Math.round(Math.max(...discounts)) : null,
    stock: p.stock,
    primary_image: img ? buildAbsoluteUri(req, img.image) : null,
    variant_count: variants.length,
    authentic: !!p.authentic,
  };
}

module.exports = { products, categories, brands, search };
