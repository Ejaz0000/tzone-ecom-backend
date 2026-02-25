const express = require('express');
const router = express.Router();
const db = require('../config/database');
const { optionalAuth, authenticate } = require('../middleware/auth');
const { successResponse, createdResponse, badRequestResponse, notFoundResponse, errorResponse } = require('../utils/response');
const { buildAbsoluteUri } = require('../utils/helpers');
const { paginate } = require('../utils/pagination');

router.use(optionalAuth);

// GET /api/orders/
router.get('/', (req, res) => {
  try {
    let whereClauses = [];
    let params = [];

    if (req.user) {
      whereClauses.push('o.user_id = ?');
      params.push(req.user.id);
    } else {
      if (!req.sessionID) {
        return successResponse(res, {
          data: { items: [], pagination: {} },
          message: 'No orders found',
        });
      }
      whereClauses.push('o.session_key = ? AND o.user_id IS NULL');
      params.push(req.sessionID);
    }

    const whereStr = whereClauses.length ? 'WHERE ' + whereClauses.join(' AND ') : '';

    const { items, pagination } = paginate(
      { sql: `SELECT o.* FROM orders o ${whereStr} ORDER BY o.created_at DESC`, params },
      { sql: `SELECT COUNT(*) as count FROM orders o ${whereStr}`, params },
      req,
    );

    const result = items.map(order => {
      const itemCount = db.prepare('SELECT SUM(quantity) as total FROM order_items WHERE order_id = ?').get(order.id);
      return {
        id: order.id,
        order_number: order.order_number,
        status: order.status,
        payment_status: order.payment_status,
        total_items: itemCount?.total || 0,
        total_price: order.total_price,
        created_at: order.created_at,
      };
    });

    return res.json({
      status: true,
      status_code: 200,
      message: 'Data retrieved successfully',
      data: { items: result, pagination },
    });
  } catch (err) {
    console.error('Order list error:', err);
    return errorResponse(res, { message: 'Failed to get orders', statusCode: 500 });
  }
});

// GET /api/orders/:order_number/
router.get('/:order_number', (req, res) => {
  try {
    let order;
    if (req.user) {
      order = db.prepare('SELECT * FROM orders WHERE order_number = ? AND user_id = ?').get(req.params.order_number, req.user.id);
    } else {
      if (!req.sessionID) return notFoundResponse(res, { message: 'Order not found' });
      order = db.prepare('SELECT * FROM orders WHERE order_number = ? AND session_key = ? AND user_id IS NULL').get(req.params.order_number, req.sessionID);
    }

    if (!order) return notFoundResponse(res, { message: 'Order not found' });

    return successResponse(res, {
      data: formatOrderDetail(order, req),
      message: 'Order details retrieved successfully',
    });
  } catch (err) {
    console.error('Order detail error:', err);
    return errorResponse(res, { message: 'Failed to get order', statusCode: 500 });
  }
});

