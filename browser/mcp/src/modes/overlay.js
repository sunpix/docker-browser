import { browserClient, delay, formatError } from '../helpers.js';
import { config } from '../config.js';

// Navigation tools
export const navigateTool = {
  name: 'navigate',
  description: 'Navigate to a URL',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'URL to navigate to' },
      sessionId: { type: 'string', description: 'Session ID (optional)' }
    },
    required: ['url']
  },
  async handler(args) {
    try {
      const result = await browserClient.navigate(args.url, args.sessionId);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

export const backTool = {
  name: 'back',
  description: 'Go back in browser history',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' }
    },
    required: ['sessionId']
  },
  async handler(args) {
    try {
      const result = await browserClient.back(args.sessionId);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

// Screenshot tool
export const screenshotTool = {
  name: 'screenshot',
  description: 'Take a screenshot (always turn on overlay first for interactive elements)',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' },
      overlay: { type: 'boolean', description: 'Enable overlay for interactive elements', default: true }
    },
    required: ['sessionId']
  },
  async handler(args) {
    try {
      if (args.overlay) {
        await browserClient.enableOverlay(args.sessionId);
      }
      const result = await browserClient.screenshot(args.sessionId);
      
      // Handle screenshot data according to MCP specification
      if (result.screenshot && result.screenshot.startsWith('data:image/png;base64,')) {
        const base64Data = result.screenshot.replace('data:image/png;base64,', '');
        return { 
          content: [
            { 
              type: 'image', 
              data: base64Data,
              mimeType: 'image/png'
            }
          ] 
        };
      } else {
        // Fallback for non-image responses
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      }
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

// Content fetching tools (markdown, links, etc)
export const fetchContentTool = {
  name: 'fetch_content',
  description: 'Fetch page content in various formats',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' },
      type: { 
        type: 'string', 
        enum: ['markdown', 'links', 'html', 'text'],
        description: 'Content type to fetch'
      },
      limit: { 
        type: 'number', 
        description: 'Maximum number of characters to return (optional)',
        default: 20000
      },
      offset: { 
        type: 'number', 
        description: 'Number of characters to skip from the beginning (optional)',
        default: 0
      }
    },
    required: ['sessionId', 'type']
  },
  async handler(args) {
    try {
      let result;
      switch (args.type) {
        case 'markdown':
          result = await browserClient.getMarkdown(args.sessionId);
          break;
        case 'links':
          result = await browserClient.getLinks(args.sessionId);
          break;
        case 'html':
          result = await browserClient.getHtml(args.sessionId);
          break;
        case 'text':
          result = await browserClient.getText(args.sessionId);
          break;
        default:
          throw new Error(`Invalid content type: ${args.type}`);
      }
      
      // Apply offset and character limit if specified
      let content = JSON.stringify(result, null, 2);
      const offset = args.offset || 0;
      const limit = args.limit || 20000;
      
      // Apply offset first
      if (offset > 0) {
        content = content.substring(offset);
      }
      
      // Then apply limit
      if (content.length > limit) {
        content = content.substring(0, limit) + `\n\n... [Content truncated at ${limit} characters]`;
      }
      
      // Add offset info if used
      if (offset > 0) {
        content = `[Content starts at character ${offset}]\n\n` + content;
      }
      
      return { content: [{ type: 'text', text: content }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

// Scrolling tools
export const scrollDownTool = {
  name: 'scroll_down',
  description: 'Scroll down on the page',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' },
      pixels: { type: 'number', description: 'Pixels to scroll', default: 500 }
    },
    required: ['sessionId']
  },
  async handler(args) {
    try {
      const result = await browserClient.scrollDown(args.sessionId, args.pixels || 500);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

export const scrollUpTool = {
  name: 'scroll_up',
  description: 'Scroll up on the page',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' },
      pixels: { type: 'number', description: 'Pixels to scroll', default: 500 }
    },
    required: ['sessionId']
  },
  async handler(args) {
    try {
      const result = await browserClient.scrollUp(args.sessionId, args.pixels || 500);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

// Interaction tools
export const clickOverlayTool = {
  name: 'click_overlay',
  description: 'Click on an element using overlay ID',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' },
      id: { type: 'string', description: 'Overlay element ID to click' }
    },
    required: ['sessionId', 'id']
  },
  async handler(args) {
    try {
      const result = await browserClient.clickOverlay(args.sessionId, args.id);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

export const typeTool = {
  name: 'type',
  description: 'Type text into focused element',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' },
      text: { type: 'string', description: 'Text to type' }
    },
    required: ['sessionId', 'text']
  },
  async handler(args) {
    try {
      const result = await browserClient.type(args.sessionId, args.text);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

export const keyTool = {
  name: 'key',
  description: 'Press key combinations (examples: Enter, Escape, Ctrl+A, Cmd+C, Tab, Shift+Tab)',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string', description: 'Session ID' },
      key: { type: 'string', description: 'Key or key combination to press' }
    },
    required: ['sessionId', 'key']
  },
  async handler(args) {
    try {
      const result = await browserClient.key(args.sessionId, args.key);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Error: ${formatError(error)}` }], isError: true };
    }
  }
};

// Tool collections for different endpoints
export const fetchTools = []; // fetch endpoint gets no session tools

export const overlayTools = [
  navigateTool,
  backTool,
  screenshotTool,
  fetchContentTool,
  scrollDownTool,
  scrollUpTool,
  clickOverlayTool,
  typeTool,
  keyTool
];