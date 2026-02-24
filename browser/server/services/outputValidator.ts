/**
 * Output Validator
 * Three-layer validation for scraper strategy output.
 * 1. Agent-written validate() function
 * 2. JSON Schema validation
 * 3. Historical comparison (warnings)
 */

import { createLogger } from './logger.js';
import vm from 'vm';

const log = createLogger('Validator');

export interface ValidationIssue {
  layer: 'validate_fn' | 'schema' | 'history';
  type: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  shouldHeal: boolean;
}

/**
 * Run all 3 validation layers against scraper output.
 */
export function validateOutput(opts: {
  output: unknown;
  validateFn?: string | null;
  outputSchema?: Record<string, unknown> | null;
  lastSuccessItemCount?: number | null;
}): ValidationResult {
  const issues: ValidationIssue[] = [];
  let shouldHeal = false;

  // --- Layer 1: Agent-written validate() function ---
  if (opts.validateFn) {
    try {
      const result = runValidateFn(opts.validateFn, opts.output);
      if (!result.valid) {
        shouldHeal = true;
        for (const issue of result.issues || []) {
          issues.push({
            layer: 'validate_fn',
            type: issue.type || 'validation_error',
            message: issue.message || 'Validation failed',
            severity: 'error',
          });
        }
      }
    } catch (err: any) {
      issues.push({
        layer: 'validate_fn',
        type: 'validate_fn_error',
        message: `validate() threw: ${err.message}`,
        severity: 'error',
      });
      // Don't heal for validate function errors (it's our code that's broken)
    }
  }

  // --- Layer 2: JSON Schema validation (lightweight) ---
  if (opts.outputSchema) {
    const schemaIssues = validateSchema(opts.output, opts.outputSchema);
    if (schemaIssues.length > 0) {
      shouldHeal = true;
      issues.push(...schemaIssues);
    }
  }

  // --- Layer 3: Historical comparison (warnings, can trigger heal) ---
  if (opts.lastSuccessItemCount != null && opts.lastSuccessItemCount > 0) {
    const currentCount = getItemCount(opts.output);
    if (currentCount != null) {
      // Items < 10% of last success AND <= 1 → heal
      if (currentCount <= 1 && currentCount < opts.lastSuccessItemCount * 0.1) {
        shouldHeal = true;
        issues.push({
          layer: 'history',
          type: 'item_count_drop',
          message: `Item count dropped from ${opts.lastSuccessItemCount} to ${currentCount} (>90% drop)`,
          severity: 'error',
        });
      } else if (currentCount < opts.lastSuccessItemCount * 0.3) {
        // Items < 30% → warning only
        issues.push({
          layer: 'history',
          type: 'item_count_decline',
          message: `Item count dropped from ${opts.lastSuccessItemCount} to ${currentCount} (>70% drop)`,
          severity: 'warning',
        });
      }
    }
  }

  // Check for zero-data results (always trigger heal)
  const itemCount = getItemCount(opts.output);
  if (itemCount === 0) {
    shouldHeal = true;
    if (!issues.some(i => i.type === 'empty_results' || i.type === 'item_count_drop')) {
      issues.push({
        layer: 'validate_fn',
        type: 'empty_results',
        message: 'Output contains zero items',
        severity: 'error',
      });
    }
  }

  return {
    valid: !issues.some(i => i.severity === 'error'),
    issues,
    shouldHeal,
  };
}

// ---------------------------------------------------------------------------
// Layer 1 helper — run agent-written validate() in a VM sandbox
// ---------------------------------------------------------------------------

function runValidateFn(
  code: string,
  output: unknown,
): { valid: boolean; issues: Array<{ type: string; message: string }> } {
  const sandbox: Record<string, unknown> = {
    JSON,
    Array,
    Object,
    Math,
    Date,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    String,
    Number,
    Boolean,
  };

  const ctx = vm.createContext(sandbox);

  // Define the validate function inside the sandbox
  vm.runInContext(code, ctx, { timeout: 5000 });

  // Call validate(output) and capture the result
  (ctx as any).__output = output;
  vm.runInContext('var __result = validate(__output);', ctx, { timeout: 5000 });

  const result = (ctx as any).__result;

  // Handle various return formats from AI-generated validate functions:
  // { valid: true/false, issues: [...] } — expected format
  // true/false — simple boolean
  // null/undefined — no issues found (treat as valid)
  // string — error message (treat as invalid)
  // string[] — array of error messages

  if (result == null) {
    return { valid: true, issues: [] };
  }

  if (typeof result === 'boolean') {
    return { valid: result, issues: result ? [] : [{ type: 'validation_failed', message: 'validate() returned false' }] };
  }

  if (typeof result === 'string') {
    // Non-empty string = error message, empty string = valid
    return result.trim()
      ? { valid: false, issues: [{ type: 'validation_failed', message: result }] }
      : { valid: true, issues: [] };
  }

  if (Array.isArray(result)) {
    // Array of error strings
    const issues = result
      .filter((item: unknown): item is string => typeof item === 'string' && item.trim() !== '')
      .map((msg: string) => ({ type: 'validation_failed', message: msg }));
    return { valid: issues.length === 0, issues };
  }

  if (typeof result === 'object') {
    return {
      valid: !!result.valid,
      issues: Array.isArray(result.issues) ? result.issues : [],
    };
  }

  // Unexpected type — treat as valid (don't block on bad validate function)
  log.warn(`validate() returned unexpected type: ${typeof result}`);
  return { valid: true, issues: [] };
}