// POST /api/orders/create/
router.post('/create', (req, res) => {
  try {
    const {
      billing_address_id, shipping_address_id,
      guest_email, guest_phone,
      guest_billing_address, guest_shipping_address,
      discount = 0, shipping_cost: providedShippingCost, notes = '',
      payment_method = 'cod',
    } = req.body;

    // Get cart
    let cart;
    if (req.user) {
      cart = db.prepare('SELECT * FROM carts WHERE user_id = ?').get(req.user.id);
    } else {
      if (!req.sessionID) return badRequestResponse(res, { message: 'Cart not found' });
      cart = db.prepare('SELECT * FROM carts WHERE session_key = ? AND user_id IS NULL').get(req.sessionID);
    }

    if (!cart) return badRequestResponse(res, { message: 'Cart not found' });

    const cartItems = db.prepare('SELECT * FROM cart_items WHERE cart_id = ?').all(cart.id);
    if (cartItems.length === 0) return badRequestResponse(res, { message: 'Cart is empty' });

    // Validate stock
    for (const item of cartItems) {
      let stock = 0;
      let name = item.product_title;
      if (item.variant_id) {
        const v = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(item.variant_id);
        stock = v ? v.stock : 0;
      } else if (item.product_id) {
        const p = db.prepare('SELECT stock FROM products WHERE id = ?').get(item.product_id);
        stock = p ? p.stock : 0;
      }
      if (item.quantity > stock) {
        return badRequestResponse(res, { message: `Insufficient stock for ${name}. Only ${stock} available.` });
      }
    }

    // Handle addresses
    let billingAddressId = null;
    let shippingAddressId = null;
    let guestBillingData = null;
    let guestShippingData = null;

    if (req.user) {
      // Validate address requirement
      if (!billing_address_id && !guest_billing_address) {
        return badRequestResponse(res, { message: 'Billing address is required', errors: { billing_address: ['Billing address is required'] } });
      }
      if (!shipping_address_id && !guest_shipping_address) {
        return badRequestResponse(res, { message: 'Shipping address is required', errors: { shipping_address: ['Shipping address is required'] } });
      }

      if (billing_address_id) {
        const addr = db.prepare('SELECT * FROM accounts_address WHERE id = ? AND user_id = ?').get(billing_address_id, req.user.id);
        if (!addr) return badRequestResponse(res, { message: 'Billing address not found' });
        billingAddressId = addr.id;
      } else if (guest_billing_address) {
        const result = createAddress(req.user.id, guest_billing_address, 'billing');
        billingAddressId = result.lastInsertRowid;
      }

      if (shipping_address_id) {
        const addr = db.prepare('SELECT * FROM accounts_address WHERE id = ? AND user_id = ?').get(shipping_address_id, req.user.id);
        if (!addr) return badRequestResponse(res, { message: 'Shipping address not found' });
        shippingAddressId = addr.id;
      } else if (guest_shipping_address) {
        const result = createAddress(req.user.id, guest_shipping_address, 'shipping');
        shippingAddressId = result.lastInsertRowid;
      }
    } else {
      if (!guest_billing_address) {
        return badRequestResponse(res, { message: 'Billing address details are required for guest checkout' });
      }
      if (!guest_shipping_address) {
        return badRequestResponse(res, { message: 'Shipping address details are required for guest checkout' });
      }
      guestBillingData = guest_billing_address;
      guestShippingData = guest_shipping_address;
    }

    // Calculate shipping cost
    let shippingCost;
    if (providedShippingCost !== undefined && providedShippingCost > 0) {
      shippingCost = parseFloat(providedShippingCost);
    } else {
      let city = '';
      if (shippingAddressId) {
        const addr = db.prepare('SELECT city FROM accounts_address WHERE id = ?').get(shippingAddressId);
        city = addr ? addr.city : '';
      } else if (guestShippingData) {
        city = guestShippingData.city || '';
      }
      shippingCost = city.trim().toLowerCase() === 'dhaka' ? 60 : 120;
    }

    // Calculate totals
    const subtotal = cartItems.reduce((sum, item) => sum + ((item.price_snapshot || 0) * item.quantity), 0);
    const totalPrice = subtotal - (parseFloat(discount) || 0) + shippingCost;

    // Generate order number
    const lastOrder = db.prepare('SELECT id FROM orders ORDER BY id DESC LIMIT 1').get();
    const nextId = lastOrder ? lastOrder.id + 1 : 1;
    const orderNumber = `ORD-${nextId}`;

    const now = new Date().toISOString();

    // Create order (use transaction for atomicity)
    const createOrderTx = db.transaction(() => {
      const orderResult = db.prepare(`
        INSERT INTO orders (user_id, session_key, order_number, status, payment_status,
          billing_address_id, shipping_address_id, guest_email, guest_phone,
          guest_billing_address_data, guest_shipping_address_data,
          subtotal, discount, shipping_cost, total_price, notes, created_at, updated_at)
        VALUES (?, ?, ?, 'pending', 'unpaid', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        req.user ? req.user.id : null,
        !req.user ? cart.session_key : null,
        orderNumber,
        billingAddressId, shippingAddressId,
        guest_email || null, guest_phone || null,
        guestBillingData ? JSON.stringify(guestBillingData) : null,
        guestShippingData ? JSON.stringify(guestShippingData) : null,
        subtotal, parseFloat(discount) || 0, shippingCost, totalPrice, notes,
        now, now
      );

      const orderId = orderResult.lastInsertRowid;

      // Create order items and reduce stock
      for (const item of cartItems) {
        let productId = item.product_id;
        if (item.variant_id) {
          const v = db.prepare('SELECT product_id FROM product_variants WHERE id = ?').get(item.variant_id);
          productId = v ? v.product_id : null;
        }

        db.prepare(`
          INSERT INTO order_items (order_id, product_id, variant_id, product_title, variant_sku, variant_attributes, quantity, unit_price, subtotal)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          orderId, productId || null, item.variant_id || null,
          item.product_title, item.variant_sku, item.variant_attributes,
          item.quantity, item.price_snapshot, (item.price_snapshot || 0) * item.quantity
        );

        // Reduce stock
        if (item.variant_id) {
          db.prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ?').run(item.quantity, item.variant_id);
        } else if (item.product_id) {
          db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(item.quantity, item.product_id);
        }
      }

      // Create payment record
      db.prepare(`
        INSERT INTO payments (order_id, method, amount, success, transaction_id)
        VALUES (?, ?, ?, 0, NULL)
      `).run(orderId, payment_method, totalPrice);

      // Clear cart
      db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cart.id);

      return orderId;
    });

    const orderId = createOrderTx();
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);

    return createdResponse(res, {
      data: formatOrderDetail(order, req),
      message: 'Order created successfully',
    });
  } catch (err) {
    console.error('Create order error:', err);
    return errorResponse(res, { message: `Failed to create order: ${err.message}`, statusCode: 500 });
  }
});

