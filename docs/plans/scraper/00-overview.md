# Autonomous Scraper — Overview

> Plan for building an autonomous, self-healing scraper system on FrontBrowser v3.
> Date: 2026-02-22

---

## Problem

Extracting structured data from websites today requires manual script writing for each site. When sites change their layout, scripts break silently and need manual fixing. This is expensive in developer time and brittle in production.

## Solution: Two-Phase Scraper

### Phase 1: Script Generation (Expensive, One-time)

An AI agent navigates to the target URL, analyzes the page structure (listing pages, detail pages, pagination patterns), and generates a Playwright script that can extract the desired data. This script is tested against the live site, validated, and stored.

**Cost**: ~$0.05–0.20 per generation (one Sonnet/GPT-4o call for analysis + reasoning)

### Phase 2: Script Execution (Cheap, Repeated)

The stored Playwright script runs directly — no expensive AI reasoning needed. However, the script can call **cheap LLM tools** (`llm.extract()`, `llm.summarize()`, `llm.generateTags()`) for text→JSON extraction tasks that are impossible with pure selectors (e.g., parsing unstructured job descriptions into structured fields).

**Cost**: ~$0.001–0.01 per execution (only cheap GPT-5 Nano / Haiku calls for extraction)

### Phase 3: Auto-Healing (On-Demand)

When a script run produces unexpected output (empty results, schema validation failure, navigation errors), the system automatically detects the failure and attempts to heal:

1. **Quick heal** — Re-analyze the page, patch broken selectors in the script
2. **Full regeneration** — If quick heal fails, fall back to Phase 1

**Cost**: Quick heal ~$0.02, Full regeneration ~$0.10–0.20

## Use Case: JobNext

**Input**: `https://company.com/careers`

**Output**:
```json
{
  "scraper_id": "scr_abc123",
  "url": "https://company.com/careers",
  "extracted_at": "2026-02-22T10:30:00Z",
  "items": [
    {
      "title": "Senior Frontend Developer",
      "company": "TechCorp",
      "location": "Amsterdam, NL",
      "type": "Full-time",
      "salary": "€70,000 - €90,000",
      "description": "We are looking for...",
      "requirements": ["5+ years React", "TypeScript", "GraphQL"],
      "summary": "Senior frontend role at TechCorp Amsterdam, requiring 5+ years React/TS experience.",
      "tags": ["frontend", "react", "typescript", "senior", "amsterdam"],
      "url": "https://company.com/careers/senior-frontend",
      "posted_date": "2026-02-15"
    }
  ],
  "metadata": {
    "total_items": 12,
    "pages_scraped": 3,
    "duration_ms": 45000,
    "llm_calls": 14,
    "estimated_cost_usd": 0.003
  }
}
```

**Flow**:
1. `POST /scraper` with `{ url: "https://company.com/careers", type: "jobs" }` → Agent creates + tests script → Returns `scraper_id`
2. `POST /scraper/scr_abc123/run` → Runs stored script → Returns JSON above
3. Cron job or webhook triggers re-runs. If site layout changes, auto-healing kicks in.

## Design Principles

1. **Execution cost ≈ zero AI** — Second run uses only cheap LLM for text extraction, not for navigation/reasoning
2. **Schema-driven** — Output schemas are defined (or inferred) at creation time, enabling validation and healing detection
3. **Progressive healing** — Try cheap fixes first (selector patching), escalate to full regeneration only when necessary
4. **Reuse existing infrastructure** — Build on FrontBrowser's `scriptRunner`, `contentExtractor`, `sessionManager`, and `modelRouter`
5. **Tenant-isolated** — Each scraper belongs to a tenant, runs in their browser sandbox

## Related Research

- [Agent Architecture Patterns](../../research/agents/02-architecture-patterns.md) — ReAct loop, Orchestrator-Worker
- [Browser Agent Analysis](../../research/agents/03-browser-agents-analysis.md) — Stagehand, Browser-Use patterns
- [Model Routing & Cost](../../research/agents/04-model-routing-cost.md) — Multi-model cost optimization
- [Tool Design](../../research/agents/05-tool-design-browser.md) — Browser tool patterns, accessibility tree
- [FrontBrowser Integration](../../research/agents/06-frontbrowser-integration.md) — Agent integration proposal
- [Chrome Extension Research](../../research/claude-code-chrome-plugin/research/) — Accessibility tree implementation
