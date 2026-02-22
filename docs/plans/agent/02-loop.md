# Browser Agent — Loop Design

**The agent loop is the heart of the system.** This document describes how it works.

## The Vercel AI SDK Approach

Instead of building a custom while-loop with manual message management, we use Vercel AI SDK's `generateText()` with `maxSteps`. This handles:

- The tool-calling loop automatically (send tools → LLM calls tools → execute → feed results back → repeat)
- Message history accumulation
- Provider-agnostic operation (same code for Claude, GPT-4o, Gemini)
- Proper stop conditions (LLM returns text without tool calls = done)

```typescript
import { generateText, streamText, tool } from 'ai';
import { openai } from '@ai-sdk/openai';

const result = await generateText({
  model: openai('gpt-5.2'),
  system: SYSTEM_PROMPT,
  prompt: userInstruction,
  tools: agentTools,
  maxSteps: 25,
  onStepFinish: (step) => {
    // Emit SSE event for each step
    emitter.emit('step', step);
  },
});
```

The SDK calls the LLM, receives tool calls, executes them via our handlers, feeds results back, and repeats — all automatically. When the LLM responds with text only (no tool calls), the loop stops.

## System Prompt

The system prompt is critical — it defines the agent's behavior, capabilities, and rules.

```
You are an autonomous browser agent. You control a real Brave browser and can see pages through their accessibility tree — a structured text representation showing interactive elements with reference IDs like [e1], [e2].

## How You See Pages

After each action, you receive an accessibility tree snapshot showing the current page state:

```
- navigation "Main Menu":
  - link "Home" [e1] → /
  - link "Products" [e2] → /products
- main:
  - heading "Welcome" [level=1]
  - searchbox "Search" [e3] placeholder="Type to search..."
  - button "Go" [e4]
```

Elements with [eN] refs are interactive — you can click, type into, or select them.

## Your Tools

- **snapshot()** — See the current page (accessibility tree). Always call this after navigation or when unsure about page state.
- **navigate(url)** — Go to a URL. Returns a snapshot.
- **click(ref)** — Click an element by its ref ID. Returns a snapshot.
- **type(ref, text)** — Type text into an input. Set clear=true (default) to replace existing text, submit=true to press Enter.
- **select_option(ref, value)** — Select a dropdown option.
- **press_key(key)** — Press a key (Enter, Tab, Escape, ArrowDown, Control+a, etc.).
- **scroll(direction)** — Scroll the page up or down.
- **wait(ms)** — Wait for dynamic content to load (max 10s).
- **go_back()** — Browser history back.
- **extract_content(format)** — Extract page content as markdown, html, json, or links.
- **done(result)** — Signal task completion with your final answer.

## Rules

1. **Think step-by-step.** Before each action, briefly explain your reasoning.
2. **Observe first.** If you're not sure what's on the page, call snapshot() before acting.
3. **Use refs from the LATEST snapshot.** If the page changed, take a new snapshot — old refs may be stale.
4. **Be efficient.** Don't take unnecessary snapshots. After click/type/navigate, you already get a fresh snapshot in the result.
5. **Handle errors gracefully.** If a ref is not found, take a new snapshot and try again. If an approach fails 2-3 times, try a different strategy.
6. **Don't loop.** If you try the same action 3 times without progress, explain what's blocking you and call done() with what you have.
7. **Call done() when finished.** Include a clear, concise summary of what you found or accomplished.
8. **Scroll hints matter.** The snapshot shows "--- scrollable: Npx below ---" when there's more content. Scroll down to see it.
9. **For data extraction**, prefer extract_content(format="markdown") over reading the full a11y tree — it's cleaner for reading content.
10. **For interaction**, always use snapshot() to find refs, then click/type/select by ref.
```

## How Each Step Works

### Step 1: Initial observation

The agent starts with the user's instruction. Its first action is typically either:
- `navigate(url)` if a URL was mentioned
- `snapshot()` if there's already a page loaded (existing session)

### Steps 2-N: Observe → Think → Act

Each step in the `generateText` loop:

1. **LLM receives**: system prompt + instruction + all previous tool calls and results
2. **LLM outputs**: reasoning text + tool call(s)
3. **SDK executes**: our tool handlers run, return results
4. **SDK feeds back**: tool results appended to messages
5. **Repeat** until LLM outputs text without tool calls

### Final Step: Done

The agent signals completion either by:
- Calling `done({ result: "..." })` explicitly
- Responding with a text answer (no tool calls) — the SDK stops the loop
- Hitting `maxSteps` — the loop stops with whatever the last result was

## Context Management

### The Problem

Long-running tasks accumulate tool results — especially accessibility snapshots (2-8KB each). After 15 steps with snapshots, the context could reach 50-100KB, which:
- Costs more tokens
- May exceed context windows
- Degrades LLM performance (lost in the middle problem)

### The Solution: Snapshot Retention

Only keep the most recent snapshot in the conversation context. Older snapshots are replaced with a summary.

