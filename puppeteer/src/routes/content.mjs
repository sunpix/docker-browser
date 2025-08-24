/**
 * Content Routes & Controllers
 * Handles content extraction from pages (HTML, Markdown, Text) using sessions
 */

import { Router } from 'express';
import TurndownService from 'turndown';
import { successResponse, errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';
import { executeInSession } from '../services/sessionManager.mjs';

const router = Router();
const turndownService = new TurndownService();

/**
 * Temporarily hide overlay for content extraction
 */
const hideOverlayForExtraction = async (page) => {
  return await page.evaluate(() => {
    const container = document.getElementById('browser-api-overlay-container');
    if (container) {
      container.style.display = 'none';
      return true; // Overlay was hidden
    }
    return false; // No overlay to hide
  });
};

/**
 * Restore overlay after content extraction
 */
const restoreOverlayAfterExtraction = async (page, wasHidden) => {
  if (wasHidden) {
    await page.evaluate(() => {
      const container = document.getElementById('browser-api-overlay-container');
      if (container) {
        container.style.display = '';
      }
    });
  }
};

/**
 * Extract content from element or full page
 */
const extractContent = async (page, selector, extractorFn) => {
  if (selector) {
    // Get content from specific element
    const content = await page.evaluate((sel, extractor) => {
      const element = document.querySelector(sel);
      if (!element) return null;
      
      // Execute the extractor function
      return extractor(element);
    }, selector, extractorFn);
    
    return { content, selector };
  } else {
    // Get content from full page
    const content = await extractorFn(page);
    return { content, selector: null };
  }
};

// Get HTML content - POST /get/html
router.post('/html', asyncHandler(async (req, res) => {
  const { selector, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    // Temporarily hide overlay for clean content extraction
    const overlayWasHidden = await hideOverlayForExtraction(session.page);
    
    try {
      const extractorFn = selector 
        ? (element) => element.outerHTML
        : (page) => page.content();
      
      const { content, selector: usedSelector } = await extractContent(
        session.page, 
        selector, 
        extractorFn
      );
      
      if (selector && !content) {
        throw new Error(`Element with selector "${selector}" not found`);
      }
      
      return {
        selector: usedSelector,
        html: content
      };
    } finally {
      // Restore overlay if it was hidden
      await restoreOverlayAfterExtraction(session.page, overlayWasHidden);
    }
  });
  
  return successResponse(res, result);
}));

// Get Markdown content - POST /get/markdown
router.post('/markdown', asyncHandler(async (req, res) => {
  const { selector, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    // Temporarily hide overlay for clean content extraction
    const overlayWasHidden = await hideOverlayForExtraction(session.page);
    
    try {
      let cleanHtml;
      
      if (selector) {
        // Get HTML of specific element and clean it
        cleanHtml = await session.page.evaluate((sel) => {
          const element = document.querySelector(sel);
          if (!element) return null;
          
          const clone = element.cloneNode(true);
          // Remove all script and style elements
          clone.querySelectorAll('script, style').forEach(el => el.remove());
          // Also remove inline styles
          clone.querySelectorAll('*').forEach(el => {
            el.removeAttribute('style');
          });
          return clone.outerHTML;
        }, selector);
        
        if (!cleanHtml) {
          throw new Error(`Element with selector "${selector}" not found`);
        }
      } else {
        // Get full page HTML without style and script tags
        cleanHtml = await session.page.evaluate(() => {
          const clone = document.documentElement.cloneNode(true);
          // Remove all script and style elements
          clone.querySelectorAll('script, style').forEach(el => el.remove());
          // Also remove inline styles
          clone.querySelectorAll('*').forEach(el => {
            el.removeAttribute('style');
          });
          return clone.innerHTML;
        });
      }
      
      const markdown = turndownService.turndown(cleanHtml);
      
      return {
        selector: selector || null,
        markdown
      };
    } finally {
      // Restore overlay if it was hidden
      await restoreOverlayAfterExtraction(session.page, overlayWasHidden);
    }
  });
  
  return successResponse(res, result);
}));

// Get text content - POST /get/text
router.post('/text', asyncHandler(async (req, res) => {
  const { selector, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    // Temporarily hide overlay for clean content extraction
    const overlayWasHidden = await hideOverlayForExtraction(session.page);
    
    try {
      const extractorFn = selector 
        ? (element) => element.innerText
        : (page) => page.evaluate(() => document.body.innerText);
      
      const { content, selector: usedSelector } = await extractContent(
        session.page, 
        selector, 
        extractorFn
      );
      
      if (selector && content === null) {
        throw new Error(`Element with selector "${selector}" not found`);
      }
      
      return {
        selector: usedSelector,
        text: content
      };
    } finally {
      // Restore overlay if it was hidden
      await restoreOverlayAfterExtraction(session.page, overlayWasHidden);
    }
  });
  
  return successResponse(res, result);
}));

