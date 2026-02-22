# Browser Agent — API Endpoints

## Endpoints Summary

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/agent/run` | POST | Tenant | Start autonomous agent task (returns taskId, streams via SSE) |
| `/agent/stream/:taskId` | GET | Tenant | SSE stream of real-time agent events |
| `/agent/status/:taskId` | GET | Tenant | Poll-based task status |
| `/agent/abort/:taskId` | POST | Tenant | Abort a running task |
| `/agent/tasks` | GET | Tenant | List recent tasks for this tenant |

## `POST /agent/run`

Start an agent task. Returns immediately with a taskId. The agent runs asynchronously.

### Request

```json
{
  "instruction": "Go to hn.algolia.com and find the most upvoted post about AI agents this week",
  "session": "research-1",
  "vpn": "nl-ams-wg-003",
  "maxSteps": 15,
  "model": "claude-sonnet-4-20250514"
}
```

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `instruction` | Yes | — | Natural language task description |
| `session` | No | `"agent-default"` | Browser session ID (reuse for multi-turn) |
| `vpn` | No | auto-assigned | VPN config name |
| `maxSteps` | No | 25 | Max agent loop iterations |
| `model` | No | env default | LLM model override |

### Response (202 Accepted)

```json
{
  "taskId": "agt_x7k9m2p4q1",
  "status": "running",
  "streamUrl": "/agent/stream/agt_x7k9m2p4q1",
  "statusUrl": "/agent/status/agt_x7k9m2p4q1"
}
```

### Rate Limit

5 requests per minute per tenant (agent tasks are expensive).

## `GET /agent/stream/:taskId`

SSE stream of agent events. Connect with `EventSource` or any SSE client.

### Event Types

```
event: started
data: {"instruction":"Go to hn.algolia.com...","sessionId":"research-1"}

event: action
data: {
  "stepNumber": 1,
  "thinking": "I need to navigate to hn.algolia.com first.",
  "tools": [{"name":"navigate","args":{"url":"https://hn.algolia.com"}}],
  "results": [{"name":"navigate","success":true,"summary":"Navigated to https://hn.algolia.com/"}]
}

event: action
data: {
  "stepNumber": 2,
  "thinking": "I can see the search box [e3]. I'll search for AI agents and filter by this week.",
  "tools": [
    {"name":"type","args":{"ref":"e3","text":"AI agents","submit":true}}
  ],
  "results": [
    {"name":"type","success":true,"summary":"Typed 'AI agents' into [searchbox] 'Search'"}
  ]
}

event: action
data: {
  "stepNumber": 3,
  "thinking": "I see filter options. Let me click 'Last 7 days' and sort by points.",
  "tools": [
    {"name":"click","args":{"ref":"e8"}}
  ],
  "results": [
    {"name":"click","success":true,"summary":"Clicked [link] 'Last 7 days'"}
  ]
}

event: result
data: {
  "result": "Most upvoted post about AI agents this week on HN:\n\n**Browser-Use hits 70k stars** (842 points)\nhttps://news.ycombinator.com/item?id=...\n\nPosted 3 days ago by user123. The post discusses..."
}

event: done
data: {"status":"completed","steps":5,"model":"claude-sonnet-4-20250514"}
```

### Event Schema

| Event | Fields | Description |
|-------|--------|-------------|
| `started` | instruction, sessionId | Task accepted, loop beginning |
| `action` | stepNumber, thinking, tools[], results[] | Agent thought + acted |
| `error` | stepNumber, message | Non-fatal error (agent may retry) |
| `result` | result | Final answer from the agent |
| `done` | status, steps, model | Task finished |

### Connection Behavior

- Send `: connected\n\n` immediately on connect
- Send `: keepalive\n\n` every 15 seconds
- Close connection on `done` event
- If task is already complete when connecting, send `done` immediately and close

### Client Example

```javascript
const es = new EventSource(`/agent/stream/${taskId}?apiKey=${key}`);

es.addEventListener('action', (e) => {
  const { stepNumber, thinking, tools, results } = JSON.parse(e.data);
  console.log(`Step ${stepNumber}: ${thinking}`);
  for (const t of tools) {
    console.log(`  → ${t.name}(${JSON.stringify(t.args)})`);
  }
});

es.addEventListener('result', (e) => {
  const { result } = JSON.parse(e.data);
  console.log('\n=== Result ===\n' + result);
});

es.addEventListener('done', () => es.close());
```

## `GET /agent/status/:taskId`

Poll-based status check. Use when SSE is not available.

### Response

```json
{
  "taskId": "agt_x7k9m2p4q1",
  "status": "completed",
  "instruction": "Go to hn.algolia.com...",
  "result": "Most upvoted post about AI agents...",
  "error": null,
  "steps": [
    { "stepNumber": 1, "tools": ["navigate"], "duration": 3200 },
    { "stepNumber": 2, "tools": ["type"], "duration": 2100 },
    { "stepNumber": 3, "tools": ["click"], "duration": 1800 },
    { "stepNumber": 4, "tools": ["extract_content"], "duration": 1200 },
    { "stepNumber": 5, "tools": ["done"], "duration": 100 }
  ],
  "model": "claude-sonnet-4-20250514",
  "createdAt": 1740230400000,
  "completedAt": 1740230415000
}
```

Status values: `running`, `completed`, `failed`, `aborted`

## `POST /agent/abort/:taskId`

Abort a running task. The agent stops at the end of the current step.

### Response

```json
{ "aborted": true, "taskId": "agt_x7k9m2p4q1" }
```

## `GET /agent/tasks`

List recent tasks for this tenant.

### Query Parameters

| Param | Default | Description |
|-------|---------|-------------|
| `limit` | 20 | Max tasks to return |
| `status` | all | Filter by status |

### Response

```json
{
  "tasks": [
    {
      "taskId": "agt_x7k9m2p4q1",
      "instruction": "Go to hn.algolia.com...",
      "status": "completed",
      "steps": 5,
      "createdAt": 1740230400000
    },
    {
      "taskId": "agt_y8l0n3q5r2",
      "instruction": "Find flights from AMS to NYC...",
      "status": "failed",
      "steps": 12,
      "createdAt": 1740229800000
    }
  ]
}
```

## Route Registration

In `cdpProxy.ts`, add to the tenant-auth block:

```typescript
// Agent routes
if (path === '/agent/run' && method === 'POST') {
  if (applyRateLimit(res, `${tenantId}:/agent/run`, config.rateLimits.agentRun)) return;
  return handleAgentRun(req, res, ctx);
}
if (path === '/agent/tasks' && method === 'GET') {
  return handleAgentTasks(req, res, ctx);
}

const agentMatch = path.match(/^\/agent\/(stream|status|abort)\/(.+)$/);
if (agentMatch) {
  const [, action, taskId] = agentMatch;
  if (action === 'stream' && method === 'GET') return handleAgentStream(req, res, ctx, taskId);
  if (action === 'status' && method === 'GET') return handleAgentStatus(req, res, ctx, taskId);
  if (action === 'abort' && method === 'POST') return handleAgentAbort(req, res, ctx, taskId);
}
```

## Auth

All endpoints use existing tenant key auth (`X-API-Key` header or `?apiKey=` query parameter). Task ownership is verified — tenants can only access their own tasks.

## CORS

Agent SSE endpoints need the same CORS headers as existing endpoints. Already handled by `cdpProxy.ts`.