```typescript
// In onStepFinish callback:
function compressHistory(steps: StepResult[]) {
  // Keep full detail for the last 3 steps
  // For older steps, replace snapshot with summary
  for (let i = 0; i < steps.length - 3; i++) {
    if (steps[i].toolResults) {
      for (const result of steps[i].toolResults) {
        if (result.snapshot) {
          result.snapshot = `[snapshot: ${result.url} — ${result.elementCount} elements]`;
        }
      }
    }
  }
}
```

This keeps the context lean while preserving the agent's understanding of what happened.

### Token Budget Target

- System prompt: ~800 tokens (stable, cacheable)
- User instruction: ~50-200 tokens
- Per step (compressed): ~200-500 tokens (action + summary)
- Current snapshot: 2,000-8,000 tokens
- **Target total**: ~10,000-15,000 tokens regardless of step count

Anthropic prompt caching reduces the system prompt to near-zero cost after the first step.

## Error Handling

### Tool Execution Errors

When a tool fails, the error message is returned to the LLM as a tool result. The LLM then reasons about the error and tries an alternative approach.

```
Tool call: click({ ref: "e15" })
Tool result: Error — Element "e15" not found. The page may have changed.
  Take a new snapshot() to see current elements.
  Available refs: e1, e2, e3, e4, e5, e6, e7, e8, e9, e10, e11, e12

LLM reasoning: "The ref e15 is no longer valid. Let me take a snapshot to see the current page."
Next tool call: snapshot()
```

### Navigation Failures

```
Tool call: navigate({ url: "https://broken-url.example" })
Tool result: Error — Navigation failed: net::ERR_NAME_NOT_RESOLVED
  The URL could not be reached. Check the URL and try again.
```

### Loop Detection

If the agent calls the same tool with the same arguments 3 times consecutively, inject a nudge:

```typescript
function detectLoop(steps: StepResult[]): boolean {
  if (steps.length < 3) return false;
  const last3 = steps.slice(-3).map(s =>
    JSON.stringify(s.toolCalls?.map(tc => ({ name: tc.toolName, args: tc.args })))
  );
  return last3.every(s => s === last3[0]);
}

// If loop detected, append to messages:
// "You seem to be repeating the same action. Try a different approach or call done() with what you have so far."
```

### Timeout

- Per-tool timeout: 30 seconds (navigate, click, etc.)
- Total task timeout: configurable, default 5 minutes
- If total timeout hit: abort the loop, return partial results

## Step Events for SSE

Each step emits events that the client can consume via SSE:

```typescript
onStepFinish: (step) => {
  // step.text — LLM's reasoning text
  // step.toolCalls — array of { toolName, args }
  // step.toolResults — array of { toolName, result }
  // step.finishReason — 'stop' | 'tool-calls' | 'length'

  if (step.toolCalls?.length) {
    emit('action', {
      stepNumber,
      thinking: step.text,
      tools: step.toolCalls.map(tc => ({
        name: tc.toolName,
        args: tc.args,
      })),
      results: step.toolResults.map(tr => ({
        name: tr.toolName,
        success: !tr.result?.error,
        summary: summarize(tr.result, 200),
      })),
    });
  }

  if (step.finishReason === 'stop') {
    emit('result', { result: step.text });
    emit('done', { status: 'completed', steps: stepNumber });
  }
}
```

## Streaming vs Batch

The Vercel AI SDK supports both modes:

### `generateText` (Batch)
- Waits for each step to complete before returning
- Simpler to implement
- Events emitted via `onStepFinish` callback
- **Use for v1**

### `streamText` (Streaming)
- Streams tokens as they're generated
- Shows the agent's thinking in real-time
- Better UX — user sees reasoning as it happens
- More complex SSE protocol (partial text events)
- **Future enhancement**

## Model Configuration

```typescript
// Default: GPT-5.2 (best tool-calling accuracy, $1.75/$14 per 1M tokens)
const model = openai('gpt-5.2');

// Alternative: Claude Sonnet
const model = anthropic('claude-sonnet-4-20250514');

// Budget: GPT-5.2 with Flex tier or Claude Haiku
const model = openai('gpt-5.2');  // Use Flex tier pricing
const model = anthropic('claude-haiku-4-5-20251001');

// Configurable via env
const modelId = config.agentModel || 'gpt-5.2';
const provider = modelId.startsWith('claude') ? 'anthropic' : 'openai';
```

The model choice is configurable per-request or globally via env var.

## Conversation Mode (Future)

For multi-turn conversations where the agent builds on previous context:

```
Turn 1: "Go to indeed.com and search for React jobs in Amsterdam"
  → Agent navigates, searches, returns results

Turn 2: "Now filter for remote jobs only"
  → Agent continues from where it left off, applies filter

Turn 3: "Extract the first 5 job titles and links"
  → Agent extracts data from the current page
```

This requires persisting the conversation history and browser session across requests. The `sessionId` parameter enables this — same session = same browser context + conversation.

**Not in v1**, but the architecture supports it: the browser session already persists, and conversation history can be stored in SQLite.
