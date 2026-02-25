const express = require('express');
const router = express.Router();
const db = require('../config/database');
const { optionalAuth } = require('../middleware/auth');
const { successResponse, createdResponse, badRequestResponse, notFoundResponse, errorResponse } = require('../utils/response');
const { buildAbsoluteUri } = require('../utils/helpers');

// Apply optional auth to all cart routes
router.use(optionalAuth);

// Helper to get or create cart
function getOrCreateCart(req) {
  if (req.user) {
    let cart = db.prepare('SELECT * FROM carts WHERE user_id = ?').get(req.user.id);
    if (!cart) {
      const result = db.prepare('INSERT INTO carts (user_id, created_at, updated_at) VALUES (?, ?, ?)').run(
        req.user.id, new Date().toISOString(), new Date().toISOString()
      );
      cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(result.lastInsertRowid);
    }
    // Merge guest cart if session exists
    if (req.sessionID) {
      const guestCart = db.prepare('SELECT * FROM carts WHERE session_key = ? AND user_id IS NULL').get(req.sessionID);
      if (guestCart) {
        mergeCarts(guestCart, cart);
      }
    }
    return cart;
  } else {
    const sessionKey = req.sessionID;
    let cart = db.prepare('SELECT * FROM carts WHERE session_key = ? AND user_id IS NULL').get(sessionKey);
    if (!cart) {
      const result = db.prepare('INSERT INTO carts (session_key, created_at, updated_at) VALUES (?, ?, ?)').run(
        sessionKey, new Date().toISOString(), new Date().toISOString()
      );
      cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(result.lastInsertRowid);
    }
    return cart;
  }
}

function mergeCarts(guestCart, userCart) {
  const guestItems = db.prepare('SELECT * FROM cart_items WHERE cart_id = ?').all(guestCart.id);
  for (const guestItem of guestItems) {
    if (guestItem.variant_id) {
      const userItem = db.prepare('SELECT * FROM cart_items WHERE cart_id = ? AND variant_id = ?').get(userCart.id, guestItem.variant_id);
      if (userItem) {
        db.prepare('UPDATE cart_items SET quantity = quantity + ? WHERE id = ?').run(guestItem.quantity, userItem.id);
      } else {
        db.prepare('UPDATE cart_items SET cart_id = ? WHERE id = ?').run(userCart.id, guestItem.id);
      }
    } else if (guestItem.product_id) {
      const userItem = db.prepare('SELECT * FROM cart_items WHERE cart_id = ? AND product_id = ?').get(userCart.id, guestItem.product_id);
      if (userItem) {
        db.prepare('UPDATE cart_items SET quantity = quantity + ? WHERE id = ?').run(guestItem.quantity, userItem.id);
      } else {
        db.prepare('UPDATE cart_items SET cart_id = ? WHERE id = ?').run(userCart.id, guestItem.id);
      }
    }
  }
  db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(guestCart.id);
  db.prepare('DELETE FROM carts WHERE id = ?').run(guestCart.id);
}

function formatCartItem(item, req) {
  let variantData = null;
  let productData = null;

  if (item.variant_id) {
    const variant = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(item.variant_id);
    if (variant) {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(variant.product_id);
      const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(variant.product_id);
      const attrs = db.prepare(`
        SELECT av.value, at.name as type
        FROM variant_attributes va
        JOIN attribute_values av ON va.attribute_value_id = av.id
        JOIN attribute_types at ON av.attribute_type_id = at.id
        WHERE va.product_variant_id = ?
      `).all(variant.id);

      variantData = {
        id: variant.id,
        sku: variant.sku,
        price: variant.price,
        sale_price: variant.sale_price && variant.sale_price < variant.price ? String(variant.sale_price) : null,
        attributes: attrs.map(a => ({ type: a.type, value: a.value })),
        product: product ? {
          id: product.id,
          title: product.title,
          slug: product.slug,
          price: product.price,
          sale_price: product.sale_price,
          primary_image: img ? buildAbsoluteUri(req, img.image) : null,
        } : null,
      };
    }
  }

  if (item.product_id) {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id);
    if (product) {
      const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(product.id);
      productData = {
        id: product.id,
        title: product.title,
        slug: product.slug,
        price: product.price,
        sale_price: product.sale_price,
        primary_image: img ? buildAbsoluteUri(req, img.image) : null,
      };
    }
  }

  // Calculate availability
  let isAvailable = false;
  if (item.variant_id) {
    const v = db.prepare('SELECT stock, is_active FROM product_variants WHERE id = ?').get(item.variant_id);
    isAvailable = v ? (!!v.is_active && v.stock > 0) : false;
  } else if (item.product_id) {
    const p = db.prepare('SELECT stock, is_active FROM products WHERE id = ?').get(item.product_id);
    isAvailable = p ? (!!p.is_active && p.stock > 0) : false;
  }

  const total = (item.price_snapshot || 0) * item.quantity;

  // Calculate savings
  let savings = 0;
  if (item.variant_id) {
    const v = db.prepare('SELECT price, sale_price FROM product_variants WHERE id = ?').get(item.variant_id);
    if (v && v.sale_price && v.sale_price < v.price) {
      savings = (v.price - v.sale_price) * item.quantity;
    }
  } else if (item.product_id) {
    const p = db.prepare('SELECT price, sale_price FROM products WHERE id = ?').get(item.product_id);
    if (p && p.sale_price && p.sale_price < p.price) {
      savings = (p.price - p.sale_price) * item.quantity;
    }
  }

  return {
    id: item.id,
    variant: variantData,
    product: productData,
    item_type: item.variant_id ? 'variant' : (item.product_id ? 'product' : 'unknown'),
    quantity: item.quantity,
    price_snapshot: item.price_snapshot,
    total: String(total.toFixed(2)),
    savings: savings > 0 ? String(savings.toFixed(2)) : '0.00',
    is_available: isAvailable,
  };
}

