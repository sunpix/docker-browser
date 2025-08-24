#!/usr/bin/env node

// Test script for the fetch mode
import { config } from '../src/config.js';

// Override config for container internal testing BEFORE importing anything else
// When running inside container, use internal port 3000 instead of external 9941
if (process.env.NODE_ENV === 'development' && config.browserApiUrl.includes('9941')) {
  config.browserApiUrl = 'http://localhost:3000';
}

import { fetchTool } from '../src/modes/fetch.js';

async function testFetch() {
  console.log(`Testing browser_fetch tool...\n`);
  console.log(`Config API URL: ${config.browserApiUrl}`);
  
  // Test direct API access first
  try {
    const response = await fetch('http://localhost:3000/status');
    console.log(`Direct API test: ${response.status}`);
  } catch (error) {
    console.log(`Direct API test failed: ${error.message}`);
  }
  console.log();
  
  const testCases = [
    {
      name: 'Basic Markdown Fetch',
      args: { url: 'https://example.com', type: 'md' }
    },
    {
      name: 'HTML Content Fetch', 
      args: { url: 'https://example.com', type: 'html' }
    },
    {
      name: 'JSON Structured Data',
      args: { url: 'https://example.com', type: 'json' }
    },
    {
      name: 'Metadata Extraction',
      args: { url: 'https://example.com', type: 'metadata' }
    }
  ];
  
  for (const testCase of testCases) {
    console.log(`\n--- ${testCase.name} ---`);
    
    try {
      const startTime = Date.now();
      const result = await fetchTool.handler(testCase.args);
      const duration = Date.now() - startTime;
      
      console.log(`✓ Success (${duration}ms)`);
      
      // Show preview of result
      const content = result.content[0].text;
      const preview = typeof content === 'string' 
        ? content.substring(0, 200) + (content.length > 200 ? '...' : '')
        : JSON.stringify(content).substring(0, 200) + '...';
        
      console.log(`Preview: ${preview}`);
      
    } catch (error) {
      console.log(`✗ Failed: ${error.message}`);
    }
  }
  
  console.log('\n--- Test Summary ---');
  console.log('Test completed. Check browser API is running with: ./app.sh status');
}

// Run tests if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  testFetch().catch(error => {
    console.error('Test failed:', error);
    process.exit(1);
  });
}