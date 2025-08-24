/**
 * Search Routes & Controllers
 * Handles search functionality across different search engines using sessions
 */

import { Router } from 'express';
import { successResponse, errorResponse, asyncHandler } from '../utils/responseHelpers.mjs';
import { executeInSession } from '../services/sessionManager.mjs';
import { ensureBrowserRunning } from '../services/browserService.mjs';

const router = Router();

// Helper function to get search engine URL from environment variables
const getSearchEngineUrl = (engine) => {
  const envKey = `SEARCH_ENGINE_${engine.toUpperCase()}`;
  return process.env[envKey];
};

// Helper function to get available search engines
const getAvailableEngines = () => {
  return (process.env.SEARCH_ENGINES || 'google,duckduckgo,bing').split(',').map(e => e.trim());
};

// Helper function to build search URL
const buildSearchUrl = (engine, query, page = 1) => {
  const baseUrl = getSearchEngineUrl(engine);
  if (!baseUrl) {
    throw new Error(`Search engine '${engine}' not configured`);
  }
  
  let searchUrl = baseUrl + encodeURIComponent(query);
  
  // Add pagination if page > 1
  if (page > 1) {
    switch (engine.toLowerCase()) {
      case 'google':
        searchUrl += `&start=${(page - 1) * 10}`;
        break;
      case 'bing':
        searchUrl += `&first=${(page - 1) * 10 + 1}`;
        break;
      case 'duckduckgo':
        searchUrl += `&s=${(page - 1) * 10}`;
        break;
    }
  }
  
  return searchUrl;
};

// Helper function to extract search results
const extractSearchResults = async (page, engine) => {
  const results = await page.evaluate((searchEngine) => {
    let results = [];
    
    try {
      switch (searchEngine.toLowerCase()) {
        case 'google':
          // Use multiple fallback strategies for Google results
          let googleElements = [];
          
          // Try various selectors for Google results (from most specific to most general)
          const googleSelectors = [
            'div[data-async-context] div[jscontroller] > div',
            'div[data-async-context] div > div',
            '.g',
            '[data-header-feature] + div .g',
            '#search .g',
            '.rc',
            '.yuRUbf',
            'div:has(h3) div:has(a[href*="://"])'
          ];
          
          for (const selector of googleSelectors) {
            try {
              googleElements = Array.from(document.querySelectorAll(selector));
              if (googleElements.length > 0) break;
            } catch (e) {
              continue;
            }
          }
          
          const validResults = [];
          let position = 1;
          
          for (let i = 0; i < Math.min(googleElements.length, 20); i++) {
            const el = googleElements[i];
            
            // Try multiple selectors for title (h3 is most common)
            let titleEl = el.querySelector('h3') || 
                         el.querySelector('[role="heading"]') ||
                         el.querySelector('a h3') ||
                         el.querySelector('.LC20lb') ||
                         el.querySelector('.DKV0Md');
            
            // Try multiple selectors for link
            let linkEl = el.querySelector('a[href]') ||
                        el.querySelector('a[href*="://"]') ||
                        titleEl?.closest('a');
            
            // Skip if no title or link found
            if (!titleEl || !linkEl) continue;
            
            const title = titleEl.textContent.trim();
            const url = linkEl.href;
            
            // Skip invalid results
            if (!title || !url || url.includes('javascript:') || url.includes('google.com/search')) continue;
            
            // Try multiple selectors for snippet (description)
            let snippetEl = el.querySelector('[data-snf="nke7rc"] div') ||
                           el.querySelector('.VwiC3b') ||
                           el.querySelector('.s') ||
                           el.querySelector('.aCOpRe') ||
                           el.querySelector('.X5LH0c') ||
                           el.querySelector('.IsZvec') ||
                           el.querySelector('[data-content-feature]') ||
                           el.querySelector('span:not([style*="display: none"])');
            
            // If no specific snippet found, try to find any text content that looks like a description
            if (!snippetEl) {
              const textNodes = Array.from(el.querySelectorAll('span, div')).filter(node => {
                const text = node.textContent?.trim();
                return text && text.length > 50 && !text.includes('http') && !title.includes(text);
              });
              snippetEl = textNodes[0];
            }
            
            validResults.push({
              position: position++,
              title: title,
              url: url,
              snippet: snippetEl ? snippetEl.textContent.trim() : ''
            });
            
            // Stop when we have 10 valid results
            if (validResults.length >= 10) break;
          }
          
          results = validResults;
          break;
          
        case 'duckduckgo':
          // Enhanced DuckDuckGo selectors with fallbacks
          let duckElements = [];
          const duckSelectors = [
            '[data-result]',
            '.result',
            '.result--standard',
            'article[data-testid="result"]',
            '.results_links'
          ];
          
          for (const selector of duckSelectors) {
            try {
              duckElements = Array.from(document.querySelectorAll(selector));
              if (duckElements.length > 0) break;
            } catch (e) {
              continue;
            }
          }
          
          const validDuckResults = [];
          let duckPosition = 1;
          
          for (let i = 0; i < Math.min(duckElements.length, 20); i++) {
            const el = duckElements[i];
            
            // Multiple selectors for title
            const titleEl = el.querySelector('h2 a') ||
                           el.querySelector('.result__title a') ||
                           el.querySelector('a[data-testid="result-title-a"]') ||
                           el.querySelector('.result__a') ||
                           el.querySelector('h3 a');
            
            if (!titleEl) continue;
            
            const title = titleEl.textContent.trim();
            const url = titleEl.href;
            
            if (!title || !url || url.includes('javascript:')) continue;
            
            // Multiple selectors for snippet
            const snippetEl = el.querySelector('.result__snippet') ||
                             el.querySelector('.result__body') ||
                             el.querySelector('[data-testid="result-snippet"]') ||
                             el.querySelector('.result__extras');
            
            validDuckResults.push({
              position: duckPosition++,
              title: title,
              url: url,
              snippet: snippetEl ? snippetEl.textContent.trim() : ''
            });
            
            if (validDuckResults.length >= 10) break;
          }
          
          results = validDuckResults;
          break;
          
        case 'bing':
          // Enhanced Bing selectors with fallbacks
          let bingElements = [];
          const bingSelectors = [
            '.b_algo',
            '.b_algo_group .b_algo',
            '.b_results .b_algo',
            '.b_searchResponse .b_algo',
            'li[class*="algo"]'
          ];
          
          for (const selector of bingSelectors) {
            try {
              bingElements = Array.from(document.querySelectorAll(selector));
              if (bingElements.length > 0) break;
            } catch (e) {
              continue;
            }
          }
          
          const validBingResults = [];
          let bingPosition = 1;
          
          for (let i = 0; i < Math.min(bingElements.length, 20); i++) {
            const el = bingElements[i];
            
            // Multiple selectors for title
            const titleEl = el.querySelector('h2 a') ||
                           el.querySelector('h3 a') ||
                           el.querySelector('.b_title a') ||
                           el.querySelector('a[href]:first-of-type');
            
            if (!titleEl) continue;
            
            const title = titleEl.textContent.trim();
            const url = titleEl.href;
            
            if (!title || !url || url.includes('javascript:')) continue;
            
            // Multiple selectors for snippet
            const snippetEl = el.querySelector('.b_caption p') ||
                             el.querySelector('.b_dList') ||
                             el.querySelector('.b_snippet') ||
                             el.querySelector('.b_algoSlug') ||
                             el.querySelector('p:not(.b_title)');
            
            validBingResults.push({
              position: bingPosition++,
              title: title,
              url: url,
              snippet: snippetEl ? snippetEl.textContent.trim() : ''
            });
            
            if (validBingResults.length >= 10) break;
          }
          
          results = validBingResults;
          break;
      }
    } catch (error) {
      console.error('Error extracting search results:', error);
    }
    
    return results;
  }, engine);
  
  return results;
};

