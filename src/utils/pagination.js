/**
 * Laravel-style pagination matching Django API format
 */
function paginate(query, countQuery, req, { pageSize = 20, maxPageSize = 100 } = {}) {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  let perPage = parseInt(req.query.page_size) || pageSize;
  perPage = Math.min(perPage, maxPageSize);

  const db = require('../config/database');
  const totalRow = db.prepare(countQuery.sql).get(...(countQuery.params || []));
  const total = totalRow ? (totalRow.count || totalRow['COUNT(*)'] || 0) : 0;
  const lastPage = Math.max(1, Math.ceil(total / perPage));
  const offset = (page - 1) * perPage;

  const items = db.prepare(query.sql + ` LIMIT ? OFFSET ?`).all(...(query.params || []), perPage, offset);

  const fromItem = items.length > 0 ? offset + 1 : 0;
  const toItem = items.length > 0 ? offset + items.length : 0;

  const baseUrl = `${req.protocol}://${req.get('host')}${req.baseUrl}${req.path}`;

  const links = [];
  // Previous
  links.push({
    url: page > 1 ? `${baseUrl}?page=${page - 1}` : null,
    label: '&laquo; Previous',
    page: page > 1 ? page - 1 : null,
    active: false,
  });
  // Page numbers
  for (let i = 1; i <= lastPage; i++) {
    links.push({
      url: `${baseUrl}?page=${i}`,
      label: String(i),
      page: i,
      active: i === page,
    });
  }
  // Next
  links.push({
    url: page < lastPage ? `${baseUrl}?page=${page + 1}` : null,
    label: 'Next &raquo;',
    page: page < lastPage ? page + 1 : null,
    active: false,
  });

  return {
    items,
    pagination: {
      current_page: page,
      from: fromItem,
      last_page: lastPage,
      links,
      path: baseUrl,
      per_page: perPage,
      to: toItem,
      total,
    },
  };
}

module.exports = { paginate };
