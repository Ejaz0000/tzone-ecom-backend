const express = require('express');
const router = express.Router();
const db = require('../config/database');
const { successResponse } = require('../utils/response');
const { buildAbsoluteUri, getWatchPref } = require('../utils/helpers');

// GET /api/homepage/
router.get('/', (req, res) => {
  try {
    const isAuthentic = getWatchPref(req);
    const authenticVal = isAuthentic ? 1 : 0;

    // Banners
    const banners = db.prepare(`
      SELECT b.*, p.id as link_product_id, p.title as link_product_title, p.slug as link_product_slug
      FROM banners b
      LEFT JOIN products p ON b.link_product_id = p.id
      WHERE b.is_active = 1 AND b.authentic = ?
      ORDER BY b.display_order, b.created_at DESC
    `).all(authenticVal);

    const now = new Date().toISOString();
    const activeBanners = banners.filter(b => {
      if (b.start_date && now < b.start_date) return false;
      if (b.end_date && now > b.end_date) return false;
      return true;
    }).map(b => ({
      id: b.id,
      title: b.title,
      subtitle: b.subtitle,
      image: b.image ? buildAbsoluteUri(req, b.image) : null,
      image_mobile: b.mobile_image ? buildAbsoluteUri(req, b.mobile_image) : null,
      link_product: b.link_product_id ? {
        id: b.link_product_id,
        title: b.link_product_title,
        slug: b.link_product_slug,
      } : null,
      button_text: b.button_text,
      display_order: b.display_order,
    }));

    // Featured sections
    const sections = db.prepare(`
      SELECT * FROM featured_sections WHERE is_active = 1 ORDER BY display_order, created_at DESC
    `).all();

    const featuredSections = sections.map(section => {
      // Get products for this section (through many-to-many)
      const products = db.prepare(`
        SELECT p.* FROM products p
        JOIN featured_sections_products fsp ON p.id = fsp.product_id
        WHERE fsp.featuredsection_id = ? AND p.is_active = 1 AND p.authentic = ?
        LIMIT ?
      `).all(section.id, authenticVal, section.max_products);

      return {
        id: section.id,
        title: section.title,
        subtitle: section.subtitle,
        section_type: section.section_type,
        products: products.map(p => {
          const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(p.id);
          return {
            id: p.id,
            title: p.title,
            slug: p.slug,
            price: p.price,
            sale_price: p.sale_price,
            primary_image: img ? buildAbsoluteUri(req, img.image) : null,
            is_on_sale: p.sale_price !== null && p.sale_price < p.price,
          };
        }),
      };
    });

    // Categories
    const categoriesData = db.prepare(`
      SELECT * FROM categories WHERE is_active = 1 ORDER BY display_order, name LIMIT 20
    `).all();

    const categoriesResult = categoriesData.map(cat => {
      const productCount = db.prepare(
        'SELECT COUNT(*) as count FROM products WHERE category_id = ? AND is_active = 1 AND authentic = ?'
      ).get(cat.id, authenticVal);
      return {
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        image_url: cat.image ? buildAbsoluteUri(req, cat.image) : null,
        product_count: productCount.count,
      };
    });

    // Brands
    const brandsData = db.prepare(`
      SELECT * FROM brands WHERE is_active = 1 ORDER BY name LIMIT 20
    `).all();

    const brandsResult = brandsData.map(brand => {
      const productCount = db.prepare(
        'SELECT COUNT(*) as count FROM products WHERE brand_id = ? AND is_active = 1 AND authentic = ?'
      ).get(brand.id, authenticVal);
      return {
        id: brand.id,
        name: brand.name,
        slug: brand.slug,
        description: brand.description,
        logo_url: brand.logo ? buildAbsoluteUri(req, brand.logo) : null,
        website: brand.website,
        product_count: productCount.count,
      };
    });

    return successResponse(res, {
      data: {
        banners: activeBanners,
        featured_sections: featuredSections,
        categories: categoriesResult,
        brands: brandsResult,
      },
      message: 'Homepage data retrieved successfully',
    });
  } catch (err) {
    console.error('Homepage error:', err);
    return res.status(500).json({ status: false, status_code: 500, message: 'Server error', data: {} });
  }
});

module.exports = router;
