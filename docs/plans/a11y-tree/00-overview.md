# LLM-Optimized Accessibility Tree — Overview

> Replacing the native CDP accessibility tree with a hybrid, LLM-optimized
> representation that combines the best of a11y semantics, DOM structure,
> and spatial awareness — without screenshots.

**Date**: 2026-02-22
**Status**: Plan
**Depends on**: `contentExtractor.ts` (`getEnrichedSnapshot()`)

---

## The Problem

FrontBrowser currently calls `Accessibility.getFullAXTree` via CDP and renders
it as indented text with role/name/value and interactive element refs (`e1`, `e2`, ...).
This works, but has significant gaps compared to state-of-the-art browser agents:

### What We Lose with the Native A11y Tree Alone

| Gap | Impact | Who Solves It |
|-----|--------|---------------|
| **No spatial/position data** | LLM can't reason about layout (sidebar vs main, above vs below) | Browser-Use, Stagehand |
| **Missing clickable elements** | `<div onclick>`, `<tr>` with event delegation, CSS `cursor:pointer` — all invisible | Browser-Use |
| **No heading levels** | `[heading]` without `[level=2]` loses page hierarchy | Playwright MCP |
| **No placeholder text** | Textbox context missing for form understanding | Playwright MCP |
| **No viewport awareness** | Full-page dump wastes tokens on offscreen content | Browser-Use, Claude Chrome |
| **No text content near interactive elements** | LLM can't read labels, prices, descriptions adjacent to buttons | Stagehand |
| **No iframe support** | Cross-frame content invisible | Stagehand |
| **No size control** | Complex pages explode to 100KB+ with no trimming | All modern agents |
| **Single-child chain noise** | `list > listitem > link` chains inflate tree without adding info | Browser-Use |
| **No stale ref detection** | Clicking an element from a previous snapshot silently targets the wrong thing | Playwright MCP |

### What Works Well (Keep)

- CDP `Accessibility.getFullAXTree` as the primary data source
- Role-based filtering (`KEEP_ROLES`, `SKIP_ROLES`)
- Interactive element ref system (`e1`, `e2`, ...)
- State flags (checked, disabled, expanded, pressed, required)
- URL extraction and cleaning
- CSS-selector scoping via `rootSelector`

---

## The Solution: Hybrid Enriched Tree

Build a **three-source merge** (like Browser-Use) with **LLM-optimized output**
(like Playwright MCP), keeping our existing ref system and API surface:

```
CDP Sources (parallel)                    Processing                    Output
─────────────────────                    ──────────                    ──────

Accessibility.getFullAXTree  ──┐
                               ├──> Merge by       ──> Prune &    ──> LLM-optimized
DOM.getDocument              ──┤    backendNodeId       flatten        indented text
                               │                                      with refs
DOMSnapshot.captureSnapshot  ──┘
  (bounding boxes only)
```

### What Each Source Contributes

| Source | Provides | Size |
|--------|----------|------|
| **A11y tree** | Roles, computed names, states, semantic structure | Small |
| **DOM tree** | Event listeners, `data-*` attrs, tag names, shadow DOM content | Medium |
| **DOM snapshot** | Bounding boxes (`x, y, width, height`), visibility, viewport intersection | Medium |

### Design Principles

1. **A11y-first**: The accessibility tree remains the primary structure. DOM/snapshot data enriches it, not replaces it.
2. **Token-conscious**: Output stays under 15,000 tokens for typical pages. Hard limit at 50,000 chars.
3. **Viewport-aware**: Default mode returns only elements in (or near) the current viewport.
4. **Progressive disclosure**: Overview mode (landmarks + interactive) → drill-down into specific regions.
5. **No screenshots**: Text-only representation — spatial data comes from bounding boxes, not pixels.
6. **Backward compatible**: Same API surface (`/get/content?format=atree`), same ref system, same types.

---

## Plan Documents

| Document | Contents |
|----------|----------|
| [01-architecture.md](./01-architecture.md) | Data pipeline, merge algorithm, output format |
| [02-enrichment.md](./02-enrichment.md) | DOM enrichment: clickability detection, text extraction, iframe handling |
| [03-output-format.md](./03-output-format.md) | LLM-optimized serialization format with examples |
| [04-viewport-and-pruning.md](./04-viewport-and-pruning.md) | Viewport filtering, tree pruning, size control |
| [05-implementation.md](./05-implementation.md) | File changes, API changes, migration path |
| [06-ref-to-selector.md](./06-ref-to-selector.md) | Converting ephemeral refs to durable Playwright selectors for script export |
| [07-content-selectors.md](./07-content-selectors.md) | The two-container pattern: link container + content container + `llm.extract()` |

---

## Scope

**In scope:**
- Enriched `getEnrichedSnapshot()` that merges a11y + DOM + spatial data
- LLM-optimized output format (YAML-like, Playwright MCP style)
- Viewport-aware filtering with spatial annotations
- Clickability detection for non-semantic interactive elements
- Heading levels, placeholder text, description text
- Tree flattening (collapse single-child wrapper chains)
- Size-controlled output with intelligent trimming
- Versioned refs for stale detection
- Modes: `full`, `viewport`, `interactive`

**Out of scope (future):**
- Screenshot capture or vision-based perception
- MCP server protocol (separate plan)
- Agent tool execution engine (separate plan)
- iframe cross-frame stitching (complex, phase 2)
- DOM mutation observation / live updates
