/**
 * Standardized API response helpers matching Django API format
 */

function apiResponse(res, { data = {}, message = 'Success', status = true, statusCode = 200 }) {
  return res.status(statusCode).json({
    status,
    status_code: statusCode,
    message,
    data,
  });
}

function successResponse(res, { data = {}, message = 'Success', statusCode = 200 }) {
  return apiResponse(res, { data, message, status: true, statusCode });
}

function errorResponse(res, { message = 'Error', errors = null, statusCode = 400 }) {
  let data = {};
  if (errors) {
    if (typeof errors === 'object' && !Array.isArray(errors)) {
      const formatted = {};
      for (const [field, fieldErrors] of Object.entries(errors)) {
        formatted[field] = Array.isArray(fieldErrors)
          ? fieldErrors.map(String)
          : [String(fieldErrors)];
      }
      data = { errors: formatted };
    } else if (Array.isArray(errors)) {
      data = { errors: errors.map(String) };
    } else {
      data = { errors: String(errors) };
    }
  }
  return apiResponse(res, { data, message, status: false, statusCode });
}

function createdResponse(res, { data = {}, message = 'Created successfully' }) {
  return successResponse(res, { data, message, statusCode: 201 });
}

function notFoundResponse(res, { message = 'Not found' }) {
  return errorResponse(res, { message, statusCode: 404 });
}

function badRequestResponse(res, { message = 'Bad request', errors = null }) {
  return errorResponse(res, { message, errors, statusCode: 400 });
}

function unauthorizedResponse(res, { message = 'Unauthorized' }) {
  return errorResponse(res, { message, statusCode: 401 });
}

function forbiddenResponse(res, { message = 'Forbidden' }) {
  return errorResponse(res, { message, statusCode: 403 });
}

module.exports = {
  apiResponse,
  successResponse,
  errorResponse,
  createdResponse,
  notFoundResponse,
  badRequestResponse,
  unauthorizedResponse,
  forbiddenResponse,
};