function formatCart(cart, req) {
  const items = db.prepare('SELECT * FROM cart_items WHERE cart_id = ? ORDER BY added_at').all(cart.id);
  const formattedItems = items.map(item => formatCartItem(item, req));

  const totalItems = items.reduce((sum, i) => sum + i.quantity, 0);
  const subtotal = items.reduce((sum, i) => sum + ((i.price_snapshot || 0) * i.quantity), 0);
  const totalSavings = formattedItems.reduce((sum, i) => sum + parseFloat(i.savings), 0);

  return {
    id: cart.id,
    items: formattedItems,
    total_items: totalItems,
    subtotal: String(subtotal.toFixed(2)),
    total_savings: String(totalSavings.toFixed(2)),
  };
}

// GET /api/cart/
router.get('/', (req, res) => {
  try {
    const cart = getOrCreateCart(req);
    const data = formatCart(cart, req);
    data.debug = {
      cart_id: cart.id,
      session_key: req.sessionID,
      is_authenticated: !!req.user,
      items_count: data.items.length,
    };
    return successResponse(res, { data, message: 'Cart retrieved successfully' });
  } catch (err) {
    console.error('Cart get error:', err);
    return errorResponse(res, { message: 'Failed to get cart', statusCode: 500 });
  }
});

// POST /api/cart/items/
router.post('/items', (req, res) => {
  try {
    const { variant_id, product_id, quantity } = req.body;
    const qty = parseInt(quantity) || 1;

    if (!variant_id && !product_id) {
      return badRequestResponse(res, { message: 'Either variant_id or product_id must be provided' });
    }
    if (variant_id && product_id) {
      return badRequestResponse(res, { message: 'Cannot provide both variant_id and product_id' });
    }

    let effectivePrice = 0;
    let stock = 0;

    if (variant_id) {
      const variant = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(variant_id);
      if (!variant) return notFoundResponse(res, { message: 'Variant not found' });
      if (!variant.is_active) return badRequestResponse(res, { message: 'This product variant is not available' });
      effectivePrice = variant.sale_price || variant.price;
      stock = variant.stock;
    } else {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(product_id);
      if (!product) return notFoundResponse(res, { message: 'Product not found' });
      if (!product.is_active) return badRequestResponse(res, { message: 'This product is not available' });
      // Check if product has variants
      const variantCount = db.prepare('SELECT COUNT(*) as count FROM product_variants WHERE product_id = ? AND is_active = 1').get(product_id);
      if (variantCount.count > 0) {
        return badRequestResponse(res, { message: 'This product has variants. Please use variant_id instead' });
      }
      effectivePrice = product.sale_price || product.price;
      stock = product.stock;
    }

    if (qty > stock) {
      return badRequestResponse(res, { message: `Only ${stock} items available in stock` });
    }

    const cart = getOrCreateCart(req);
    const now = new Date().toISOString();

    let cartItem;
    if (variant_id) {
      cartItem = db.prepare('SELECT * FROM cart_items WHERE cart_id = ? AND variant_id = ?').get(cart.id, variant_id);
    } else {
      cartItem = db.prepare('SELECT * FROM cart_items WHERE cart_id = ? AND product_id = ?').get(cart.id, product_id);
    }

    if (cartItem) {
      const newQty = cartItem.quantity + qty;
      if (newQty > stock) {
        return badRequestResponse(res, { message: `Only ${stock} items available in stock` });
      }
      db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?').run(newQty, now, cartItem.id);
      cartItem = db.prepare('SELECT * FROM cart_items WHERE id = ?').get(cartItem.id);
    } else {
      // Get backup info
      let productTitle = '';
      let variantSku = '';
      let variantAttributes = '';

      if (variant_id) {
        const v = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(variant_id);
        const p = db.prepare('SELECT title FROM products WHERE id = ?').get(v.product_id);
        productTitle = p ? p.title : '';
        variantSku = v.sku;
        const attrs = db.prepare(`
          SELECT av.value FROM variant_attributes va
          JOIN attribute_values av ON va.attribute_value_id = av.id
          WHERE va.product_variant_id = ?
        `).all(variant_id);
        variantAttributes = attrs.map(a => a.value).join(' / ');
      } else {
        const p = db.prepare('SELECT title FROM products WHERE id = ?').get(product_id);
        productTitle = p ? p.title : '';
        variantSku = `PROD-${product_id}`;
      }

      const result = db.prepare(`
        INSERT INTO cart_items (cart_id, variant_id, product_id, variant_sku, product_title, variant_attributes, quantity, price_snapshot, added_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(cart.id, variant_id || null, product_id || null, variantSku, productTitle, variantAttributes, qty, effectivePrice, now, now);
      cartItem = db.prepare('SELECT * FROM cart_items WHERE id = ?').get(result.lastInsertRowid);
    }

    const formatted = formatCartItem(cartItem, req);
    formatted.debug = {
      cart_id: cart.id,
      session_key: req.sessionID,
      is_authenticated: !!req.user,
    };

    return createdResponse(res, { data: formatted, message: 'Item added to cart successfully' });
  } catch (err) {
    console.error('Add to cart error:', err);
    return errorResponse(res, { message: 'Failed to add item to cart', statusCode: 500 });
  }
});

// PATCH /api/cart/items/:id/
router.patch('/items/:id', (req, res) => {
  try {
    const { quantity } = req.body;
    const qty = parseInt(quantity);
    if (!qty || qty < 1) return badRequestResponse(res, { message: 'Quantity must be at least 1' });

    const cartItem = getCartItem(req, req.params.id);
    if (!cartItem) return notFoundResponse(res, { message: 'Cart item not found' });

    // Check stock
    let stock = 0;
    if (cartItem.variant_id) {
      const v = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(cartItem.variant_id);
      stock = v ? v.stock : 0;
    } else if (cartItem.product_id) {
      const p = db.prepare('SELECT stock FROM products WHERE id = ?').get(cartItem.product_id);
      stock = p ? p.stock : 0;
    }

    if (qty > stock) {
      return badRequestResponse(res, { message: `Only ${stock} items available in stock` });
    }

    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?').run(qty, new Date().toISOString(), cartItem.id);
    const updated = db.prepare('SELECT * FROM cart_items WHERE id = ?').get(cartItem.id);

    return successResponse(res, { data: formatCartItem(updated, req), message: 'Cart item updated successfully' });
  } catch (err) {
    console.error('Update cart item error:', err);
    return errorResponse(res, { message: 'Failed to update cart item', statusCode: 500 });
  }
});

// DELETE /api/cart/items/:id/
router.delete('/items/:id', (req, res) => {
  try {
    const cartItem = getCartItem(req, req.params.id);
    if (!cartItem) return notFoundResponse(res, { message: 'Cart item not found' });

    db.prepare('DELETE FROM cart_items WHERE id = ?').run(cartItem.id);
    return successResponse(res, { message: 'Cart item removed successfully' });
  } catch (err) {
    console.error('Remove cart item error:', err);
    return errorResponse(res, { message: 'Failed to remove cart item', statusCode: 500 });
  }
});

// DELETE /api/cart/clear/
router.delete('/clear', (req, res) => {
  try {
    let cart;
    if (req.user) {
      cart = db.prepare('SELECT * FROM carts WHERE user_id = ?').get(req.user.id);
    } else {
      cart = db.prepare('SELECT * FROM carts WHERE session_key = ? AND user_id IS NULL').get(req.sessionID);
    }
    if (cart) {
      db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cart.id);
    }
    return successResponse(res, { message: 'Cart cleared successfully' });
  } catch (err) {
    console.error('Clear cart error:', err);
    return errorResponse(res, { message: 'Failed to clear cart', statusCode: 500 });
  }
});

function getCartItem(req, itemId) {
  if (req.user) {
    return db.prepare(`
      SELECT ci.* FROM cart_items ci
      JOIN carts c ON ci.cart_id = c.id
      WHERE ci.id = ? AND c.user_id = ?
    `).get(itemId, req.user.id);
  } else {
    return db.prepare(`
      SELECT ci.* FROM cart_items ci
      JOIN carts c ON ci.cart_id = c.id
      WHERE ci.id = ? AND c.session_key = ? AND c.user_id IS NULL
    `).get(itemId, req.sessionID);
  }
}

module.exports = router;