// PATCH /api/orders/:order_number/cancel/
router.patch('/:order_number/cancel', (req, res) => {
  try {
    let order;
    if (req.user) {
      order = db.prepare('SELECT * FROM orders WHERE order_number = ? AND user_id = ?').get(req.params.order_number, req.user.id);
    } else {
      if (!req.sessionID) return notFoundResponse(res, { message: 'Order not found' });
      order = db.prepare('SELECT * FROM orders WHERE order_number = ? AND session_key = ? AND user_id IS NULL').get(req.params.order_number, req.sessionID);
    }

    if (!order) return notFoundResponse(res, { message: 'Order not found' });

    if (['shipped', 'delivered', 'cancelled'].includes(order.status)) {
      return badRequestResponse(res, { message: `Cannot cancel order with status: ${order.status}` });
    }
    if (order.payment_status === 'paid') {
      return badRequestResponse(res, { message: 'Cannot cancel paid order. Please contact support for refund.' });
    }

    const cancelTx = db.transaction(() => {
      // Restore stock
      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
      for (const item of items) {
        if (item.variant_id) {
          db.prepare('UPDATE product_variants SET stock = stock + ? WHERE id = ?').run(item.quantity, item.variant_id);
        } else if (item.product_id) {
          db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(item.quantity, item.product_id);
        }
      }

      db.prepare("UPDATE orders SET status = 'cancelled', payment_status = 'failed', updated_at = ? WHERE id = ?").run(new Date().toISOString(), order.id);
    });

    cancelTx();

    const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
    return successResponse(res, {
      data: formatOrderDetail(updated, req),
      message: 'Order cancelled successfully',
    });
  } catch (err) {
    console.error('Cancel order error:', err);
    return errorResponse(res, { message: 'Failed to cancel order', statusCode: 500 });
  }
});

// Helper: format order detail
function formatOrderDetail(order, req) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);

  const formattedItems = items.map(item => {
    let productData = null;
    if (item.product_id) {
      const p = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id);
      if (p) {
        const img = db.prepare('SELECT image FROM product_images WHERE product_id = ? ORDER BY position LIMIT 1').get(p.id);
        productData = {
          id: p.id,
          title: p.title,
          slug: p.slug,
          price: p.price,
          sale_price: p.sale_price,
          primary_image: img ? buildAbsoluteUri(req, img.image) : null,
        };
      }
    }
    return {
      id: item.id,
      product: productData,
      variant: item.variant_id,
      product_title: item.product_title,
      variant_sku: item.variant_sku,
      variant_attributes: item.variant_attributes,
      quantity: item.quantity,
      unit_price: item.unit_price,
      subtotal: item.subtotal,
    };
  });

  // Get addresses
  let billingAddress = null;
  let shippingAddress = null;

  if (order.billing_address_id) {
    const addr = db.prepare('SELECT * FROM accounts_address WHERE id = ?').get(order.billing_address_id);
    if (addr) billingAddress = { id: addr.id, label: addr.label, street: addr.street, city: addr.city, state: addr.state, postal_code: addr.postal_code, country: addr.country, phone: addr.phone };
  } else if (order.guest_billing_address_data) {
    try { billingAddress = JSON.parse(order.guest_billing_address_data); } catch (e) { billingAddress = order.guest_billing_address_data; }
  }

  if (order.shipping_address_id) {
    const addr = db.prepare('SELECT * FROM accounts_address WHERE id = ?').get(order.shipping_address_id);
    if (addr) shippingAddress = { id: addr.id, label: addr.label, street: addr.street, city: addr.city, state: addr.state, postal_code: addr.postal_code, country: addr.country, phone: addr.phone };
  } else if (order.guest_shipping_address_data) {
    try { shippingAddress = JSON.parse(order.guest_shipping_address_data); } catch (e) { shippingAddress = order.guest_shipping_address_data; }
  }

  // Payment method
  const payment = db.prepare('SELECT method FROM payments WHERE order_id = ?').get(order.id);
  const methodLabels = { cod: 'Cash on Delivery', card: 'Credit/Debit Card', bkash: 'bKash', nagad: 'Nagad' };

  const totalItems = items.reduce((sum, i) => sum + i.quantity, 0);

  return {
    id: order.id,
    order_number: order.order_number,
    status: order.status,
    payment_status: order.payment_status,
    billing_address: billingAddress,
    shipping_address: shippingAddress,
    guest_email: order.guest_email,
    guest_phone: order.guest_phone,
    items: formattedItems,
    subtotal: order.subtotal,
    discount: order.discount,
    shipping_cost: order.shipping_cost,
    total_price: order.total_price,
    total_items: totalItems,
    payment_method: payment ? (methodLabels[payment.method] || payment.method) : null,
    notes: order.notes,
    created_at: order.created_at,
    updated_at: order.updated_at,
  };
}

function createAddress(userId, data, type) {
  const now = new Date().toISOString();
  return db.prepare(`
    INSERT INTO accounts_address (user_id, address_type, label, phone, street, city, state, postal_code, country, is_default_billing, is_default_shipping, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)
  `).run(
    userId, type, data.label || 'Guest Address',
    data.phone, data.street, data.city, data.state,
    data.postal_code, data.country || 'Bangladesh', now, now
  );
}

module.exports = router;