// Search endpoint - POST /search
router.post('/', asyncHandler(async (req, res) => {
  const { search: query, page = 1, engine = process.env.DEFAULT_SEARCH_ENGINE || 'google', sessionId } = req.body;
  
  if (!query) {
    return errorResponse(res, 'search is required', 400);
  }
  
  // Normalize engine to lowercase
  const normalizedEngine = engine.toLowerCase();
  
  // Validate engine
  const availableEngines = getAvailableEngines();
  if (!availableEngines.includes(normalizedEngine)) {
    return errorResponse(res, `Invalid search engine '${engine}'. Available engines: ${availableEngines.join(', ')}`, 400);
  }
  
  // Validate page number
  const pageNum = parseInt(page);
  if (isNaN(pageNum) || pageNum < 1) {
    return errorResponse(res, 'Page must be a positive integer', 400);
  }
  
  const result = await executeInSession(sessionId, async (session) => {
    // Ensure browser is running
    await ensureBrowserRunning();
    
    // Build search URL
    const searchUrl = buildSearchUrl(normalizedEngine, query, pageNum);
    
    // Navigate to search URL
    await session.page.goto(searchUrl, { 
      waitUntil: 'networkidle2', 
      timeout: 30000 
    });
    
    // Wait a bit for dynamic content to load
    await new Promise(resolve => setTimeout(resolve, 2000));
    
    // Extract search results
    const results = await extractSearchResults(session.page, normalizedEngine);
    
    // Generate concise markdown list of search results
    const markdown = results.map((result, index) => {
      let entry = `## ${result.position}. [${result.title}](${result.url})\n`;
      if (result.snippet) {
        // Truncate snippet to 150 characters for conciseness
        const snippet = result.snippet.length > 150 
          ? result.snippet.substring(0, 147) + '...' 
          : result.snippet;
        entry += `${snippet}\n`;
      }
      return entry;
    }).join('\n');
    
    // Create final markdown with header
    const finalMarkdown = `# Search Results: "${query}"\n\n` +
      `**Engine:** ${normalizedEngine} | **Page:** ${pageNum} | **Results:** ${results.length}\n\n` +
      markdown;
    
    return {
      search: {
        query,
        engine: normalizedEngine,
        page: pageNum,
        url: searchUrl,
        results,
        resultCount: results.length,
        markdown: finalMarkdown
      },
      message: `Found ${results.length} search results for "${query}" on ${normalizedEngine} (page ${pageNum})`
    };
  });
  
  return successResponse(res, result);
}));

// Get available search engines - GET /search/engines
router.get('/engines', asyncHandler(async (req, res) => {
  const engines = getAvailableEngines();
  const configured = {};
  
  engines.forEach(engine => {
    configured[engine] = {
      available: !!getSearchEngineUrl(engine),
      url: getSearchEngineUrl(engine) || null
    };
  });
  
  return successResponse(res, {
    available: engines,
    default: process.env.DEFAULT_SEARCH_ENGINE || 'google',
    configured
  });
}));

export default router;