// Get links in markdown format - POST /get/links
router.post('/links', asyncHandler(async (req, res) => {
  const { selector, sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    // Temporarily hide overlay for clean content extraction
    const overlayWasHidden = await hideOverlayForExtraction(session.page);
    
    try {
      const links = await session.page.evaluate((sel) => {
        const container = sel ? document.querySelector(sel) : document;
        if (!container) return [];
        
        const linkElements = container.querySelectorAll('a[href]');
        const links = [];
        
        linkElements.forEach(link => {
          const href = link.href;
          const text = link.innerText.trim() || link.textContent.trim() || href;
          
          // Skip empty or invalid links
          if (href && href !== '#' && !href.startsWith('javascript:')) {
            links.push({
              href: href,
              text: text,
              markdown: `[${text}](${href})`
            });
          }
        });
        
        return links;
      }, selector);
      
      if (selector && links.length === 0) {
        // Check if selector exists but has no links
        const elementExists = await session.page.evaluate((sel) => {
          return document.querySelector(sel) !== null;
        }, selector);
        
        if (!elementExists) {
          throw new Error(`Element with selector "${selector}" not found`);
        }
      }
      
      // Create markdown output
      const markdownLinks = links.map(link => link.markdown).join('\n');
      
      return {
        selector: selector || null,
        links: links,
        markdown: markdownLinks,
        count: links.length
      };
    } finally {
      // Restore overlay if it was hidden
      await restoreOverlayAfterExtraction(session.page, overlayWasHidden);
    }
  });
  
  return successResponse(res, result);
}));

// Get page metadata - POST /get/metadata
router.post('/metadata', asyncHandler(async (req, res) => {
  const { sessionId } = req.body;
  
  const result = await executeInSession(sessionId, async (session) => {
    // Temporarily hide overlay for clean content extraction
    const overlayWasHidden = await hideOverlayForExtraction(session.page);
    
    try {
      const metadata = await session.page.evaluate(() => {
      const result = {
        title: document.title || '',
        url: window.location.href,
        domain: window.location.hostname,
        charset: document.characterSet || '',
        language: document.documentElement.lang || '',
        viewport: '',
        description: '',
        keywords: '',
        author: '',
        canonical: '',
        robots: '',
        openGraph: {},
        twitterCard: {},
        jsonLd: [],
        favicons: [],
        feeds: [],
        links: {
          stylesheet: [],
          alternate: [],
          canonical: [],
          dns_prefetch: [],
          preconnect: [],
          prefetch: [],
          preload: []
        },
        httpEquiv: {}
      };
      
      // Extract meta tags
      document.querySelectorAll('meta').forEach(meta => {
        const name = meta.getAttribute('name') || meta.getAttribute('property') || meta.getAttribute('http-equiv');
        const content = meta.getAttribute('content') || '';
        
        if (!name || !content) return;
        
        // Standard meta tags
        if (name === 'description') result.description = content;
        else if (name === 'keywords') result.keywords = content;
        else if (name === 'author') result.author = content;
        else if (name === 'robots') result.robots = content;
        else if (name === 'viewport') result.viewport = content;
        
        // Open Graph tags
        else if (name.startsWith('og:')) {
          const ogKey = name.replace('og:', '');
          result.openGraph[ogKey] = content;
        }
        
        // Twitter Card tags
        else if (name.startsWith('twitter:')) {
          const twitterKey = name.replace('twitter:', '');
          result.twitterCard[twitterKey] = content;
        }
        
        // HTTP-Equiv tags
        else if (meta.getAttribute('http-equiv')) {
          result.httpEquiv[name] = content;
        }
      });
      
      // Extract link tags
      document.querySelectorAll('link').forEach(link => {
        const rel = link.getAttribute('rel');
        const href = link.getAttribute('href');
        const type = link.getAttribute('type') || '';
        
        if (!rel || !href) return;
        
        const linkInfo = {
          href: href,
          type: type,
          title: link.getAttribute('title') || '',
          media: link.getAttribute('media') || '',
          sizes: link.getAttribute('sizes') || ''
        };
        
        // Canonical URL
        if (rel === 'canonical') {
          result.canonical = href;
          result.links.canonical.push(linkInfo);
        }
        // Favicons
        else if (rel.includes('icon')) {
          result.favicons.push(linkInfo);
        }
        // RSS/Atom feeds
        else if (rel === 'alternate' && (type.includes('rss') || type.includes('atom'))) {
          result.feeds.push(linkInfo);
        }
        // Other link relationships
        else if (result.links[rel]) {
          result.links[rel].push(linkInfo);
        }
        else if (rel === 'alternate') {
          result.links.alternate.push(linkInfo);
        }
      });
      
      // Extract JSON-LD structured data
      document.querySelectorAll('script[type="application/ld+json"]').forEach(script => {
        try {
          const data = JSON.parse(script.textContent);
          result.jsonLd.push(data);
        } catch (e) {
          // Invalid JSON-LD, skip
        }
      });
      
      // Extract additional structured data from microdata
      const microdata = [];
      document.querySelectorAll('[itemscope]').forEach(item => {
        const itemType = item.getAttribute('itemtype') || '';
        const itemData = { '@type': itemType, properties: {} };
        
        item.querySelectorAll('[itemprop]').forEach(prop => {
          const propName = prop.getAttribute('itemprop');
          const propValue = prop.getAttribute('content') || 
                           prop.getAttribute('datetime') || 
                           prop.textContent.trim();
          
          if (propName && propValue) {
            itemData.properties[propName] = propValue;
          }
        });
        
        if (Object.keys(itemData.properties).length > 0) {
          microdata.push(itemData);
        }
      });
      
      if (microdata.length > 0) {
        result.microdata = microdata;
      }
      
      // Extract additional page information
      result.lastModified = document.lastModified || '';
      result.readyState = document.readyState;
      
      // Get page performance info if available
      if (window.performance && window.performance.timing) {
        result.loadTime = window.performance.timing.loadEventEnd - window.performance.timing.navigationStart;
      }
      
      return result;
    });
    
      return {
        metadata
      };
    } finally {
      // Restore overlay if it was hidden
      await restoreOverlayAfterExtraction(session.page, overlayWasHidden);
    }
  });
  
  return successResponse(res, result);
}));

export default router;