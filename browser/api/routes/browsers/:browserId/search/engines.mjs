/**
 * GET /browsers/:browserId/search/engines
 * Get available search engines
 */

export default {
  method: 'get',
  handler: async (req, res) => {
    res.json({
      success: true,
      engines: ['google', 'bing', 'duckduckgo', 'yahoo', 'brave']
    });
  }
};
