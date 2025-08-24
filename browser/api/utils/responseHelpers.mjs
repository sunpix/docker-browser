/**
 * Response Helper Functions
 * Standardized response formatting for consistency
 */

/**
 * Create a success response
 */
export const successResponse = (res, data, statusCode = 200) => {
  return res.status(statusCode).json({
    success: true,
    ...data
  });
};

/**
 * Create an error response
 */
export const errorResponse = (res, message, statusCode = 500, details = null) => {
  const response = { error: message };
  if (details) {
    response.details = details;
  }
  return res.status(statusCode).json(response);
};

/**
 * Create a tab response with tab ID
 */
export const tabResponse = (res, tabId, data, statusCode = 200) => {
  return res.status(statusCode).json({
    success: true,
    tabId,
    ...data
  });
};

/**
 * Handle async route errors
 */
export const asyncHandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((error) => {
      console.error('Route error:', error);
      
      // Check for specific error types and provide appropriate status codes
      let statusCode = 500;
      let message = 'Internal server error';
      
      if (error.message && error.message.includes('Evaluation failed')) {
        statusCode = 400;
        message = 'Invalid selector or page operation failed';
      } else if (error.message && error.message.includes('waiting for selector')) {
        statusCode = 404;
        message = 'Element not found';
      } else if (error.message && error.message.includes('No node found')) {
        statusCode = 404;
        message = 'Element not found';
      } else if (error.message && error.message.includes('timeout')) {
        statusCode = 408;
        message = 'Operation timed out';
      } else if (error.message) {
        message = error.message;
      }
      
      // Pass to global error handler
      error.statusCode = statusCode;
      error.message = message;
      next(error);
    });
  };
};

/**
 * Validate required fields in request
 */
export const validateRequired = (req, res, fields) => {
  const missing = fields.filter(field => {
    const value = req.body[field] || req.query[field] || req.headers[field];
    return !value;
  });
  
  if (missing.length > 0) {
    errorResponse(res, `Missing required fields: ${missing.join(', ')}`, 400);
    return false;
  }
  return true;
};