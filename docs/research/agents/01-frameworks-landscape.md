# AI Agent Frameworks for TypeScript/Node.js — Landscape Analysis

> Research date: February 2026
> Focus: Browser automation (Playwright) with AI agents that generate scripts and delegate to sub-agents

---

## Table of Contents

1. [Executive Summary](#executive-summary)
2. [Anthropic Claude Agent SDK](#1-anthropic-claude-agent-sdk)
3. [Vercel AI SDK](#2-vercel-ai-sdk)
4. [LangChain.js / LangGraph.js](#3-langchainjs--langgraphjs)
5. [OpenAI Agents SDK](#4-openai-agents-sdk)
6. [Mastra.ai](#5-mastraai)
7. [Google Agent Development Kit (ADK)](#6-google-agent-development-kit-adk)
8. [Other Notable Frameworks](#7-other-notable-frameworks)
9. [Browser Automation + AI Agents](#8-browser-automation--ai-agents)
10. [Comparison Matrix](#9-comparison-matrix)
11. [Recommendation for FrontBrowser](#10-recommendation-for-frontbrowser)
12. [Sources](#sources)

---

## Executive Summary

The TypeScript AI agent ecosystem has matured significantly through 2025 and into early 2026. TypeScript officially surpassed Python in GitHub's 2025 language report, and while Python still dominates AI agent development, the JavaScript/TypeScript ecosystem is the fastest-growing alternative with production-grade frameworks now available.

**Key market dynamics:**

- **Vercel AI SDK** dominates downloads (2.8M weekly) and is the most widely adopted TypeScript AI framework
- **LangGraph.js** brings proven Python patterns (529K weekly downloads) with graph-based orchestration
- **OpenAI Agents SDK** (128K weekly downloads) provides lightweight multi-agent primitives
- **Anthropic Claude Agent SDK** offers the most powerful agent capabilities (file system, code execution, sub-agents) by wrapping Claude Code's full toolset
- **Mastra.ai** is the only major framework built from the ground up for TypeScript (from the Gatsby team, YC-backed)
- **Google ADK** entered the TypeScript space in December 2025 with a code-first approach

For a project involving browser automation with Playwright, script generation, and sub-agent delegation, the decision hinges on whether you need:
- **Deep code/file system integration** -- Claude Agent SDK
- **UI streaming + model flexibility** -- Vercel AI SDK
- **Complex stateful workflows** -- LangGraph.js
- **Lightweight multi-agent handoffs** -- OpenAI Agents SDK
- **Full-stack TypeScript-native** -- Mastra.ai

---

## 1. Anthropic Claude Agent SDK

### Overview

The Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) gives you the same tools, agent loop, and context management that power Claude Code, programmable in TypeScript. It is not a thin API wrapper -- it spawns a Claude Code subprocess and exposes its full capability set including file operations, shell execution, web search, and sub-agent delegation.

- **npm**: `@anthropic-ai/claude-agent-sdk`
- **GitHub**: [anthropics/claude-agent-sdk-typescript](https://github.com/anthropics/claude-agent-sdk-typescript)
- **Docs**: [platform.claude.com/docs/en/agent-sdk/typescript](https://platform.claude.com/docs/en/agent-sdk/typescript)

### Architecture Pattern

**Agentic loop with tool use + sub-agent delegation.** The SDK runs a persistent agent loop that:
1. Sends the prompt to Claude
2. Claude decides which tools to call
3. Tools execute and results feed back
4. Repeat until the task is complete or budget/turn limits are hit

Sub-agents are launched via the `Task` tool, creating isolated agent instances with their own tools, prompts, and optional model overrides.

### Multi-Agent / Sub-Agent Support

Sub-agents are first-class citizens. You define them in the `agents` option and they become available via the `Task` tool:

```typescript
import { query } from '@anthropic-ai/claude-agent-sdk';

const result = query({
  prompt: 'Review this codebase for security vulnerabilities',
  options: {
    model: 'claude-sonnet-4',
    allowedTools: ['Read', 'Grep', 'Glob', 'Task'],
    agents: {
      'security-reviewer': {
        description: 'Security specialist for vulnerability detection',
        prompt: `You are a security expert. Analyze code for:
          - SQL injection, XSS, CSRF vulnerabilities
          - Insecure dependencies
          - Hardcoded secrets`,
        tools: ['Read', 'Grep', 'Glob'],
        model: 'sonnet',  // "sonnet" | "opus" | "haiku" | "inherit"
      },
      'dependency-checker': {
        description: 'Checks package dependencies for known CVEs',
        prompt: 'Analyze package.json and lock files for vulnerable dependencies.',
        tools: ['Read', 'Bash'],
        model: 'haiku',
      },
    },
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
  },
});

for await (const message of result) {
  if (message.type === 'assistant') {
    console.log(message.message);
  }
  if (message.type === 'result' && message.subtype === 'success') {
    console.log('Final:', message.result);
    console.log('Cost:', message.total_cost_usd);
  }
}
```

### Tool Definition Pattern

Tools are defined via MCP (Model Context Protocol) servers, either external or in-process:

```typescript
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

// Define a custom tool
const runPlaywright = tool(
  'run_playwright_script',
  'Execute a Playwright script against the browser',
  { script: z.string().describe('The Playwright script to execute') },
  async (args) => {
    const result = await executeScript(args.script);
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  }
);

// Create an in-process MCP server
const mcpServer = createSdkMcpServer({
  name: 'browser-tools',
  version: '1.0.0',
  tools: [runPlaywright],
});

// Use in query
const result = query({
  prompt: 'Navigate to example.com and extract the main heading',
  options: {
    mcpServers: {
      'browser-tools': { type: 'sdk', name: 'browser-tools', instance: mcpServer },
    },
  },
});
```

### Streaming Support

The SDK streams messages as an async generator. Enable `includePartialMessages: true` for token-level streaming:

```typescript
const result = query({
  prompt: 'Explain recursion',
  options: { includePartialMessages: true },
});

for await (const message of result) {
  if (message.type === 'stream_event') {
    // Token-level streaming event
    process.stdout.write(message.event.delta?.text || '');
  }
}
```

### Model Flexibility

**Claude models only** (Sonnet, Opus, Haiku). This is the primary limitation -- it cannot use GPT, Gemini, or local models.

### Hook System

The SDK provides a comprehensive hook system for intercepting tool execution:

```typescript
const result = query({
  prompt: 'Build the project',
  options: {
    hooks: {
      PreToolUse: [{
        matcher: 'Bash',
        hooks: [async (input) => {
          // Inspect or modify bash commands before execution
          console.log('Running:', input.tool_input.command);
          return { continue: true };
        }],
      }],
      SubagentStart: [{
        hooks: [async (input) => {
          console.log(`Subagent started: ${input.agent_id}`);
          return { continue: true };
        }],
      }],
    },
  },
});
```

### Maturity & Adoption

- **Maturity**: Actively developed, regular releases. V2 preview interface available.
- **Adoption**: Growing rapidly, backed by Anthropic's investment in Claude Code
- **Strengths**: Most powerful built-in toolset (file ops, shell, web search, sub-agents). Ideal for code generation/review tasks.
- **Weaknesses**: Claude-only. Requires Claude Code binary. Higher cost per invocation. Heavy runtime.

---

## 2. Vercel AI SDK

### Overview

The Vercel AI SDK is the most downloaded TypeScript AI framework (2.8M weekly npm downloads). Created by the team behind Next.js, it provides streaming-first primitives for building AI-powered applications. AI SDK 5 (July 2025) introduced agentic loop control, and AI SDK 6 (beta, late 2025) introduced the `ToolLoopAgent` abstraction.

- **npm**: `ai` (core), `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, etc.
- **GitHub**: [vercel/ai](https://github.com/vercel/ai)
- **Docs**: [ai-sdk.dev](https://ai-sdk.dev/docs/introduction)

### Architecture Pattern

**Tool loop agent (ReAct-like).** The `generateText` function (and `ToolLoopAgent` in v6) implements an automatic tool-calling loop:
1. Send prompt + tool definitions to the LLM
2. LLM returns tool calls
3. SDK executes tools, appends results to conversation
4. Repeat until the LLM produces a text response or max steps reached

### Multi-Agent / Sub-Agent Support

AI SDK 6 introduces the `ToolLoopAgent` abstraction. While not as sophisticated as dedicated multi-agent frameworks, agents can call other agents as tools:

```typescript
import { ToolLoopAgent, tool } from 'ai';
import { anthropic } from '@ai-sdk/anthropic';
import { z } from 'zod';

// Define a specialized sub-agent as a tool
const researchTool = tool({
  description: 'Research a topic using web search and summarize findings',
  inputSchema: z.object({
    topic: z.string().describe('The topic to research'),
  }),
  execute: async ({ topic }) => {
    const researchAgent = new ToolLoopAgent({
      model: 'anthropic/claude-sonnet-4',
      instructions: 'You are a research assistant. Search the web and summarize findings concisely.',
      tools: { /* web search tools */ },
    });
    const result = await researchAgent.generate({ prompt: `Research: ${topic}` });
    return result.text;
  },
});

// Main orchestrator agent
const orchestrator = new ToolLoopAgent({
  model: 'anthropic/claude-sonnet-4.5',
  instructions: 'You are a project manager. Delegate research tasks and synthesize results.',
  tools: { research: researchTool },
});

const result = await orchestrator.generate({
  prompt: 'Compare React and Vue.js for our new project',
});
```

### Tool Definition Pattern

Tools are defined with Zod schemas and optional features like approval, strict mode, and custom model output:

```typescript
import { tool } from 'ai';
import { z } from 'zod';

const executePlaywright = tool({
  description: 'Execute a Playwright script in the browser',
  inputSchema: z.object({
    script: z.string().describe('The Playwright script code'),
    timeout: z.number().optional().describe('Timeout in ms'),
  }),
  // Human-in-the-loop approval
  needsApproval: async ({ script }) => script.includes('page.evaluate'),
  execute: async ({ script, timeout }) => {
    const result = await runScript(script, timeout);
    return { output: result.output, screenshots: result.screenshots };
  },
  // Transform tool output before sending back to model
  toModelOutput: async ({ input, output }) => ({
    type: 'text',
    value: `Script executed. Output: ${output.output}`,
  }),
});
```

### Streaming Support

Streaming is a first-class concern -- it is the primary reason many teams choose Vercel AI SDK:

```typescript
import { streamText } from 'ai';
import { anthropic } from '@ai-sdk/anthropic';

const result = streamText({
  model: anthropic('claude-sonnet-4'),
  prompt: 'Write a Playwright script to test login flow',
  tools: { executePlaywright },
  maxSteps: 10,
  onStepFinish: ({ text, toolCalls, toolResults }) => {
    console.log('Step completed:', { toolCalls: toolCalls?.length });
  },
});

for await (const chunk of result.textStream) {
  process.stdout.write(chunk);
}
```

### Call Options and Runtime Configuration (AI SDK 6)

```typescript
const supportAgent = new ToolLoopAgent({
  model: 'anthropic/claude-sonnet-4.5',
  callOptionsSchema: z.object({
    userId: z.string(),
    accountType: z.enum(['free', 'pro', 'enterprise']),
  }),
  prepareCall: ({ options, ...settings }) => ({
    ...settings,
    instructions: `You are a support agent.
- User Account type: ${options.accountType}
- User ID: ${options.userId}`,
  }),
});

const result = await supportAgent.generate({
  prompt: 'How do I upgrade my account?',
  options: { userId: 'user_123', accountType: 'free' },
});
```

### Structured Output with Tool Loops

```typescript
import { Output, ToolLoopAgent, tool } from 'ai';
import { z } from 'zod';

const agent = new ToolLoopAgent({
  model: 'anthropic/claude-sonnet-4.5',
  tools: {
    analyzeUrl: tool({
      description: 'Analyze a URL and extract metadata',
      inputSchema: z.object({ url: z.string() }),
      execute: async ({ url }) => { /* ... */ },
    }),
  },
  output: Output.object({
    schema: z.object({
      title: z.string(),
      description: z.string(),
      mainContent: z.string(),
      links: z.array(z.string()),
    }),
  }),
});
```

### Model Flexibility

**Excellent.** Supports 20+ providers through dedicated packages:
- `@ai-sdk/anthropic` (Claude)
- `@ai-sdk/openai` (GPT, o1, o3)
- `@ai-sdk/google` (Gemini)
- `@ai-sdk/mistral`, `@ai-sdk/cohere`, `@ai-sdk/xai` (Grok)
- `@ai-sdk/amazon-bedrock`, `@ai-sdk/azure`
- Community providers for Ollama, LM Studio, etc.

The `gateway()` function enables model routing with a unified string format: `'anthropic/claude-sonnet-4.5'`.

### MCP Integration

```typescript
import { createMCPClient } from '@ai-sdk/mcp';

const mcpClient = await createMCPClient({
  transport: {
    type: 'http',
    url: 'https://your-server.com/mcp',
    headers: { Authorization: 'Bearer my-api-key' },
  },
});

const tools = await mcpClient.tools();
```

### Maturity & Adoption

- **Maturity**: Very high. SDK 5 is stable; SDK 6 in beta.
- **Adoption**: 2.8M weekly downloads. Largest TS AI framework by far.
- **Strengths**: Best streaming support. Excellent React/Next.js integration. Massive provider ecosystem. Type-safe tool invocations with UI components (SDK 6).
- **Weaknesses**: Multi-agent orchestration is basic (agent-as-tool pattern, no native handoffs). No built-in persistence/state management.

---

## 3. LangChain.js / LangGraph.js

### Overview

LangGraph.js is a low-level orchestration framework for building stateful, graph-based agents. It is the JavaScript port of LangGraph (Python), used in production by Replit, Uber, LinkedIn, GitLab, Klarna, and Elastic. LangChain.js provides the underlying primitives (chains, tools, memory), while LangGraph.js adds the graph-based state machine layer.

- **npm**: `@langchain/langgraph`, `@langchain/core`, `@langchain/openai`, `@langchain/anthropic`
- **GitHub**: [langchain-ai/langgraphjs](https://github.com/langchain-ai/langgraphjs)
- **Docs**: [docs.langchain.com/oss/javascript/langgraph](https://docs.langchain.com/oss/javascript/langgraph/overview)
- **Weekly downloads**: ~529K

### Architecture Pattern

**Graph-based state machine.** Agents are defined as directed graphs where:
- **Nodes** are functions that transform state (LLM calls, tool execution, custom logic)
- **Edges** are transitions between nodes (conditional routing, loops)
- **State** is a typed annotation that persists across the graph execution

This is fundamentally different from the tool-loop pattern -- you have explicit control over the agent's decision flow.

### Multi-Agent / Sub-Agent Support

LangGraph excels at multi-agent orchestration through its graph structure:

```typescript
import { StateGraph, Annotation } from '@langchain/langgraph';
import { ChatAnthropic } from '@langchain/anthropic';
import { ToolNode } from '@langchain/langgraph/prebuilt';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

// Define state
const AgentState = Annotation.Root({
  messages: Annotation({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  currentAgent: Annotation({ default: () => 'router' }),
});

// Define tools
const searchTool = tool(
  async ({ query }) => {
    return `Results for: ${query}`;
  },
  {
    name: 'web_search',
    description: 'Search the web',
    schema: z.object({ query: z.string() }),
  }
);

const browserTool = tool(
  async ({ url, action }) => {
    return `Navigated to ${url}, performed ${action}`;
  },
  {
    name: 'browser_action',
    description: 'Perform a browser action',
    schema: z.object({
      url: z.string(),
      action: z.string(),
    }),
  }
);

// Build the graph
const model = new ChatAnthropic({ model: 'claude-sonnet-4' });
const toolNode = new ToolNode([searchTool, browserTool]);

const graph = new StateGraph(AgentState)
  .addNode('agent', async (state) => {
    const response = await model.bindTools([searchTool, browserTool]).invoke(state.messages);
    return { messages: [response] };
  })
  .addNode('tools', toolNode)
  .addEdge('__start__', 'agent')
  .addConditionalEdges('agent', (state) => {
    const lastMessage = state.messages[state.messages.length - 1];
    if (lastMessage.tool_calls?.length > 0) return 'tools';
    return '__end__';
  })
  .addEdge('tools', 'agent')
  .compile();

const result = await graph.invoke({
  messages: [{ role: 'user', content: 'Search for Playwright docs and summarize' }],
});
```

### Prebuilt ReAct Agent

For simpler use cases, LangGraph provides a prebuilt ReAct agent:

```typescript
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { ChatOpenAI } from '@langchain/openai';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

const getWeather = tool(
  async ({ city }) => `Weather in ${city}: 22C, sunny`,
  {
    name: 'get_weather',
    description: 'Get current weather for a city',
    schema: z.object({ city: z.string() }),
  }
);

const model = new ChatOpenAI({ model: 'gpt-4o' });
const agent = createReactAgent({ llm: model, tools: [getWeather] });

const result = await agent.invoke({
  messages: [{ role: 'user', content: 'What is the weather in Amsterdam?' }],
});
```

### Streaming Support

LangGraph supports streaming at multiple levels:

```typescript
const stream = await graph.stream(
  { messages: [{ role: 'user', content: 'Search for AI agents' }] },
  { streamMode: 'values' }  // or 'updates', 'events'
);

for await (const event of stream) {
  console.log(event);
}
```

### Model Flexibility

**Excellent.** LangChain's provider ecosystem covers all major models:
- `@langchain/anthropic` (Claude)
- `@langchain/openai` (GPT, o1)
- `@langchain/google-genai` (Gemini)
- `@langchain/aws` (Bedrock)
- `@langchain/community` (Ollama, local models)

### Key Differentiators

- **Durable execution**: Checkpointing and persistence built-in
- **Human-in-the-loop**: Native support for approval workflows
- **Long-term memory**: Built-in memory management across sessions
- **LangGraph Platform**: Managed deployment with monitoring (LangSmith)
- **Time-travel debugging**: Replay and inspect agent execution history

### Maturity & Adoption

- **Maturity**: High. LangChain/LangGraph 1.0 released in October 2025 for both Python and TypeScript.
- **Adoption**: 529K weekly downloads. Used by major companies in production.
- **Strengths**: Most sophisticated orchestration. Explicit control over agent flow. Production-ready with persistence, streaming, and monitoring.
- **Weaknesses**: Steeper learning curve. More boilerplate than simpler frameworks. Abstraction overhead. The ecosystem can feel "heavy" for simple use cases.

---

## 4. OpenAI Agents SDK

### Overview

The OpenAI Agents SDK (`@openai/agents`) is a lightweight framework for multi-agent workflows, launched in March 2025 as the production-ready evolution of the experimental Swarm project. It focuses on four core primitives: Agents, Tools, Handoffs, and Guardrails.

- **npm**: `@openai/agents`
- **GitHub**: [openai/openai-agents-js](https://github.com/openai/openai-agents-js)
- **Docs**: [openai.github.io/openai-agents-js](https://openai.github.io/openai-agents-js/)
- **Weekly downloads**: ~128K

### Architecture Pattern

**Agent handoff network (Swarm-like).** Agents are lightweight nodes that can hand off control to other specialized agents. There is no central orchestrator -- agents decide when to delegate:

1. Main agent receives a request
2. Decides it needs a specialist -- initiates a handoff
3. Specialist agent takes over with its own tools/instructions
4. Can hand off back or to another agent

### Multi-Agent / Sub-Agent Support

Handoffs are the defining feature of this SDK:

```typescript
import { Agent, run, tool } from '@openai/agents';
import { z } from 'zod';

// Define tools
const getWeatherTool = tool({
  name: 'get_weather',
  description: 'Get the weather for a given city',
  parameters: z.object({ city: z.string() }),
  execute: async (input) => {
    return `The weather in ${input.city} is sunny, 22C`;
  },
});

const runScriptTool = tool({
  name: 'run_playwright',
  description: 'Execute a Playwright browser automation script',
  parameters: z.object({
    script: z.string().describe('Playwright script code'),
  }),
  execute: async (input) => {
    return `Script executed successfully: ${input.script.slice(0, 50)}...`;
  },
});

// Specialist agent
const browserAgent = new Agent({
  name: 'Browser Automation Agent',
  instructions: 'You specialize in browser automation with Playwright.',
  handoffDescription: 'Handles browser automation and web scraping tasks',
  tools: [runScriptTool],
});

// Data agent
const dataAgent = new Agent({
  name: 'Data Agent',
  instructions: 'You specialize in data retrieval and weather.',
  handoffDescription: 'Handles data lookups and API calls',
  tools: [getWeatherTool],
});

// Main agent with handoffs
const triageAgent = Agent.create({
  name: 'Triage Agent',
  instructions: `You are a triage agent. Route requests to the appropriate specialist:
    - Browser/web tasks -> Browser Automation Agent
    - Data lookups -> Data Agent`,
  handoffs: [browserAgent, dataAgent],
});

const result = await run(triageAgent, 'Scrape the homepage of example.com');
console.log(result.finalOutput);
```

### Guardrails

Unique feature for input/output validation:

```typescript
import { Agent, run } from '@openai/agents';

const agent = new Agent({
  name: 'Guarded Agent',
  instructions: 'You are a helpful assistant.',
  inputGuardrails: [
    {
      name: 'content_filter',
      execute: async (input) => {
        // Return { tripwireTriggered: true } to block
        if (input.includes('harmful')) {
          return { tripwireTriggered: true, outputInfo: 'Blocked: harmful content' };
        }
        return { tripwireTriggered: false };
      },
    },
  ],
});
```

### Streaming Support

```typescript
import { Agent, run } from '@openai/agents';

const result = await run(agent, 'Write a haiku', { stream: true });

for await (const event of result) {
  if (event.type === 'raw_model_stream_event') {
    // Token-level streaming
  }
  if (event.type === 'agent_updated_stream_event') {
    // Agent handoff events
  }
}
```

### Voice Agent Support

Unique feature -- built-in real-time voice agent support:

```typescript
import { RealtimeAgent, RealtimeSession } from '@openai/agents-realtime';

const voiceAgent = new RealtimeAgent({
  name: 'Voice Assistant',
  instructions: 'You help users with voice commands.',
  tools: [getWeatherTool],
});

const session = new RealtimeSession(voiceAgent);
await session.connect({ apiKey: process.env.OPENAI_API_KEY });
```

### Model Flexibility

**Primarily OpenAI, but provider-agnostic.** While optimized for OpenAI models, the SDK supports 100+ LLMs through the Chat Completions API interface. Built-in tracing works best with OpenAI's platform.

### Maturity & Adoption

- **Maturity**: Medium-high. Actively developed, 2.1K GitHub stars.
- **Adoption**: 128K weekly downloads. Growing community.
- **Strengths**: Simplest multi-agent framework. Elegant handoff pattern. Built-in tracing. Voice agent support. Very lightweight.
- **Weaknesses**: Less sophisticated orchestration than LangGraph. No built-in persistence. Tracing optimized for OpenAI platform.

---

## 5. Mastra.ai

### Overview

Mastra is the only major AI agent framework built from the ground up for TypeScript, created by the team behind Gatsby (YC-backed). It provides a batteries-included framework for agentic applications with agents, workflows, RAG, evaluations, and observability as first-class primitives.

- **npm**: `@mastra/core`
- **GitHub**: [mastra-ai/mastra](https://github.com/mastra-ai/mastra)
- **Docs**: [mastra.ai/docs](https://mastra.ai/docs)
- **Website**: [mastra.ai](https://mastra.ai/)

### Architecture Pattern

**Agent + Workflow hybrid.** Mastra provides two complementary patterns:
1. **Agents**: LLM-driven autonomous actors with tools and memory
2. **Workflows**: Deterministic, graph-based step sequences that can suspend/resume

Agents can use workflows as tools, and workflows can invoke agents in steps.

### Multi-Agent / Sub-Agent Support

Mastra supports sub-agents by registering them within a parent agent. Sub-agents are automatically converted to callable tools:

```typescript
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

// Define tools
const browserTool = createTool({
  id: 'execute-browser-script',
  description: 'Execute a Playwright browser automation script',
  inputSchema: z.object({
    script: z.string().describe('Playwright script to execute'),
    timeout: z.number().optional().default(30000),
  }),
  outputSchema: z.object({
    result: z.string(),
    screenshots: z.array(z.string()).optional(),
  }),
  execute: async ({ context }) => {
    const { script, timeout } = context;
    const result = await runPlaywrightScript(script, timeout);
    return { result: result.output, screenshots: result.screenshots };
  },
});

// Specialist agent
const scriptWriter = new Agent({
  id: 'script-writer',
  name: 'Script Writer',
  instructions: `You are a Playwright script expert. Given a task description,
    generate clean, efficient Playwright scripts.`,
  model: 'anthropic/claude-sonnet-4',
});

// Specialist agent
const contentAnalyzer = new Agent({
  id: 'content-analyzer',
  name: 'Content Analyzer',
  instructions: 'You analyze web page content and extract structured data.',
  model: 'openai/gpt-4o',
});

// Supervisor agent
const supervisor = new Agent({
  id: 'supervisor',
  name: 'Browser Automation Supervisor',
  instructions: `You coordinate browser automation tasks.
    Use the script writer to generate scripts and the content analyzer
    to process extracted content.`,
  model: 'anthropic/claude-sonnet-4.5',
  tools: { browserTool },
  // Sub-agents are automatically available as tools: agent-script-writer, agent-content-analyzer
  agents: [scriptWriter, contentAnalyzer],
});
```

### Workflow System

Mastra's workflow system is unique -- it supports suspend/resume, making it ideal for long-running operations:

```typescript
import { createWorkflow, createStep } from '@mastra/core/workflows';
import { z } from 'zod';

const generateScript = createStep({
  id: 'generate-script',
  inputSchema: z.object({ task: z.string() }),
  outputSchema: z.object({ script: z.string() }),
  execute: async ({ context, mastra }) => {
    const agent = mastra.getAgent('script-writer');
    const result = await agent.generate(`Write a Playwright script to: ${context.task}`);
    return { script: result.text };
  },
});

const executeScript = createStep({
  id: 'execute-script',
  inputSchema: z.object({ script: z.string() }),
  outputSchema: z.object({ output: z.string() }),
  execute: async ({ context }) => {
    const result = await runPlaywrightScript(context.script);
    return { output: result };
  },
});

const browserWorkflow = createWorkflow({
  id: 'browser-automation',
  inputSchema: z.object({ task: z.string() }),
  outputSchema: z.object({ output: z.string() }),
})
  .then(generateScript)
  .then(executeScript)
  .commit();
```

### Streaming Support

```typescript
const stream = await supervisor.stream('Navigate to example.com and extract headings');

for await (const chunk of stream.textStream) {
  process.stdout.write(chunk);
}

// Or with onFinish callback
const stream = await supervisor.stream('Automate login flow', {
  onFinish: ({ steps, text, finishReason, usage }) => {
    console.log('Steps taken:', steps.length);
    console.log('Tokens used:', usage);
  },
});
```

### Model Flexibility

**Excellent.** Mastra connects to 40+ providers through one standard interface:
- Anthropic (Claude), OpenAI (GPT), Google (Gemini)
- AWS Bedrock, Azure, Mistral, Cohere
- Local models via Ollama

### Key Differentiators

- **Studio**: Local development playground for testing agents, workflows, and RAG pipelines
- **Evaluations**: Built-in scorers and experiments for measuring agent quality
- **Memory**: Configurable short-term, long-term, entity, and contextual memory
- **Observability**: Built-in tracing and monitoring
- **Harness**: Generic application harness for building agent-powered apps with modes, state management, sub-agents, and event-driven patterns

### Maturity & Adoption

- **Maturity**: Medium. Rapidly evolving (frequent releases).
- **Adoption**: Growing fast. YC-backed, strong TypeScript community interest.
- **Strengths**: TypeScript-native (not a Python port). Batteries-included. Excellent DX with Studio. Workflow suspend/resume. Built-in evals.
- **Weaknesses**: Younger ecosystem. Fewer community examples than LangChain. API still evolving.

---

## 6. Google Agent Development Kit (ADK)

### Overview

Google's Agent Development Kit for TypeScript (`@google/adk`) was released in December 2025. It provides a code-first approach to building AI agents, optimized for Gemini but designed to be model-agnostic. It is the newest major entrant in the TypeScript agent space.

- **npm**: `@google/adk`
- **GitHub**: [google/adk-js](https://github.com/google/adk-js)
- **Docs**: [google.github.io/adk-docs/get-started/typescript](https://google.github.io/adk-docs/get-started/typescript/)
- **Weekly downloads**: ~5K (very new)
- **GitHub stars**: ~581

### Architecture Pattern

**Hierarchical agent composition.** ADK uses a tree structure where:
- A root `LlmAgent` acts as coordinator
- Specialist agents are composed as children or wrapped as `AgentTool`
- Routing can be LLM-driven (automatic delegation) or explicit (tool invocation)

### Multi-Agent / Sub-Agent Support

```typescript
import { LlmAgent, FunctionTool, AgentTool } from '@google/adk';
import { z } from 'zod';

// Define tools
const searchTool = new FunctionTool({
  name: 'web_search',
  description: 'Search the web for information',
  parameters: z.object({ query: z.string() }),
  handler: async ({ query }) => {
    return `Search results for: ${query}`;
  },
});

// Specialist agent
const researcher = new LlmAgent({
  name: 'researcher',
  model: 'gemini-2.5-flash',
  description: 'Researches topics using web search',
  instruction: 'You are a research specialist. Use web search to find information.',
  tools: [searchTool],
});

// Specialist agent
const writer = new LlmAgent({
  name: 'writer',
  model: 'gemini-2.5-flash',
  description: 'Writes content based on research',
  instruction: 'You are a content writer. Create well-structured content.',
});

// Coordinator with sub-agents as tools
const coordinator = new LlmAgent({
  name: 'coordinator',
  model: 'gemini-2.5-pro',
  description: 'Coordinates research and writing tasks',
  instruction: 'You coordinate between researchers and writers.',
  tools: [
    new AgentTool(researcher),
    new AgentTool(writer),
  ],
});
```

### Model Flexibility

**Optimized for Gemini, but model-agnostic.** Full support for Gemini 3 Pro/Flash, with compatibility for other providers through adapters.

### Key Differentiators

- **MCP Toolbox for Databases**: Enterprise-grade database tools
- **Google Cloud integration**: Native deployment to Cloud Run
- **DevTools**: `@google/adk-devtools` for local testing

### Maturity & Adoption

- **Maturity**: Low (December 2025 release). API may change.
- **Adoption**: Very early. 581 stars, 5K weekly downloads.
- **Strengths**: Google backing. Strong typing. Code-first approach. Cloud Run deployment.
- **Weaknesses**: Very new. Gemini-optimized (other providers may have friction). Small community. Limited examples.

---

## 7. Other Notable Frameworks

### 7.1 VoltAgent

- **GitHub**: [VoltAgent/voltagent](https://github.com/VoltAgent/voltagent)
- **Website**: [voltagent.dev](https://voltagent.dev/)
- **Released**: April 2025

An open-source TypeScript AI Agent Engineering Platform with visual observability. Key features:
- Core runtime with typed roles, tools, memory, and model providers
- Workflow engine for declarative multi-step automations
- Supervisors and sub-agents for running teams of specialized agents
- Zod-based tool definitions with compile-time error checking
- Native MCP integration
- n8n-style visual observability dashboard

After running in production for 6+ months, v1.0 dropped in August 2025 with stability improvements.

### 7.2 BeeAI Framework (IBM)

- **GitHub**: [i-am-bee/beeai-framework](https://github.com/i-am-bee/beeai-framework)
- **Website**: [research.ibm.com/projects/bee-ai-framework](https://research.ibm.com/projects/bee-ai-framework)

IBM's open-source framework for building production-ready AI agents in both Python and TypeScript. Key features:
- Supports IBM Granite and Meta Llama models
- Multi-agent systems with observability and traceability
- TypeScript starter template available
- IBM Research backing

### 7.3 CrewAI (TypeScript Ports)

- **Official**: Python-only ([crewai.com](https://www.crewai.com/))
- **Community TS port**: [ShMcK/crewai-ts](https://github.com/ShMcK/crewai-ts)

CrewAI is a leading multi-agent framework in Python but has no official TypeScript support. Community ports exist (`crewai-ts`, `crewai-js`) but are unofficial and maintenance is uncertain. The `crewai-js` maintainer has stopped maintaining the project. Not recommended for production TypeScript use.

### 7.4 ts-swarm

- **GitHub**: [joshmu/ts-swarm](https://github.com/joshmu/ts-swarm)

A minimal agentic library that combines OpenAI Swarm's simplicity with Vercel AI SDK's flexibility. Lightweight alternative for simple multi-agent patterns.

---

## 8. Browser Automation + AI Agents

### 8.1 Stagehand

- **GitHub**: [browserbase/stagehand](https://github.com/browserbase/stagehand)
- **Website**: [stagehand.dev](https://www.stagehand.dev/)
- **Stars**: 10,000+

Stagehand is purpose-built for browser automation with AI. It combines code precision with natural language flexibility:

```typescript
import { Stagehand } from '@browserbase/stagehand';

const stagehand = new Stagehand({ env: 'LOCAL' });
await stagehand.init();

// Code-precise actions
await stagehand.page.goto('https://example.com');

// AI-powered actions
await stagehand.act('Click the login button');

// Structured data extraction
const data = await stagehand.extract({
  instruction: 'Extract the main article title and author',
  schema: z.object({
    title: z.string(),
    author: z.string(),
  }),
});

// Autonomous multi-step agent
await stagehand.agent('Find the pricing page and extract all plan details');
```

**Stagehand v3** (late 2025) removed the Playwright dependency and introduced a modular driver system with native CDP integration. This means it can work directly with Chrome DevTools Protocol -- relevant for FrontBrowser's architecture.

**Hybrid approach**: Production systems commonly use Playwright for the 80% of predictable steps and Stagehand for the 20% requiring AI understanding.

### 8.2 Playwright MCP

Microsoft released Playwright MCP in March 2025, enabling LLMs and AI agents to automate browser interactions using Playwright through the Model Context Protocol. This integrates with any MCP-compatible agent framework.

### 8.3 Playwright Test Agents

Microsoft added AI-powered Test Agents to the Playwright ecosystem:
- **Planner Agent**: Explores web apps and plans test scenarios
- **Generator Agent**: Automatically writes Playwright test code

---

## 9. Comparison Matrix

| Feature | Claude Agent SDK | Vercel AI SDK | LangGraph.js | OpenAI Agents SDK | Mastra.ai | Google ADK |
|---|---|---|---|---|---|---|
| **Architecture** | Agent loop + sub-agents | Tool loop agent | Graph state machine | Handoff network | Agent + Workflow | Hierarchical agents |
| **Multi-agent** | Sub-agents via Task tool | Agent-as-tool pattern | Graph nodes | Native handoffs | Sub-agents + workflows | AgentTool composition |
| **Tool pattern** | MCP tools (Zod) | `tool()` (Zod) | `tool()` (Zod) | `tool()` (Zod) | `createTool()` (Zod) | `FunctionTool` (Zod) |
| **Streaming** | Async generator | First-class (`streamText`) | Multiple modes | Event stream | `.stream()` method | Supported |
| **Model flexibility** | Claude only | 20+ providers | 10+ providers | OpenAI + 100 via API | 40+ providers | Gemini + adapters |
| **State/persistence** | Session-based | None built-in | Checkpointing | None built-in | Memory system | Session support |
| **Human-in-the-loop** | Permission system | Tool approval (`needsApproval`) | Native support | Guardrails | Workflow suspend | Supported |
| **Built-in tools** | File ops, shell, web, search | Provider tools (shell, code exec) | None (bring your own) | None (bring your own) | 40+ integrations | Google tools |
| **Observability** | Hooks system | DevTools middleware | LangSmith | Built-in tracing | Built-in | DevTools |
| **Evals** | None | None | LangSmith | None | Built-in scorers | Built-in |
| **npm weekly DL** | Growing | 2.8M | 529K | 128K | Growing | 5K |
| **Maturity** | Medium | Very high | High | Medium-high | Medium | Low |
| **Best for** | Code/file tasks | UI + streaming | Complex workflows | Lightweight multi-agent | Full-stack TS apps | Google ecosystem |

### Model Support Matrix

| Provider | Claude SDK | Vercel AI | LangGraph | OpenAI SDK | Mastra | Google ADK |
|---|---|---|---|---|---|---|
| Claude (Anthropic) | Native | Via adapter | Via adapter | Via API | Via adapter | Via adapter |
| GPT (OpenAI) | No | Via adapter | Via adapter | Native | Via adapter | Via adapter |
| Gemini (Google) | No | Via adapter | Via adapter | Via API | Via adapter | Native |
| Llama (local) | No | Via Ollama | Via adapter | Via API | Via Ollama | Via adapter |
| Mistral | No | Via adapter | Via adapter | Via API | Via adapter | Via adapter |

---

## 10. Recommendation for FrontBrowser

Given FrontBrowser's requirements (browser automation with Playwright, AI script generation, sub-agent delegation), here is an assessment for each approach:

### Primary Recommendation: Vercel AI SDK + Custom Agent Layer

**Why**: Best balance of maturity, model flexibility, streaming, and community support.

- Use `ToolLoopAgent` (SDK 6) for the main orchestrator
- Define browser automation tools that call FrontBrowser's existing `/run` endpoint
- Use the agent-as-tool pattern for sub-agent delegation (script generator, content analyzer)
- Streaming support is critical for the web dashboard -- Vercel AI SDK is unmatched here
- Model flexibility means you can use Claude for script generation and cheaper models for routing

### Strong Alternative: Mastra.ai

**Why**: TypeScript-native, workflows with suspend/resume, built-in multi-agent support.

- Workflow system is ideal for multi-step browser automation (generate -> execute -> analyze -> iterate)
- Built-in Studio for testing agents locally
- Sub-agent pattern matches the FrontBrowser use case well
- Younger ecosystem is the main risk

### For Complex Workflows: LangGraph.js

**Why**: When you need explicit control over the agent decision graph.

- Best for complex, branching automation workflows
- Durable execution with checkpointing
- Higher learning curve but more control
- Consider if simple tool loops are insufficient

### For Deep Code Integration: Claude Agent SDK

**Why**: If the primary use case is generating and iterating on Playwright scripts.

- Claude excels at code generation and has access to file system tools
- Sub-agent delegation is elegant and powerful
- Claude-only limitation is significant for model flexibility
- Higher cost but more capable for code-heavy tasks

### Not Recommended for This Use Case

- **OpenAI Agents SDK**: Handoff pattern is elegant but too simple for the browser automation workflow. Better for customer support routing.
- **Google ADK**: Too new, Gemini-optimized. Wait for maturity.
- **CrewAI TS ports**: Unofficial, unmaintained. Avoid.

### Hybrid Approach (Recommended Architecture)

```
+------------------+     +-------------------+     +------------------+
|  Vercel AI SDK   |     |   FrontBrowser    |     |   Stagehand      |
|  (Orchestrator)  |---->|   Script Runner   |---->|   (AI Actions)   |
|  Multi-model     |     |   (Playwright)    |     |   (Fallback)     |
+------------------+     +-------------------+     +------------------+
        |                         |
        v                         v
+------------------+     +-------------------+
|  Claude Sonnet   |     |   Content         |
|  (Script Gen)    |     |   Extractor       |
|  Sub-agent       |     |   (Existing)      |
+------------------+     +-------------------+
```

Use Vercel AI SDK as the orchestration layer with:
- **Claude** for Playwright script generation (best at code)
- **GPT-4o** or **Gemini** for content analysis and routing (cost-effective)
- **FrontBrowser's existing APIs** as tools
- **Stagehand** (optional) for AI-powered browser actions when Playwright scripts are insufficient

---

## Sources

### Anthropic Claude Agent SDK
- [Claude Agent SDK TypeScript Reference](https://platform.claude.com/docs/en/agent-sdk/typescript)
- [Claude Agent SDK GitHub](https://github.com/anthropics/claude-agent-sdk-typescript)
- [Agent SDK Overview](https://platform.claude.com/docs/en/agent-sdk/overview)
- [TypeScript V2 Preview](https://platform.claude.com/docs/en/agent-sdk/typescript-v2-preview)
- [Complete Guide to Building Agents with Claude Agent SDK](https://nader.substack.com/p/the-complete-guide-to-building-agents)
- [Claude Agent SDK Tutorial (DataCamp)](https://www.datacamp.com/tutorial/how-to-use-claude-agent-sdk)

### Vercel AI SDK
- [AI SDK 6 Announcement](https://vercel.com/blog/ai-sdk-6)
- [AI SDK 5 Announcement](https://vercel.com/blog/ai-sdk-5)
- [AI SDK Documentation](https://ai-sdk.dev/docs/introduction)
- [How to Build AI Agents with Vercel](https://vercel.com/kb/guide/how-to-build-ai-agents-with-vercel-and-the-ai-sdk)
- [Vercel Ship AI 2025 Recap](https://vercel.com/blog/ship-ai-2025-recap)
- [Building AI Agent Workflows (Callstack)](https://www.callstack.com/blog/building-ai-agent-workflows-with-vercels-ai-sdk-a-practical-guide)

### LangChain.js / LangGraph.js
- [LangGraph.js GitHub](https://github.com/langchain-ai/langgraphjs)
- [LangGraph Documentation](https://docs.langchain.com/oss/javascript/langgraph/overview)
- [LangGraph Agent Orchestration](https://www.langchain.com/langgraph)
- [Build AI Agent with JavaScript and LangGraph](https://javascript-conference.com/blog/build-ai-agents-javascript-langgraph/)
- [LangGraph Multi-Agent Orchestration Guide](https://latenode.com/blog/ai-frameworks-technical-infrastructure/langgraph-multi-agent-orchestration/langgraph-multi-agent-orchestration-complete-framework-guide-architecture-analysis-2025)
- [Agents from Scratch TS (GitHub)](https://github.com/langchain-ai/agents-from-scratch-ts)

### OpenAI Agents SDK
- [OpenAI Agents SDK TypeScript](https://openai.github.io/openai-agents-js/)
- [OpenAI Agents SDK GitHub](https://github.com/openai/openai-agents-js)
- [OpenAI Agents SDK npm](https://www.npmjs.com/package/@openai/agents)
- [Agents SDK Guide (OpenAI)](https://platform.openai.com/docs/guides/agents-sdk)
- [OpenAI Agents SDK Review (December 2025)](https://mem0.ai/blog/openai-agents-sdk-review)

### Mastra.ai
- [Mastra Documentation](https://mastra.ai/docs)
- [Mastra GitHub](https://github.com/mastra-ai/mastra)
- [Mastra Agents Overview](https://mastra.ai/docs/agents/overview)
- [Mastra Workflows Overview](https://mastra.ai/docs/workflows/overview)
- [Mastra Y Combinator](https://www.ycombinator.com/companies/mastra)
- [Mastra Quickstart (WorkOS)](https://workos.com/blog/mastra-ai-quick-start)
- [Mastra on The New Stack](https://thenewstack.io/mastra-empowers-web-devs-to-build-ai-agents-in-typescript/)

### Google ADK
- [Google ADK TypeScript Docs](https://google.github.io/adk-docs/get-started/typescript/)
- [ADK GitHub (adk-js)](https://github.com/google/adk-js)
- [Introducing ADK for TypeScript (Google Developers Blog)](https://developers.googleblog.com/introducing-agent-development-kit-for-typescript-build-ai-agents-with-the-power-of-a-code-first-approach/)
- [ADK Multi-Agent Systems](https://google.github.io/adk-docs/agents/multi-agents/)
- [ADK Samples](https://github.com/google/adk-samples)

### Other Frameworks
- [VoltAgent GitHub](https://github.com/VoltAgent/voltagent)
- [VoltAgent Website](https://voltagent.dev/)
- [BeeAI Framework GitHub](https://github.com/i-am-bee/beeai-framework)
- [BeeAI IBM Research](https://research.ibm.com/projects/bee-ai-framework)
- [ts-swarm GitHub](https://github.com/joshmu/ts-swarm)

### Browser Automation + AI
- [Stagehand GitHub](https://github.com/browserbase/stagehand)
- [Stagehand v3 Announcement](https://www.browserbase.com/blog/stagehand-v3)
- [Stagehand Moving Beyond Playwright](https://www.browserbase.com/blog/stagehand-playwright-evolution-browser-automation)
- [Playwright MCP Guide](https://medium.com/@bluudit/playwright-mcp-comprehensive-guide-to-ai-powered-browser-automation-in-2025-712c9fd6cffa)
- [Playwright Test Agents](https://playwright.dev/docs/test-agents)
- [Stagehand vs Browser Use vs Playwright (2026)](https://www.nxcode.io/resources/news/stagehand-vs-browser-use-vs-playwright-ai-browser-automation-2026)

### General Comparisons
- [Top 5 TypeScript AI Agent Frameworks 2026 (Medium)](https://techwithibrahim.medium.com/top-5-typescript-ai-agent-frameworks-you-should-know-in-2026-5a2a0710f4a0)
- [Top 5 TypeScript AI Agent Frameworks 2026 (Agentailor)](https://blog.agentailor.com/posts/top-typescript-ai-agent-frameworks-2026)
- [Comparing Open-Source AI Agent Frameworks (Langfuse)](https://langfuse.com/blog/2025-03-19-ai-agent-comparison)
- [AI Agent Framework Decision Tree (Katonic)](https://www.katonic.ai/blog-agent-frameworks)
- [Choosing the Best AI Agent Framework 2025](https://fashn.ai/blog/choosing-the-best-ai-agent-framework-in-2025)
