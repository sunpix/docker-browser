# Multi-Agent Architecture Patterns for Browser Automation

Research findings for FrontBrowser v3 agent system design.

**Date**: 2026-02-22
**Scope**: Agent architecture patterns, multi-agent orchestration, browser automation agent design, state management, and real-world reference implementations.

---

## Table of Contents

1. [Agent Architecture Patterns](#1-agent-architecture-patterns)
   - [1.1 ReAct (Reasoning + Acting)](#11-react-reasoning--acting)
   - [1.2 Plan-and-Execute](#12-plan-and-execute)
   - [1.3 Tool-Use Loop](#13-tool-use-loop)
   - [1.4 Router / Dispatcher](#14-router--dispatcher)
   - [1.5 Reflection / Self-Correction](#15-reflection--self-correction)
   - [1.6 Hierarchical Agent Delegation](#16-hierarchical-agent-delegation)
2. [Multi-Agent Orchestration](#2-multi-agent-orchestration)
   - [2.1 Orchestrator-Worker](#21-orchestrator-worker)
   - [2.2 Sequential Pipeline](#22-sequential-pipeline)
   - [2.3 Parallel Fan-Out / Gather](#23-parallel-fan-out--gather)
   - [2.4 Handoff Patterns](#24-handoff-patterns)
   - [2.5 Shared Context and Memory](#25-shared-context-and-memory)
3. [Sub-Agent Design for Browser Automation](#3-sub-agent-design-for-browser-automation)
   - [3.1 Playwright Script Generator Agent](#31-playwright-script-generator-agent)
   - [3.2 Content Extraction Sub-Agent](#32-content-extraction-sub-agent)
   - [3.3 Page Analyzer Agent](#33-page-analyzer-agent)
   - [3.4 Error Recovery and Self-Healing](#34-error-recovery-and-self-healing)
4. [State Management](#4-state-management)
   - [4.1 Conversation Context Across Agent Calls](#41-conversation-context-across-agent-calls)
   - [4.2 Tool Result Accumulation](#42-tool-result-accumulation)
   - [4.3 Session Persistence Between Requests](#43-session-persistence-between-requests)
5. [Real-World Reference Architectures](#5-real-world-reference-architectures)
   - [5.1 Browser-Use](#51-browser-use)
   - [5.2 Stagehand (Browserbase)](#52-stagehand-browserbase)
   - [5.3 LaVague](#53-lavague)
   - [5.4 AgentQL](#54-agentql)
   - [5.5 Skyvern](#55-skyvern)
6. [Anthropic's Composable Patterns](#6-anthropics-composable-patterns)
7. [TypeScript Frameworks and SDKs](#7-typescript-frameworks-and-sdks)
8. [Recommended Architecture for FrontBrowser](#8-recommended-architecture-for-frontbrowser)
9. [Sources](#9-sources)

---

## 1. Agent Architecture Patterns

### 1.1 ReAct (Reasoning + Acting)

**Origin**: Google Research paper "ReAct: Synergizing Reasoning and Acting in Language Models" (2022), now the dominant pattern in production agent systems.

**Core Loop**:

```
while not done:
    1. THINK  -- LLM reasons about current state and goal
    2. ACT    -- LLM selects and invokes a tool
    3. OBSERVE -- System captures tool output
    4. REPEAT -- Feed observation back, LLM decides next step or final answer
```

**How it works**: At each iteration the model can either respond with text (ending the loop) or call a tool (continuing the loop). The LLM interleaves natural language reasoning traces with tool invocations, producing a chain of thought that is grounded in real observations.

**TypeScript implementation** (Vercel AI SDK):

```typescript
import { generateText } from 'ai';
import { openai } from '@ai-sdk/openai';

const { text } = await generateText({
  model: openai('gpt-4o'),
  system: 'You are a browser automation agent...',
  prompt: userTask,
  tools: {
    navigate: { description: 'Navigate to URL', parameters: z.object({ url: z.string() }), execute: async ({ url }) => { /* playwright code */ } },
    click: { description: 'Click element', parameters: z.object({ selector: z.string() }), execute: async ({ selector }) => { /* ... */ } },
    extract: { description: 'Extract page content', parameters: z.object({ schema: z.any() }), execute: async ({ schema }) => { /* ... */ } },
  },
  maxSteps: 20,  // Maximum tool-use iterations
});
```

**When to use**: Open-ended tasks where the number and type of steps cannot be predetermined. The agent must adapt its strategy based on what it discovers at runtime.

**Strengths**: Flexible, adaptive, good for exploratory tasks.
**Weaknesses**: Can be expensive (many LLM calls per task), risk of loops/stagnation, harder to debug than deterministic workflows.

**FrontBrowser relevance**: The main "Playwright script generator" agent should use ReAct as its core loop -- reasoning about the page state, deciding what action to take, observing the result, and iterating until the automation goal is met.

---

### 1.2 Plan-and-Execute

**Core idea**: Separate strategic planning from tactical execution. A Planner LLM creates a multi-step plan upfront, then an Executor agent (often a simpler/cheaper model) carries out each step sequentially.

**Architecture**:

```
USER TASK
    |
    v
[PLANNER] -- Creates numbered step list or DAG
    |
    v
[EXECUTOR] -- Executes step 1 with tools
    |          Returns result
    v
[PLANNER] -- Reviews result, may re-plan
    |
    v
[EXECUTOR] -- Executes step 2...
    |
    v
  ... until complete
```

**Two core components**:
- **Planner**: Uses the LLM's reasoning to map out required steps, handle ambiguities, and deal with edge cases. Outputs a structured plan (numbered list, DAG, or dependency graph).
- **Executor**: A separate agent equipped with tools that receives high-level objectives and determines the concrete tools and methods to achieve them.

**Advanced variant -- ReWOO**: The planner outputs a complete plan with variable assignments (e.g., `$result1 = search("query")`), and a Task Fetching Unit schedules tasks for execution as soon as dependencies are met, enabling maximum parallelism without requiring an LLM call per step.

**When to use**: Complex, multi-step tasks where upfront planning improves reliability. Particularly effective when the task structure is somewhat predictable but requires adaptation at execution time.

**FrontBrowser relevance**: For complex automation workflows ("log in, navigate to settings, change profile, download export"), a Plan-and-Execute approach lets a powerful model (Claude) create the plan while a cheaper model executes each Playwright step. Re-planning handles dynamic page changes.

---

### 1.3 Tool-Use Loop

**Core idea**: The simplest agentic pattern -- a `while` loop wrapping alternating LLM API calls and tool executions. This is what Anthropic recommends as the starting point.

**Pattern**:

```typescript
async function agentLoop(task: string, tools: Tool[], maxSteps = 20): Promise<string> {
  const messages: Message[] = [{ role: 'user', content: task }];

  for (let step = 0; step < maxSteps; step++) {
    const response = await llm.chat({ messages, tools });

    if (response.stopReason === 'end_turn') {
      return response.content;  // Final answer
    }

    // Execute tool calls
    for (const toolCall of response.toolCalls) {
      const result = await executeTool(toolCall.name, toolCall.input);
      messages.push({ role: 'tool', content: result, toolCallId: toolCall.id });
    }
  }

  return 'Max steps reached';
}
```

**Key principle from Anthropic**: "Agents can be used for open-ended problems where it's difficult or impossible to predict the required number of steps, and where you can't hardcode a fixed path. The LLM will potentially operate for many turns, and you must have some level of trust in its decision-making."

**When to use**: As the default starting point. Anthropic explicitly recommends not reaching for complex frameworks first: "Start with simple prompts, optimize them with comprehensive evaluation, and add multi-step agentic systems only when simpler solutions fall short."

---

### 1.4 Router / Dispatcher

**Core idea**: A dedicated LLM call classifies the input and routes it to a specialized downstream handler. The router acts as a lightweight classifier, not a full reasoning agent.

**Pattern**:

```typescript
type Route = 'content_extraction' | 'form_filling' | 'navigation' | 'data_scraping';

async function routeTask(task: string): Promise<Route> {
  const response = await llm.chat({
    messages: [{ role: 'user', content: task }],
    system: `Classify the browser automation task into one of: content_extraction, form_filling, navigation, data_scraping. Respond with only the category.`,
  });
  return response.content as Route;
}

// Route to specialized agent
const route = await routeTask(userTask);
const handlers: Record<Route, Agent> = {
  content_extraction: contentAgent,
  form_filling: formAgent,
  navigation: navigationAgent,
  data_scraping: scrapingAgent,
};
const result = await handlers[route].execute(userTask);
```

**Three implementation techniques**:
1. **Function calling**: LLM selects a "route" function with the category as parameter
2. **Intent-based routing**: LLM classifies intent, system maps intent to handler
3. **Code routing**: Deterministic rules (regex, keyword matching) for known patterns, LLM fallback for ambiguous cases

**Best practices**:
- Use a fast, cheap model for routing (GPT-4o-mini, Claude Haiku)
- Provide 2-3 few-shot examples of queries and correct routes in the prompt
- Keep routes mutually exclusive to avoid ambiguity

**FrontBrowser relevance**: The main agent endpoint (`/run`) should route incoming tasks to specialized sub-agents. Simple extraction tasks go to a lightweight content agent; complex multi-step workflows go to the full Playwright generator; form-filling goes to a specialized form agent.

---

### 1.5 Reflection / Self-Correction

**Core idea**: After generating output, the agent evaluates its own work, identifies issues, and refines iteratively. Implements a generate-critique-refine cycle.

**Pattern**:

```
GENERATE --> CRITIQUE --> REFINE --> (loop until satisfactory)
```

**Three-phase cycle**:
1. **Generation**: Agent produces initial output (e.g., a Playwright script)
2. **Reflection**: Same or different LLM evaluates the output against criteria (correctness, completeness, edge cases)
3. **Refinement**: Agent incorporates critique and produces improved version

**Stopping criteria**:
- Fixed number of iterations (e.g., max 3 refinement rounds)
- Quality threshold met (critic returns "satisfactory")
- Minimal delta between iterations (changes are negligible)

**Variant -- Generator and Critic** (Google ADK): Separate agents for generation and validation. The critic uses a `LoopAgent` with `condition_key` and `exit_condition` ("PASS" triggers loop break). This is especially useful for code generation where syntax and correctness can be mechanically verified.

**FrontBrowser relevance**: Generated Playwright scripts should go through a reflection loop:
1. Generate script from natural language task
2. Validate syntax (static analysis, TypeScript compilation)
3. Dry-run in sandbox (does it throw errors?)
4. Refine based on errors
5. Execute against real browser

---

### 1.6 Hierarchical Agent Delegation

**Core idea**: Agents are organized in a tree structure where higher-level agents decompose goals and delegate to specialized lower-level agents. Each layer adds specificity.

**Three canonical layers** (from research):
1. **Strategy Layer**: High-level goal interpretation and decomposition
2. **Planning Layer**: Mid-level task planning and sequencing
3. **Execution Layer**: Concrete tool use and action execution

**Implementation approaches**:

**Agent-as-Tool**: Wrap a sub-agent's entire workflow as a single tool call:

```typescript
const contentExtractionTool = {
  name: 'extract_content',
  description: 'Extract structured content from a webpage using AI',
  parameters: z.object({ url: z.string(), format: z.enum(['markdown', 'json', 'links']) }),
  execute: async (params) => {
    // This internally runs a complete sub-agent with its own LLM calls
    return await contentExtractionAgent.run(params);
  }
};
```

**Spawn and Delegate**: Main agent spawns focused sub-agents with isolated contexts:

```typescript
// Main orchestrator
const results = await Promise.all([
  spawnSubAgent('content-analyzer', { task: 'Analyze page structure', page: snapshot }),
  spawnSubAgent('form-detector', { task: 'Find all forms', page: snapshot }),
  spawnSubAgent('nav-mapper', { task: 'Map navigation paths', page: snapshot }),
]);
const synthesized = await orchestrator.synthesize(results);
```

**Best practices**:
- Only specialist/worker agents should have tools; the orchestrator focuses on decomposition and synthesis
- Sub-agents should have delegation disabled to prevent recursive spawning
- Each sub-agent gets a clear, specific task subject for traceability
- Start with 2-4 parallel sub-agents; scale up after proven stability

---

## 2. Multi-Agent Orchestration

### 2.1 Orchestrator-Worker

The most commonly used multi-agent architecture for complex, runtime-emergent problem structures.

**Architecture**:

```
USER TASK
    |
    v
[ORCHESTRATOR] -- Analyzes task, creates subtasks
    |
    +--> [WORKER A] -- Specialized (e.g., content extraction)
    |        |
    |        v (result)
    |
    +--> [WORKER B] -- Specialized (e.g., form filling)
    |        |
    |        v (result)
    |
    v
[SYNTHESIZER] -- Aggregates worker outputs into final result
```

**Three key components**:
1. **Orchestrator**: LLM that analyzes the request and creates a plan by breaking it into subtasks
2. **Workers**: Specialized chains/agents that each handle one type of subtask
3. **Synthesizer**: LLM that integrates all worker outputs into a coherent final answer

**Implementation challenges**:
- **Dynamic Routing**: Deciding which worker handles each subtask based on content, not just type
- **Context Continuity**: Workers need enough context from the orchestrator to execute without full history
- **Seamless Handoffs**: Tasks must transfer between agents without losing critical information
- **Error Handling**: Detecting worker failures and recovering gracefully (retry, fallback, skip)

**Framework comparison for orchestrator-worker** (from Arize AI research):

| Framework | Orchestrator | Handoff Mechanism | Parallelism | Memory |
|-----------|-------------|-------------------|-------------|--------|
| **LangGraph** | Directed execution graph | Command API | Native fan-out/fan-in | Checkpointed state, resumable |
| **Mastra** (TS) | Supervisor + Workflows | Delegation as tool calls | Parallel workflow steps, suspend-resume | Working memory, message history, semantic recall |
| **CrewAI** | Manager agent | Explicit task delegation | In-crew and multi-crew parallel | Short-term, long-term, entity memory |
| **OpenAI Agents SDK** | Runner loop | Handoffs as tool calls | Sequential default | Session-based shared context |
| **Google ADK** | SequentialAgent/ParallelAgent | LLM-driven delegation | Native parallel agents | Session state with output keys |

**FrontBrowser relevance**: The main `/run` endpoint should use an orchestrator that decomposes complex automation tasks into sub-tasks, delegates to specialized workers (navigation worker, form worker, extraction worker), and synthesizes results. The orchestrator can use a powerful model (Claude Sonnet/Opus) while workers use cheaper models (Haiku, GPT-4o-mini).

---

### 2.2 Sequential Pipeline

**Pattern**: Agents arranged in a strict assembly line, each passing output to the next.

```
[Agent A] --> [Agent B] --> [Agent C] --> Final Output
 (parse)      (extract)     (format)
```

**Characteristics**:
- Linear, deterministic, easy to debug
- Each agent has a single responsibility
- State flows forward through `output_key` in shared session state
- No cycles or backtracking

**When to use**: Data processing pipelines where order matters and steps are independent. Example: Parse URL -> Load page -> Extract content -> Format as markdown -> Return.

**Implementation** (Google ADK style):

```typescript
const pipeline = new SequentialPipeline([
  new Agent('page-loader', { outputKey: 'pageState' }),
  new Agent('content-extractor', { inputKey: 'pageState', outputKey: 'rawContent' }),
  new Agent('formatter', { inputKey: 'rawContent', outputKey: 'formattedResult' }),
]);
```

---

### 2.3 Parallel Fan-Out / Gather

**Pattern**: Multiple agents execute simultaneously on independent aspects of a task, then a synthesizer aggregates results.

```
                +--> [Agent A] --+
                |                |
USER TASK --+--+--> [Agent B] --+--> [SYNTHESIZER] --> Final Output
                |                |
                +--> [Agent C] --+
```

**Key implementation detail**: Each parallel agent writes to a unique state key to prevent race conditions:

```typescript
const results = await Promise.all([
  securityAgent.analyze(script),      // -> { securityIssues: [...] }
  performanceAgent.analyze(script),   // -> { perfIssues: [...] }
  accessibilityAgent.analyze(script), // -> { a11yIssues: [...] }
]);
const report = await synthesizer.merge(results);
```

**When to use**: Latency-sensitive operations where independent tasks can run concurrently. Code review, multi-source data gathering, parallel page analysis.

**FrontBrowser relevance**: When analyzing a complex page, fan out to parallel sub-agents: one extracts text content, one maps interactive elements, one identifies forms, one captures accessibility tree. Synthesize into a comprehensive page model.

---

### 2.4 Handoff Patterns

Critical for multi-agent systems -- how context transfers between agents without loss.

**Pattern 1 -- Agents as Tools** (lightweight handoff):
The parent agent treats a sub-agent as a function call. The sub-agent sees only the specific instructions and necessary artifacts, not the full conversation history. Clean isolation, minimal context.

```typescript
// Parent agent calls sub-agent as tool
const extractionResult = await tools.call('content_extraction_agent', {
  url: 'https://example.com',
  format: 'markdown',
  instructions: 'Extract the main article text, ignoring navigation and ads'
});
```

**Pattern 2 -- Agent Transfer** (full handoff):
Control is fully transferred to a sub-agent which inherits a view over the session and drives the workflow. The sub-agent can call its own tools or transfer control further.

```typescript
// OpenAI Agents SDK style
const handoff = {
  target: formFillingAgent,
  context: { pageState: currentDom, task: 'Fill the registration form', credentials: userCreds },
  includeHistory: false,  // Fresh context for sub-agent
};
```

**Pattern 3 -- Structured Handoff** (recommended):
Treat inter-agent communication like a public API. Use JSON Schema-based structured outputs to prevent context loss from free-text handoffs.

```typescript
const HandoffSchema = z.object({
  task: z.string(),
  context: z.object({
    currentUrl: z.string(),
    pageTitle: z.string(),
    relevantElements: z.array(z.object({ selector: z.string(), description: z.string() })),
    previousActions: z.array(z.string()),
    remainingGoal: z.string(),
  }),
  constraints: z.object({
    maxSteps: z.number().optional(),
    timeout: z.number().optional(),
    model: z.string().optional(),
  }),
});
```

**Best practices**:
- New agents must understand not just *what* to do, but *why* and *how* the task reached this point
- Control context flow with explicit `includeContents` / `includeHistory` flags
- Always validate handoff payloads against schemas
- Log handoff events for debugging and tracing

---

### 2.5 Shared Context and Memory

**Approaches to sharing state across agents**:

**1. Session State (shared workspace)**:
All agents read/write to a shared state object, using descriptive keys:

```typescript
interface AgentSessionState {
  'page.url': string;
  'page.title': string;
  'page.dom': SerializedDOM;
  'page.screenshot': string;  // base64
  'extraction.result': any;
  'navigation.history': string[];
  'errors.log': AgentError[];
}
```

**2. Invocation State (non-LLM context)**:
Shared configuration passed to all agents but hidden from the LLM reasoning. Used for database connections, API keys, user preferences.

**3. Memory Tiers** (from Mastra/Strands research):
- **Working Memory**: Current task context, active page state
- **Message History**: Conversation turns with the LLM (sliding window or summarized)
- **Semantic Recall**: Vector-stored past interactions for retrieval (RAG over previous sessions)

**4. Context Management Strategies**:
- **NullConversationManager**: No history, each call is stateless
- **SlidingWindowManager**: Keep last N messages
- **SummarizingManager**: Compress older messages into summaries
- **Custom**: Domain-specific compression (e.g., keep only the last DOM snapshot, summarize action history)

**FrontBrowser relevance**: Implement a tiered memory system:
- **Working memory**: Current page state (URL, DOM snapshot, screenshot) -- refreshed each step
- **Session memory**: Action history for the current task -- sliding window of last 10 actions
- **Persistent memory**: Cross-session user preferences, learned site patterns -- stored in SQLite

---

## 3. Sub-Agent Design for Browser Automation

### 3.1 Playwright Script Generator Agent

The primary agent responsible for translating natural language tasks into executable Playwright code.

**Recommended architecture**: ReAct loop with Plan-and-Execute hybrid.

```
USER: "Log into example.com, go to settings, change my email to new@email.com"
    |
    v
[PLANNER] (Claude Sonnet/Opus)
    |
    Generates plan:
    1. Navigate to example.com/login
    2. Fill login form with credentials
    3. Navigate to settings page
    4. Locate email field
    5. Update email to new@email.com
    6. Submit changes
    7. Verify success
    |
    v
[EXECUTOR] (ReAct loop with tools)
    |
    For each step:
      - Observe current page state (DOM + screenshot)
      - Generate Playwright code for this step
      - Execute code
      - Verify step succeeded
      - Handle errors / retry
    |
    v
[RESULT]
```

**Key tools for the script generator agent**:

```typescript
const scriptGeneratorTools = {
  // Page observation
  getPageState: async () => ({ url, title, dom: serializedDOM, screenshot: base64 }),
  getInteractiveElements: async () => indexedElements[],
  getAccessibilityTree: async () => a11yTree,

  // Action execution
  executePlaywright: async (code: string) => executionResult,
  navigateTo: async (url: string) => navigationResult,
  clickElement: async (selector: string) => clickResult,
  fillInput: async (selector: string, value: string) => fillResult,
  waitForSelector: async (selector: string, timeout: number) => waitResult,

  // Verification
  assertText: async (selector: string, expected: string) => boolean,
  takeScreenshot: async () => base64Screenshot,
  getPageContent: async (format: 'markdown' | 'html') => content,
};
```

**Multi-model strategy**:
- **Planning**: Use powerful model (Claude Opus/Sonnet) for task decomposition and strategy
- **Execution**: Use fast model (Claude Haiku, GPT-4o-mini) for individual step execution
- **Verification**: Use vision model (GPT-4o, Gemini) for screenshot-based verification

---

### 3.2 Content Extraction Sub-Agent

A lightweight, specialized agent for extracting structured data from web pages.

**Design principles**:
- Use the cheapest viable model (GPT-4o-mini, Claude Haiku)
- Accept a schema describing desired output structure
- Minimize DOM sent to LLM (filter to relevant sections first)

**Architecture**:

```
INPUT: { url, format, schema?, scope? }
    |
    v
[DOM PREPROCESSOR] -- Strips nav, ads, scripts; extracts article/main content
    |
    v
[CONTENT EXTRACTOR] -- Small LLM with schema-constrained output
    |                    Uses defuddle/readability for initial extraction
    |                    LLM refines and structures
    |
    v
OUTPUT: Structured data matching schema
```

**Implementation approach**:

```typescript
class ContentExtractionAgent {
  private model = 'claude-haiku';  // Cheap, fast

  async extract(page: Page, options: ExtractionOptions): Promise<any> {
    // 1. Get page content (non-LLM preprocessing)
    const rawContent = await this.preprocessDOM(page, options.scope);

    // 2. If simple format (markdown, links), use deterministic extraction
    if (['markdown', 'links', 'html'].includes(options.format)) {
      return this.deterministicExtract(rawContent, options.format);
    }

    // 3. For structured/schema extraction, use LLM
    const result = await llm.chat({
      model: this.model,
      messages: [{ role: 'user', content: `Extract data matching this schema:\n${JSON.stringify(options.schema)}\n\nFrom this content:\n${rawContent}` }],
      responseFormat: options.schema,
    });

    return result;
  }
}
```

**Key insight from Stagehand**: Use accessibility tree instead of raw DOM for 80-90% token reduction. Filter to only meaningful, interactive elements.

---

### 3.3 Page Analyzer Agent

Understands page structure, identifies interactive elements, maps navigation paths.

**Dual perception strategy** (from browser-use research):

1. **Text-based**: DOM/accessibility tree extraction for structure understanding
2. **Vision-based**: Screenshot analysis for layout, visual hierarchy, hidden elements

**DOM Processing Pipeline** (adapted from browser-use):

```
CDP: DOM.getDocument()    ─┐
CDP: DOMSnapshot.capture() ─┼─> MERGE ─> FILTER ─> SERIALIZE ─> LLM-ready
CDP: Accessibility.getTree()─┘
```

Five filtering stages:
1. **Tree Acquisition**: Three CDP calls in parallel for DOM structure, layout metrics, and semantic roles
2. **Merging**: Match nodes across trees using backend IDs, create enhanced nodes
3. **Simplification**: Remove non-interactive elements (scripts, styles, metadata)
4. **Paint Order Filtering**: Z-index analysis removes occluded elements
5. **Optimization**: Container flattening reduces tokens; interactive elements get sequential indices

**Output for LLM consumption**:

```
[1] <button>Sign In</button>
[2] <input type="email" placeholder="Email address" />
[3] <input type="password" placeholder="Password" />
[4] <a href="/forgot-password">Forgot password?</a>
[5] <a href="/register">Create account</a>
```

The LLM references elements by index number, and the system maps indices back to selectors for action execution.

**FrontBrowser relevance**: This maps directly to enhancing the existing `contentExtractor.mjs` with a smarter DOM serialization pipeline that produces LLM-optimized output. The accessibility tree approach could significantly reduce token usage for the script generator agent.

---

### 3.4 Error Recovery and Self-Healing

**Three levels of error recovery**:

**Level 1 -- Retry with backoff**:
Transient failures (network errors, element not yet loaded) handled with exponential backoff:

```typescript
async function withRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i === maxRetries - 1) throw error;
      await sleep(Math.pow(2, i) * 1000);
    }
  }
}
```

**Level 2 -- Self-healing with alternative strategies**:
When an action fails, the agent analyzes *why* and tries alternative approaches:

```typescript
async function selfHealingClick(target: string, page: Page): Promise<void> {
  const strategies = [
    () => page.click(target),                          // Direct CSS selector
    () => page.getByText(target).click(),              // Text-based
    () => page.getByRole('button', { name: target }).click(), // ARIA role
    () => page.locator(`[aria-label="${target}"]`).click(),   // Aria label
    async () => {
      // Vision-based: take screenshot, ask LLM to locate element
      const screenshot = await page.screenshot();
      const coordinates = await visionModel.locateElement(screenshot, target);
      await page.mouse.click(coordinates.x, coordinates.y);
    },
  ];

  for (const strategy of strategies) {
    try {
      await strategy();
      return;
    } catch (e) {
      continue;
    }
  }
  throw new Error(`All strategies failed for target: ${target}`);
}
```

**Level 3 -- Agent-level recovery with reflection**:
The agent detects it is stuck (loop detection) and re-plans:

```typescript
class ActionLoopDetector {
  private history: string[] = [];

  isStuck(lastAction: string): boolean {
    this.history.push(lastAction);
    if (this.history.length < 3) return false;

    const last3 = this.history.slice(-3);
    return last3.every(a => a === last3[0]);  // Same action 3 times
  }

  async recover(agent: Agent): Promise<void> {
    // Force re-observation of page state
    const freshState = await agent.observePageState();
    // Ask LLM to analyze what went wrong
    const analysis = await agent.reflect('I seem to be stuck. Analyze the current state and suggest a different approach.');
    // Re-plan from current state
    await agent.replan(analysis);
  }
}
```

**Browser-specific recovery patterns**:
- **Navigation failure**: Wait for page load, check for redirects, try alternative URLs
- **Element not found**: Wait for dynamic content, scroll into view, check iframes
- **Authentication required**: Detect login page, delegate to auth sub-agent
- **Cookie consent**: Detect consent dialog (existing `cookieConsent.mjs`), dismiss before continuing
- **Popup/modal blocking**: Detect overlay elements, dismiss or interact with them
- **CAPTCHA**: Detect and escalate to user or CAPTCHA-solving service

---

## 4. State Management

### 4.1 Conversation Context Across Agent Calls

**Challenge**: LLMs are stateless; each API call starts fresh. Agent systems must explicitly manage conversation history.

**Recommended approach for FrontBrowser**:

```typescript
interface AgentContext {
  // Task-level context
  task: string;
  plan: string[];
  currentStep: number;

  // Page-level context (refreshed each step)
  page: {
    url: string;
    title: string;
    domSnapshot: string;       // Compressed accessibility tree
    screenshot?: string;       // Base64, only when needed
    interactiveElements: IndexedElement[];
  };

  // History (sliding window)
  actionHistory: Array<{
    step: number;
    action: string;
    result: string;
    success: boolean;
    timestamp: number;
  }>;

  // Agent messages (for LLM)
  messages: Message[];  // Managed by SlidingWindowManager
}
```

**Context compression strategies**:
1. **DOM compression**: Send accessibility tree (80-90% smaller than raw DOM)
2. **History summarization**: After N steps, summarize older actions into a paragraph
3. **Selective screenshots**: Only capture screenshots on errors or verification steps
4. **Schema-constrained outputs**: Force structured responses to minimize token waste

---

### 4.2 Tool Result Accumulation

**Pattern**: Each tool call result is appended to the message history as a `tool` role message. Over many steps, this can exhaust the context window.

**Mitigation strategies**:

```typescript
class ToolResultManager {
  private results: ToolResult[] = [];
  private maxResults = 20;

  add(result: ToolResult): void {
    this.results.push(result);

    // Evict old results beyond window
    if (this.results.length > this.maxResults) {
      const evicted = this.results.splice(0, this.results.length - this.maxResults);
      // Summarize evicted results
      this.summary = this.summarize([...this.summary, ...evicted]);
    }
  }

  getForLLM(): Message[] {
    return [
      { role: 'system', content: `Previous action summary: ${this.summary}` },
      ...this.results.map(r => ({ role: 'tool', content: r.content, toolCallId: r.id })),
    ];
  }
}
```

---

### 4.3 Session Persistence Between Requests

**Challenge**: FrontBrowser sessions span multiple HTTP requests. Agent state must persist across requests within a tenant session.

**Recommended persistence model**:

```typescript
interface PersistedAgentSession {
  sessionId: string;
  tenantId: string;
  createdAt: number;
  lastActiveAt: number;

  // Serializable agent state
  state: {
    task: string;
    plan: string[];
    completedSteps: number;
    actionHistory: SerializedAction[];
    lastPageUrl: string;
    errors: SerializedError[];
  };

  // Browser context reference (not serialized -- reconnect via CDP)
  browserContextId?: string;
}

// Store in existing SQLite (sessionStore.mjs)
class AgentSessionStore {
  save(session: PersistedAgentSession): void;
  load(sessionId: string): PersistedAgentSession | null;
  listByTenant(tenantId: string): PersistedAgentSession[];
  cleanup(maxAge: number): void;
}
```

**Key insight from Anthropic on long-running agents**: "Find a way for agents to quickly understand the state of work when starting with a fresh context window." This is accomplished with progress-tracking summaries alongside persistent state. When an agent resumes, it reads its own progress file to reconstruct context rather than replaying the full history.

---

## 5. Real-World Reference Architectures

### 5.1 Browser-Use

**Repository**: [github.com/browser-use/browser-use](https://github.com/browser-use/browser-use)
**Language**: Python (architecture transferable to TypeScript)
**Stars**: 70k+ (as of Feb 2026)

**Architecture -- Seven-layer design**:

```
Layer 7: Natural Language Task
Layer 6: Agent Orchestration (sense-think-act loop)
Layer 5: Message Construction (MessageManager)
Layer 4: LLM Integration (multi-provider, structured output)
Layer 3: Action System (Tools registry, EventBus)
Layer 2: DOM Processing (multi-source extraction, serialization)
Layer 1: Browser Control (CDP, Playwright WebSocket)
```

**Key architectural decisions**:
- **Event-driven architecture**: Components communicate via `EventBus` using specialized `Watchdog` handlers. Enables loose coupling, crash recovery, and extensibility.
- **Multi-source DOM acquisition**: Three parallel CDP calls (DOM structure, layout snapshot, accessibility tree) merged into enhanced nodes.
- **Paint order filtering**: Z-index analysis removes visually occluded elements, reducing false positives.
- **Loop detection**: `ActionLoopDetector` monitors for consecutive repetitive actions and triggers behavioral nudges.
- **Provider abstraction**: Unified `BaseChatModel` interface supporting OpenAI, Anthropic, Google, with automatic fallback on failure.
- **Structured output**: `SchemaOptimizer` adapts JSON schemas to each provider's format requirements.

**Key takeaways for FrontBrowser**:
- The DOM processing pipeline (acquire -> merge -> filter -> serialize) is the most critical component. Invest heavily here.
- Event-driven architecture with watchdogs enables resilient crash recovery.
- Multi-provider support with automatic fallback is essential for production reliability.
- Loop detection prevents wasted tokens and infinite cycles.

---

### 5.2 Stagehand (Browserbase)

**Repository**: [github.com/browserbase/stagehand](https://github.com/browserbase/stagehand)
**Language**: TypeScript (directly relevant)
**Architecture**: Atomic primitives + agent-level orchestration

**Three atomic primitives**:

| Primitive | Purpose | Model Affinity |
|-----------|---------|----------------|
| `act()` | Execute a single browser action (click, type, navigate) | GPT-4o/4o-mini |
| `extract()` | Pull structured data from a page using a schema | Claude, GPT-4o |
| `observe()` | Discover candidate actions on the current page | Gemini, GPT-4o |

**Key V3 innovation -- CDP-native**:
Stagehand v3 removed the Playwright dependency and operates directly on Chrome DevTools Protocol. This minimizes round-trip time and enables direct reading of accessibility trees, DOM snapshots, and network events.

**Multi-model LLM routing**:
Different models are automatically selected based on task type:
- **Claude**: High-level reasoning, dynamic decisions, complex planning
- **GPT-4o / 4o-mini**: Executing specific browser actions (act)
- **Gemini**: Page observation and element discovery (observe)

This "best tool for the job" approach improves both accuracy and cost-efficiency.

**Accessibility tree innovation**:
Instead of parsing raw HTML, Stagehand uses Chrome's Accessibility Tree for semantic page representation. This typically reduces data size by 80-90% compared to raw DOM, directly translating to lower token usage and faster LLM processing.

**Agent function**:
`agent()` handles multi-step autonomous tasks by composing atomic primitives. It caches preview steps, reducing LLM calls. When cached actions fail, it makes new calls.

**Key takeaways for FrontBrowser**:
- The primitive model (act/extract/observe) provides a clean API layer above raw CDP
- Multi-model routing per task type is a significant cost optimization
- Accessibility tree as the primary page representation is proven effective
- CDP-native operation (which FrontBrowser already does) is the right architectural choice

---

### 5.3 LaVague

**Repository**: [github.com/lavague-ai/LaVague](https://github.com/lavague-ai/LaVague)
**Language**: Python
**Architecture**: World Model + Action Engine + Driver (inspired by Yann LeCun's autonomous intelligence architecture)

**Three components**:

```
[WORLD MODEL]  <-- Screenshots + HTML --> [DRIVER (Selenium)]
      |                                        ^
      | instruction                            |
      v                                        |
[ACTION ENGINE] -- generates code --> executes--|
```

1. **World Model**: Analyzes user objective + current webpage state (screenshots + HTML). Generates the next instruction needed to move toward the objective. This is the "brain" -- a large reasoning model.

2. **Action Engine**: Receives an instruction from the World Model and generates executable automation code (Selenium). This can be a smaller, faster model specialized in code generation.

3. **Driver**: Executes the generated code AND provides perception data (screenshots, HTML source) back to the World Model. Serves dual purpose: execution and sensing.

**Iterative loop**:
```
1. World Model receives objective + current state -> generates instruction
2. Action Engine converts instruction -> executable code
3. Driver executes code, captures new state
4. Loop repeats until objective is achieved
```

**Key takeaways for FrontBrowser**:
- The clean separation between "understanding the world" (World Model) and "generating code" (Action Engine) is elegant and maps well to a two-model architecture
- The World Model can use an expensive vision model; the Action Engine can use a cheap code model
- The driver-as-sensor pattern (page state feeds back to the reasoning model) is essential for the feedback loop

---

### 5.4 AgentQL

**Website**: [agentql.com](https://www.agentql.com)
**Language**: Python + JavaScript SDKs
**Architecture**: Semantic query layer on top of Playwright

**Key innovation -- Natural language queries as selectors**:

Instead of CSS selectors or XPath, AgentQL uses AI-powered semantic understanding:

```javascript
// Traditional Playwright
await page.click('#submit-btn');

// AgentQL approach
const elements = await page.queryElements('the submit button on the login form');
await elements.submit_button.click();
```

**Architecture**:
- Built on Playwright for browser control
- Uses AI to build semantic understanding of page context
- Finds elements based on meaning and context, not DOM position
- Adapts to UI changes automatically (self-healing selectors)
- Supports remote browsers via CDP (Chrome DevTools Protocol)

**Key takeaways for FrontBrowser**:
- Semantic element selection is more resilient than CSS selectors
- The query language concept could be adopted: let the agent describe elements in natural language, use AI to resolve to actual selectors
- Remote CDP browser support is architecturally identical to FrontBrowser's existing model

---

### 5.5 Skyvern

**Repository**: [github.com/Skyvern-AI/skyvern](https://github.com/Skyvern-AI/skyvern)
**Language**: Python
**Architecture**: Multi-agent with visual grounding

**Key innovation -- Vision-first approach**:
Instead of DOM parsing, Skyvern takes screenshots and uses a Vision-LLM to locate interactive elements visually. If the underlying HTML changes but the UI looks the same, Skyvern keeps working.

**Multi-agent architecture**:
- **Planner Agent**: Decomposes complex objectives into achievable goals, creates step-by-step execution plans
- **Validator Agent**: Verifies execution results against expected outcomes
- **Interactable Element Agent**: Parses HTML and extracts interactive elements
- **Navigation Agent**: Plans navigation to complete tasks
- **Data Extraction Agent**: Extracts structured data from websites

**Key takeaways for FrontBrowser**:
- Vision-based element location is a powerful fallback when DOM-based approaches fail
- The planner + validator pattern ensures both forward progress and correctness verification
- Specialized agents for different concerns (navigation, extraction, interaction) is a clean separation

---

## 6. Anthropic's Composable Patterns

From Anthropic's "Building Effective Agents" research -- the most influential guide for production agent architecture.

**Core principle**: "The most successful implementations weren't using complex frameworks or specialized libraries. Instead, they were building with simple, composable patterns."

**Five workflow patterns** (in order of increasing complexity):

### 6.1 Prompt Chaining
Decompose a task into a sequence of steps. Each LLM call processes the output of the previous one. Add programmatic validation gates between steps.

**Use when**: Task has fixed subtask structure. Example: generate script -> validate syntax -> execute.

### 6.2 Routing
Classify input and direct to specialized handler. Separate concerns, specialized prompts for distinct categories.

**Use when**: Complex tasks with distinct categories. Example: route "extract content" vs "fill form" vs "navigate" to different sub-agents.

### 6.3 Parallelization
Simultaneous LLM execution with output aggregation. Two variants:
- **Sectioning**: Break independent subtasks for parallel execution
- **Voting**: Run identical tasks multiple times for diverse perspectives

**Use when**: Tasks have independent parts or need reliability through redundancy.

### 6.4 Orchestrator-Workers
Central LLM dynamically breaks down tasks, delegates to workers, synthesizes results. Subtasks emerge based on input analysis (unlike parallelization where subtasks are predetermined).

**Use when**: Complex problems where subtask structure is not known in advance.

### 6.5 Evaluator-Optimizer
Generator LLM produces output; evaluator LLM provides feedback in loops. Analogous to iterative human writing/code review.

**Use when**: Tasks with clear evaluation criteria where iteration improves outcomes.

**Critical implementation advice**:
- Start simple. "For many applications, optimizing single LLM calls with retrieval and in-context examples is usually enough."
- "Agentic systems trade latency and cost for better performance" -- only add complexity when the tradeoff is justified
- Tool definitions deserve as much prompt engineering as the main prompts
- Use clear parameter names, include examples, apply poka-yoke principles
- Test with varied inputs; iterate tool designs as carefully as prompts

---

## 7. TypeScript Frameworks and SDKs

### 7.1 Vercel AI SDK

**Repository**: [github.com/vercel/ai](https://github.com/vercel/ai)
**Relevance**: Highest -- TypeScript-native, multi-provider, production-ready

**Key features**:
- Unified API across OpenAI, Anthropic, Google, Mistral, and more
- Built-in agent tool-use loop (ReAct pattern) via `maxSteps`
- Type-safe tool definitions with Zod schemas
- Streaming support for real-time output
- Framework-agnostic (works with any Node.js backend)

**Agent loop implementation**:

```typescript
import { generateText, tool } from 'ai';
import { anthropic } from '@ai-sdk/anthropic';
import { z } from 'zod';

const result = await generateText({
  model: anthropic('claude-sonnet-4-20250514'),
  system: 'You are a browser automation agent...',
  prompt: task,
  tools: {
    navigate: tool({
      description: 'Navigate browser to URL',
      parameters: z.object({ url: z.string().url() }),
      execute: async ({ url }) => { await page.goto(url); return `Navigated to ${url}`; },
    }),
    click: tool({
      description: 'Click an element by selector',
      parameters: z.object({ selector: z.string() }),
      execute: async ({ selector }) => { await page.click(selector); return `Clicked ${selector}`; },
    }),
  },
  maxSteps: 20,
  stopWhen: (step) => step.text?.includes('TASK_COMPLETE'),
});
```

### 7.2 Mastra

**Repository**: [github.com/mastra-ai/mastra](https://github.com/mastra-ai/mastra)
**Relevance**: High -- TypeScript-native, multi-agent orchestration, built-in memory

**Key features**:
- Supervisor + sub-agent orchestration
- Built-in streaming, suspend-resume for long-running tasks
- OpenTelemetry tracing for observability
- Working memory, message history, semantic recall
- Workflow graphs that can suspend/resume

### 7.3 VoltAgent

**Repository**: [github.com/VoltAgent/voltagent](https://github.com/VoltAgent/voltagent)
**Relevance**: Medium -- TypeScript agent platform with multi-agent support

**Key features**:
- Supervisors and sub-agents under a unified runtime
- Built-in context and state management
- Multi-model support

### 7.4 Claude Agent SDK (formerly Claude Code SDK)

**Relevance**: High -- Powers Claude Code, production-proven agent harness

**Key pattern**: The agent harness that powers Claude Code operates on:
- `gather context -> take action -> verify work -> repeat`
- Progress tracking files for context window recovery
- Git-based state persistence for long-running tasks

---

## 8. Recommended Architecture for FrontBrowser

Based on all research findings, here is the recommended multi-agent architecture for FrontBrowser.

### 8.1 Overall Architecture

```
                         +------------------+
                         |   /run endpoint  |
                         +--------+---------+
                                  |
                                  v
                         +--------+---------+
                         |  ROUTER AGENT    |  (Claude Haiku / GPT-4o-mini)
                         |  Classifies task |
                         +--------+---------+
                                  |
               +------------------+------------------+
               |                  |                  |
               v                  v                  v
    +----------+------+  +-------+--------+  +------+---------+
    | SCRIPT GENERATOR|  | CONTENT        |  | SIMPLE ACTION  |
    | AGENT           |  | EXTRACTION     |  | EXECUTOR       |
    | (ReAct + Plan)  |  | AGENT          |  | (Single-step)  |
    | Claude Sonnet   |  | Claude Haiku   |  | GPT-4o-mini    |
    +----------+------+  +----------------+  +----------------+
               |
    +----------+----------+
    |                     |
    v                     v
+---+--------+    +------+------+
| PAGE       |    | FORM        |
| ANALYZER   |    | FILLER      |
| SUB-AGENT  |    | SUB-AGENT   |
| (DOM/a11y) |    | (Specialized)|
+------------+    +-------------+
```

### 8.2 Agent Hierarchy

| Agent | Model | Role | Pattern |
|-------|-------|------|---------|
| **Router** | Haiku / GPT-4o-mini | Classify task type, route to specialist | Router/Dispatcher |
| **Script Generator** | Claude Sonnet | Complex multi-step browser automation | ReAct + Plan-and-Execute |
| **Content Extractor** | Claude Haiku | Extract structured data from pages | Tool-use loop (1-2 steps) |
| **Simple Executor** | GPT-4o-mini | Single-step actions (navigate, click) | Direct tool call |
| **Page Analyzer** | Claude Haiku | DOM analysis, element mapping | Sequential pipeline |
| **Form Filler** | GPT-4o-mini | Specialized form interaction | Tool-use loop |
| **Validator** | Claude Haiku | Verify task completion | Reflection/evaluation |

### 8.3 Multi-Provider Strategy

```typescript
interface ModelConfig {
  planning: 'claude-sonnet' | 'claude-opus';      // Complex reasoning
  execution: 'gpt-4o-mini' | 'claude-haiku';      // Fast, cheap actions
  extraction: 'claude-haiku' | 'gpt-4o-mini';     // Structured output
  vision: 'gpt-4o' | 'gemini-pro-vision';         // Screenshot analysis
  routing: 'claude-haiku' | 'gpt-4o-mini';        // Fast classification
}
```

### 8.4 Implementation Priority

1. **Phase 1**: Tool-use loop agent with existing scriptRunner.mjs (simplest pattern, immediate value)
2. **Phase 2**: Add router to classify tasks and route to specialized handlers
3. **Phase 3**: Add content extraction sub-agent (cheap model, schema-based output)
4. **Phase 4**: Add page analyzer with accessibility tree DOM processing
5. **Phase 5**: Add Plan-and-Execute for complex multi-step tasks
6. **Phase 6**: Add reflection/validation loop for generated scripts
7. **Phase 7**: Add parallel fan-out for complex page analysis

### 8.5 Key Design Decisions

1. **Start simple**: Follow Anthropic's advice. Begin with a single tool-use loop agent, add complexity only when measured improvements justify it.

2. **Accessibility tree as primary page representation**: 80-90% token reduction over raw DOM. This is the single biggest efficiency win.

3. **Multi-model routing**: Use expensive models for planning, cheap models for execution. This can reduce costs by 5-10x.

4. **Structured handoffs**: Always use JSON Schema for inter-agent communication. No free-text handoffs.

5. **Session-based state**: Persist agent state in existing SQLite store (sessionStore.mjs). Resume from progress summaries, not full history replay.

6. **Existing infrastructure advantage**: FrontBrowser already has CDP proxying, session management, content extraction, and script execution. The agent layer sits *on top* of these existing services, not replacing them.

---

## 9. Sources

### Agent Architecture Patterns
- [Anthropic -- Building Effective AI Agents](https://www.anthropic.com/research/building-effective-agents)
- [Anthropic -- Building Agents with the Claude Agent SDK](https://www.anthropic.com/engineering/building-agents-with-the-claude-agent-sdk)
- [Anthropic -- Effective Harnesses for Long-Running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- [Google Research -- ReAct: Synergizing Reasoning and Acting in Language Models](https://arxiv.org/abs/2210.03629)
- [LangChain -- Plan-and-Execute Agents](https://blog.langchain.com/planning-agents/)
- [LangChain -- Choosing the Right Multi-Agent Architecture](https://blog.langchain.com/choosing-the-right-multi-agent-architecture/)
- [LangChain -- Reflection Agents](https://blog.langchain.com/reflection-agents/)
- [Google -- Eight Essential Multi-Agent Design Patterns (InfoQ)](https://www.infoq.com/news/2026/01/multi-agent-design-patterns/)
- [Google ADK -- Multi-Agent Systems](https://google.github.io/adk-docs/agents/multi-agents/)
- [Google Developers -- Developer's Guide to Multi-Agent Patterns in ADK](https://developers.googleblog.com/developers-guide-to-multi-agent-patterns-in-adk/)
- [Speakeasy -- Architecture Patterns for Agentic Applications](https://www.speakeasy.com/mcp/using-mcp/ai-agents/architecture-patterns)
- [Galileo AI -- Architectures for Multi-Agent Systems](https://galileo.ai/blog/architectures-for-multi-agent-systems)

### Multi-Agent Orchestration
- [Arize AI -- Orchestrator-Worker Agents: Framework Comparison](https://arize.com/blog/orchestrator-worker-agents-a-practical-comparison-of-common-agent-frameworks/)
- [Confluent -- Four Design Patterns for Event-Driven Multi-Agent Systems](https://www.confluent.io/blog/event-driven-multi-agent-systems/)
- [Microsoft -- Multi-Agent Reference Architecture](https://microsoft.github.io/multi-agent-reference-architecture/docs/reference-architecture/Reference-Architecture.html)
- [Strands Agents -- Multi-Agent Patterns](https://strandsagents.com/latest/documentation/docs/user-guide/concepts/multi-agent/multi-agent-patterns/)
- [AWS -- Routing Dynamic Dispatch Patterns](https://docs.aws.amazon.com/prescriptive-guidance/latest/agentic-ai-patterns/routing-dynamic-dispatch-patterns.html)
- [Anthropic Cookbook -- Orchestrator Workers](https://github.com/anthropics/anthropic-cookbook/blob/main/patterns/agents/orchestrator_workers.ipynb)
- [Skywork AI -- Best Practices for Multi-Agent Orchestration and Handoffs](https://skywork.ai/blog/ai-agent-orchestration-best-practices-handoffs/)
- [Awesome Agentic Patterns -- Sub-Agent Spawning](https://agentic-patterns.com/patterns/sub-agent-spawning/)

### Browser Automation AI Agents
- [Browser-Use -- GitHub](https://github.com/browser-use/browser-use)
- [Browser-Use -- DeepWiki Architecture](https://deepwiki.com/browser-use/browser-use)
- [Stagehand -- GitHub](https://github.com/browserbase/stagehand)
- [Browserbase -- Stagehand v3](https://www.browserbase.com/blog/stagehand-v3)
- [Browserbase -- Stagehand AI Web Agent SDK](https://www.browserbase.com/blog/ai-web-agent-sdk)
- [LaVague -- Architecture](https://docs.lavague.ai/en/latest/docs/learn/architecture/)
- [AgentQL -- Documentation](https://docs.agentql.com/home)
- [Skyvern -- GitHub](https://github.com/Skyvern-AI/skyvern)
- [Skyvern -- How Skyvern Reads and Understands the Web](https://www.skyvern.com/blog/how-skyvern-reads-and-understands-the-web/)
- [arxiv -- Building Browser Agents: Architecture, Security, and Practical Solutions](https://arxiv.org/html/2511.19477v1)

### TypeScript Frameworks
- [Vercel AI SDK -- GitHub](https://github.com/vercel/ai)
- [Vercel -- AI SDK 6](https://vercel.com/blog/ai-sdk-6)
- [Mastra -- TypeScript AI Framework](https://mastra.ai/)
- [VoltAgent -- TypeScript AI Agent Framework](https://voltagent.dev/)
- [Building AI Agents from Scratch with TypeScript (ReAct Pattern)](https://noqta.tn/en/tutorials/ai-agent-react-pattern-typescript-vercel-ai-sdk-2026)

### Patterns and Implementation
- [IBM -- What is a ReAct Agent?](https://www.ibm.com/think/topics/react-agent)
- [IBM -- LLM Agent Orchestration](https://www.ibm.com/think/tutorials/llm-agent-orchestration-with-langchain-and-granite)
- [HuggingFace -- Design Patterns for Building Agentic Workflows](https://huggingface.co/blog/dcarpintero/design-patterns-for-building-agentic-workflows)
- [Patronus AI -- AI Agent Routing: Tutorial and Best Practices](https://www.patronus.ai/ai-agent-development/ai-agent-routing)
- [GoCodeo -- Error Recovery and Fallback Strategies in AI Agent Development](https://www.gocodeo.com/post/error-recovery-and-fallback-strategies-in-ai-agent-development)
- [Agent Patterns Documentation -- ReAct, Reflection, Plan-and-Solve](https://agent-patterns.readthedocs.io/en/stable/patterns/react.html)
