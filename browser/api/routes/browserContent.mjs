/**
 * Browser Content Extraction Routes
 * Handles content extraction, screenshots, and overlays for browser instances
 */

import { Router } from 'express';
import * as tabManager from '../services/multiBrowserTabManager.mjs';
import TurndownService from 'turndown';

const router = Router({ mergeParams: true });
const turndownService = new TurndownService();

/**
 * POST /browsers/:browserId/get/html
 * Get HTML content from the page
 */
router.post('/get/html', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { selector, tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    let html;
    if (selector) {
      // Get HTML of specific element
      html = await tab.page.$eval(selector, el => el.outerHTML);
    } else {
      // Get full page HTML
      html = await tab.page.content();
    }
    
    res.json({
      success: true,
      html,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Get HTML error:', error);
    
    if (error.message.includes('failed to find element')) {
      return res.status(404).json({
        success: false,
        error: `Element not found: ${req.body.selector}`
      });
    }
    
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/get/markdown
 * Get page content as markdown
 */
router.post('/get/markdown', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    // Get cleaned HTML content
    const html = await tab.page.evaluate(() => {
      // Remove script and style elements
      const scripts = document.querySelectorAll('script, style');
      scripts.forEach(el => el.remove());
      
      // Get main content or body
      const main = document.querySelector('main, article, [role="main"]') || document.body;
      return main.innerHTML;
    });
    
    // Convert to markdown
    const markdown = turndownService.turndown(html);
    
    res.json({
      success: true,
      markdown,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Get markdown error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/get/text
 * Get plain text content from the page
 */
router.post('/get/text', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const text = await tab.page.evaluate(() => {
      return document.body.innerText || document.body.textContent || '';
    });
    
    res.json({
      success: true,
      text,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Get text error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/get/links
 * Get all links from the page
 */
router.post('/get/links', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const links = await tab.page.evaluate(() => {
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      return anchors.map(a => ({
        href: a.href,
        text: (a.textContent || a.innerText || '').trim(),
        title: a.title || '',
        target: a.target || ''
      }));
    });
    
    res.json({
      success: true,
      links,
      total: links.length,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Get links error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/get/metadata
 * Get page metadata
 */
router.post('/get/metadata', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const metadata = await tab.page.evaluate(() => {
      const getMeta = (name) => {
        const element = document.querySelector(`meta[name="${name}"], meta[property="${name}"]`);
        return element ? element.getAttribute('content') : null;
      };
      
      return {
        title: document.title,
        url: window.location.href,
        description: getMeta('description') || getMeta('og:description'),
        keywords: getMeta('keywords'),
        author: getMeta('author'),
        viewport: getMeta('viewport'),
        charset: document.characterSet,
        language: document.documentElement.lang,
        ogTitle: getMeta('og:title'),
        ogDescription: getMeta('og:description'),
        ogImage: getMeta('og:image'),
        ogUrl: getMeta('og:url'),
        twitterCard: getMeta('twitter:card'),
        twitterTitle: getMeta('twitter:title'),
        twitterDescription: getMeta('twitter:description'),
        twitterImage: getMeta('twitter:image')
      };
    });
    
    res.json({
      success: true,
      metadata,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Get metadata error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/screenshot
 * Take a screenshot of the page
 */
router.post('/screenshot', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId, fullPage = false, clip } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const options = {
      encoding: 'base64',
      fullPage
    };
    
    if (clip) {
      options.clip = clip; // { x, y, width, height }
    }
    
    const screenshot = await tab.page.screenshot(options);
    const screenshotData = `data:image/png;base64,${screenshot}`;
    
    res.json({
      success: true,
      screenshot: screenshotData,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Screenshot error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/overlay
 * Create overlay screenshot with clickable element labels
 */
router.post('/overlay', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    // Inject overlay labels
    const elements = await tab.page.evaluate(() => {
      // Remove existing overlays
      document.querySelectorAll('.browser-api-overlay').forEach(el => el.remove());
      
      // Find clickable elements
      const clickable = document.querySelectorAll('a, button, input, select, textarea, [onclick], [role="button"]');
      const overlayElements = [];
      
      clickable.forEach((el, index) => {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight) {
          const label = `A${index + 1}`;
          
          // Create overlay
          const overlay = document.createElement('div');
          overlay.className = 'browser-api-overlay';
          overlay.setAttribute('data-overlay-label', label);
          overlay.style.cssText = `
            position: absolute;
            left: ${rect.left + window.scrollX}px;
            top: ${rect.top + window.scrollY}px;
            background: rgba(255, 0, 0, 0.3);
            border: 2px solid red;
            color: white;
            font-weight: bold;
            font-size: 12px;
            padding: 2px 4px;
            z-index: 999999;
            pointer-events: none;
          `;
          overlay.textContent = label;
          document.body.appendChild(overlay);
          
          overlayElements.push({
            label,
            text: el.textContent?.trim() || '',
            selector: el.tagName.toLowerCase() + (el.id ? `#${el.id}` : ''),
            type: el.tagName.toLowerCase()
          });
        }
      });
      
      return overlayElements;
    });
    
    // Take screenshot with overlays
    const screenshot = await tab.page.screenshot({ encoding: 'base64' });
    const screenshotData = `data:image/png;base64,${screenshot}`;
    
    // Remove overlays
    await tab.page.evaluate(() => {
      document.querySelectorAll('.browser-api-overlay').forEach(el => el.remove());
    });
    
    res.json({
      success: true,
      screenshot: screenshotData,
      elements,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('Overlay error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /browsers/:browserId/pdf
 * Generate PDF from the page
 */
router.post('/pdf', async (req, res) => {
  try {
    const { browserId } = req.params;
    const { tabId, format = 'A4', printBackground = true } = req.body;
    
    const tab = tabManager.getTab(browserId, tabId);
    
    const pdf = await tab.page.pdf({
      format,
      printBackground,
      encoding: 'base64'
    });
    
    const pdfData = `data:application/pdf;base64,${pdf}`;
    
    res.json({
      success: true,
      pdf: pdfData,
      tabId: tab.tabId
    });
  } catch (error) {
    console.error('PDF generation error:', error);
    const statusCode = error.message.includes('not found') ? 404 : 500;
    res.status(statusCode).json({
      success: false,
      error: error.message
    });
  }
});

export default router;