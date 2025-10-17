# Puppeteer Real Browser (Local Copy)

This is a local copy of `puppeteer-real-browser` integrated directly into the project.

## Why Local?

The original `puppeteer-real-browser` package is no longer actively maintained. Since we needed to:
1. Fix bugs (e.g., handling when `browser.pages()` returns empty array)
2. Customize behavior for our use case
3. Ensure long-term maintainability

We've integrated it directly into our codebase.

## Changes from Original

1. **Fixed empty pages array bug**: Added check to create a new page if `browser.pages()` returns empty array
2. **Enhanced logging**: Added debug logging to track page creation
3. **Customizable**: Can now be modified directly for project-specific needs

## Dependencies

This module requires:
- `chrome-launcher`: Launches Chrome/Brave browser
- `rebrowser-puppeteer-core`: Puppeteer with anti-detection patches
- `ghost-cursor`: Realistic cursor movements
- `tree-kill`: Process cleanup

## Structure

- `index.mjs`: Main entry point, handles browser connection
- `module/pageController.mjs`: Page lifecycle and stealth enhancements
- `module/turnstile.mjs`: Cloudflare Turnstile bypass logic

## Usage

```javascript
import { connect } from './lib/puppeteer-real-browser/index.mjs';

const { browser, page } = await connect({
  headless: false,
  args: ['--display=:100'],
  customConfig: {
    chromePath: '/usr/bin/brave-browser',
    userDataDir: '/path/to/profile'
  },
  turnstile: true,
  disableXvfb: true
});
```

## License

Original code from puppeteer-real-browser (MIT License)
Modifications © 2025
