import axios from 'axios';
import { config } from './config.js';

// Helper function to wait for content to load
export const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Browser API Client
class BrowserClient {
  constructor() {
    // Use a fixed browser ID for all MCP operations
    this.browserId = 'mcp';
  }

  get apiUrl() {
    return config.browserApiUrl;
  }

  get timeout() {
    return config.apiTimeout;
  }

  async navigate(url, tabId = null) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/navigate`,
      { url, tabId },
      { timeout: this.timeout }
    );
    // Return with consistent sessionId naming
    return {
      ...response.data,
      sessionId: response.data.tabId
    };
  }

  async getHtml(tabId) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/get/html`,
      { tabId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async getText(tabId) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/get/text`,
      { tabId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async getMarkdown(tabId) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/get/markdown`,
      { tabId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async getLinks(tabId) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/get/links`,
      { tabId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async screenshot(tabId, fullPage = false) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/screenshot`,
      { tabId, fullPage },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async back(tabId) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/back`,
      { tabId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async scrollDown(tabId, pixels = 300) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/scroll/down`,
      { tabId, amount: pixels },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async scrollUp(tabId, pixels = 300) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/scroll/up`,
      { tabId, amount: pixels },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async enableOverlay(tabId, show = true) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/overlay`,
      { tabId, show },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async clickOverlay(tabId, number) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/click/overlay`,
      { tabId, number },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async clickViewport(tabId, x, y) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/click/viewport`,
      { tabId, x, y },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async type(tabId, text) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/type`,
      { tabId, text },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async key(tabId, keys) {
    const response = await axios.post(
      `${this.apiUrl}/browsers/${this.browserId}/key`,
      { tabId, keys },
      { timeout: this.timeout }
    );
    return response.data;
  }

  // Extract metadata from HTML
  extractMetadata(html) {
    const metaTags = {};

    // Extract title
    const titleMatch = html.match(/<title>(.*?)<\/title>/i);
    if (titleMatch) metaTags.title = titleMatch[1];

    // Extract meta tags
    const metaMatches = html.matchAll(/<meta\s+([^>]+)>/gi);
    for (const match of metaMatches) {
      const attrs = match[1];
      const nameMatch = attrs.match(/name=["']([^"']+)["']/i);
      const propertyMatch = attrs.match(/property=["']([^"']+)["']/i);
      const contentMatch = attrs.match(/content=["']([^"']+)["']/i);

      if (contentMatch) {
        const key = nameMatch ? nameMatch[1] : propertyMatch ? propertyMatch[1] : null;
        if (key) {
          metaTags[key] = contentMatch[1];
        }
      }
    }

    return metaTags;
  }
}

// Singleton instance
export const browserClient = new BrowserClient();

// Error formatting helper
export function formatError(error) {
  return error.response?.data?.error || error.message || 'Unknown error occurred';
}