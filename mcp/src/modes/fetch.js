import { browserClient, delay, formatError } from '../helpers.js';
import { config } from '../config.js';

export const fetchTool = {
  name: 'browser_fetch',
  description: 'Fetch content from a URL using a real browser. Navigates to the page, waits for it to load, and retrieves content in the specified format.',
  inputSchema: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The URL to navigate to and fetch content from',
      },
      type: {
        type: 'string',
        enum: ['json', 'md', 'html', 'links', 'metadata'],
        description: 'The format to retrieve the content in. Options: json (structured data), md (markdown), html (raw HTML), links (all links on page), metadata (page metadata)',
        default: 'md',
      },
      waitTime: {
        type: 'number',
        description: 'Additional time to wait after page load (in milliseconds)',
        default: 2000,
      },
      sessionId: {
        type: 'string',
        description: 'Optional session ID to reuse an existing browser session',
      },
    },
    required: ['url'],
  },
  
  async handler(args) {
    const { url, type = 'md', waitTime = config.defaultWaitTime, sessionId } = args;
    
    try {
      // Navigate to the URL
      const navigateResponse = await browserClient.navigate(url, sessionId);
      const currentSessionId = navigateResponse.sessionId;
      
      // Wait for content to load
      await delay(waitTime);

      // Fetch content based on type
      let content;
      
      switch (type) {
        case 'json':
          // Get structured data (HTML + extracted text)
          const htmlResponse = await browserClient.getHtml(currentSessionId);
          const textResponse = await browserClient.getText(currentSessionId);
          
          content = {
            url: navigateResponse.url,
            title: navigateResponse.title || '',
            html: htmlResponse.html,
            text: textResponse.text,
            sessionId: currentSessionId,
          };
          break;
          
        case 'md':
          const mdResponse = await browserClient.getMarkdown(currentSessionId);
          content = mdResponse.markdown;
          break;
          
        case 'html':
          const htmlOnlyResponse = await browserClient.getHtml(currentSessionId);
          content = htmlOnlyResponse.html;
          break;
          
        case 'links':
          const linksResponse = await browserClient.getLinks(currentSessionId);
          content = linksResponse.links;
          break;
          
        case 'metadata':
          // Get page metadata
          const metaHtmlResponse = await browserClient.getHtml(currentSessionId);
          const extractedMetadata = browserClient.extractMetadata(metaHtmlResponse.html);
          
          content = {
            url: navigateResponse.url,
            title: navigateResponse.title || extractedMetadata.title || '',
            metadata: extractedMetadata,
            sessionId: currentSessionId,
          };
          break;
          
        default:
          throw new Error(`Invalid type: ${type}`);
      }

      return {
        content: [
          {
            type: 'text',
            text: typeof content === 'object' ? JSON.stringify(content, null, 2) : content,
          },
        ],
      };
      
    } catch (error) {
      const errorMessage = formatError(error);
      
      return {
        content: [
          {
            type: 'text',
            text: `Error fetching content from ${url}: ${errorMessage}`,
          },
        ],
        isError: true,
      };
    }
  }
};