// ---------------------------------------------------------------------------
// Layer 2 helper — lightweight JSON Schema validation (top-level only)
// ---------------------------------------------------------------------------

function getJsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value; // 'object' | 'string' | 'number' | 'boolean' | 'undefined'
}

function validateSchema(
  data: unknown,
  schema: Record<string, unknown>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // Check top-level type
  const expectedType = schema.type as string | undefined;
  if (expectedType) {
    const actualType = getJsonType(data);
    if (actualType !== expectedType) {
      issues.push({
        layer: 'schema',
        type: 'type_mismatch',
        message: `Expected type "${expectedType}" but got "${actualType}"`,
        severity: 'error',
      });
      return issues; // No point checking further if root type is wrong
    }
  }

  // Object-level checks
  if (expectedType === 'object' && data != null && typeof data === 'object' && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;

    // Check required fields
    const required = schema.required as string[] | undefined;
    if (Array.isArray(required)) {
      for (const field of required) {
        if (!(field in obj)) {
          issues.push({
            layer: 'schema',
            type: 'missing_required',
            message: `Missing required field "${field}"`,
            severity: 'error',
          });
        }
      }
    }

    // Check properties (shallow, one level)
    const properties = schema.properties as Record<string, Record<string, unknown>> | undefined;
    if (properties) {
      for (const [key, propSchema] of Object.entries(properties)) {
        if (!(key in obj)) continue; // Only validate fields that exist
        const propType = propSchema.type as string | undefined;
        if (propType) {
          const actualType = getJsonType(obj[key]);
          if (actualType !== propType) {
            issues.push({
              layer: 'schema',
              type: 'property_type_mismatch',
              message: `Property "${key}" expected type "${propType}" but got "${actualType}"`,
              severity: 'error',
            });
          }
        }
      }
    }
  }

  // Array-level checks
  if (expectedType === 'array' && Array.isArray(data)) {
    const minItems = schema.minItems as number | undefined;
    const maxItems = schema.maxItems as number | undefined;
    const items = schema.items as Record<string, unknown> | undefined;

    if (minItems != null && data.length < minItems) {
      issues.push({
        layer: 'schema',
        type: 'min_items',
        message: `Array has ${data.length} items, minimum is ${minItems}`,
        severity: 'error',
      });
    }

    if (maxItems != null && data.length > maxItems) {
      issues.push({
        layer: 'schema',
        type: 'max_items',
        message: `Array has ${data.length} items, maximum is ${maxItems}`,
        severity: 'error',
      });
    }

    if (items && items.type) {
      const itemType = items.type as string;
      for (let i = 0; i < data.length; i++) {
        const actualType = getJsonType(data[i]);
        if (actualType !== itemType) {
          issues.push({
            layer: 'schema',
            type: 'item_type_mismatch',
            message: `Array item [${i}] expected type "${itemType}" but got "${actualType}"`,
            severity: 'error',
          });
          break; // Report only the first mismatched item to avoid noise
        }
      }
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Layer 3 helper — count items in the output
// ---------------------------------------------------------------------------

export function getItemCount(output: unknown): number | null {
  if (Array.isArray(output)) {
    return output.length;
  }

  if (output != null && typeof output === 'object') {
    const obj = output as Record<string, unknown>;

    // Check output.data first
    if ('data' in obj) {
      if (Array.isArray(obj.data)) {
        return obj.data.length;
      }
      // If data is an object, look for first array property inside it
      if (obj.data != null && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
        const dataObj = obj.data as Record<string, unknown>;
        for (const key of Object.keys(dataObj)) {
          if (Array.isArray(dataObj[key])) {
            return (dataObj[key] as unknown[]).length;
          }
        }
      }
    }

    // Fallback: look for first array property at top level
    for (const key of Object.keys(obj)) {
      if (Array.isArray(obj[key])) {
        return (obj[key] as unknown[]).length;
      }
    }
  }

  return null;
}
