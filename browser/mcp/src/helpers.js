import axios from 'axios';
import { config } from './config.js';

// Helper function to wait for content to load
export const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Browser API Client
class BrowserClient {
  constructor() {
    // Read config values dynamically instead of storing them
  }
  
  get apiUrl() {
    return config.browserApiUrl;
  }
  
  get timeout() {
    return config.apiTimeout;
  }

  async navigate(url, sessionId = null) {
    const response = await axios.post(
      `${this.apiUrl}/navigate`,
      { url, sessionId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async getHtml(sessionId) {
    const response = await axios.post(
      `${this.apiUrl}/get/html`,
      { sessionId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async getText(sessionId) {
    const response = await axios.post(
      `${this.apiUrl}/get/text`,
      { sessionId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async getMarkdown(sessionId) {
    const response = await axios.post(
      `${this.apiUrl}/get/markdown`,
      { sessionId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async getLinks(sessionId) {
    const response = await axios.post(
      `${this.apiUrl}/get/links`,
      { sessionId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async screenshot(sessionId, fullPage = false) {
    const response = await axios.post(
      `${this.apiUrl}/screenshot`,
      { sessionId, fullPage },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async back(sessionId) {
    const response = await axios.post(
      `${this.apiUrl}/browser/back`,
      { sessionId },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async scrollDown(sessionId, pixels = 300) {
    const response = await axios.post(
      `${this.apiUrl}/scroll/down`,
      { sessionId, amount: pixels },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async scrollUp(sessionId, pixels = 300) {
    const response = await axios.post(
      `${this.apiUrl}/scroll/up`,
      { sessionId, amount: pixels },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async enableOverlay(sessionId, show = true) {
    const response = await axios.post(
      `${this.apiUrl}/overlay`,
      { sessionId, show },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async clickOverlay(sessionId, number) {
    const response = await axios.post(
      `${this.apiUrl}/click/click-overlay`,
      { sessionId, number },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async clickViewport(sessionId, x, y) {
    const response = await axios.post(
      `${this.apiUrl}/click/viewport`,
      { sessionId, x, y },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async type(sessionId, text) {
    const response = await axios.post(
      `${this.apiUrl}/type`,
      { sessionId, text },
      { timeout: this.timeout }
    );
    return response.data;
  }

  async key(sessionId, keys) {
    const response = await axios.post(
      `${this.apiUrl}/key`,
      { sessionId, keys },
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