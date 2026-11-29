import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { addBetAiStacks, type BetAiStacks, type BuildOptions } from '../lib/bet-ai-app.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** A folder that never exists, so the API Lambda placeholders are used and tests do not depend on a build. */
export const MISSING_DIR = path.join(here, '__no_such_build__');

function cdkJsonContext(): Record<string, unknown> {
  const raw = JSON.parse(readFileSync(path.join(here, '..', 'cdk.json'), 'utf8')) as { context?: Record<string, unknown> };
  return raw.context ?? {};
}

export interface Synthesized {
  readonly stacks: BetAiStacks;
  readonly templates: Record<string, Template>;
  readonly all: Template[];
}

export function synth(
  options: BuildOptions & { context?: Record<string, unknown> } = {},
): Synthesized {
  const app = new App({ context: { ...cdkJsonContext(), ...(options.context ?? {}) } });
  const stacks = addBetAiStacks(app, {
    // No stage given: the 'stage' context decides (cdk.json says dev).
    stage: options.stage,
    apiLambdaDir: options.apiLambdaDir ?? MISSING_DIR,
    webDistDir: options.webDistDir ?? MISSING_DIR,
  });
  const templates: Record<string, Template> = {};
  for (const [key, value] of Object.entries(stacks)) {
    if (value instanceof Stack) templates[key] = Template.fromStack(value);
  }
  return { stacks, templates, all: Object.values(templates) };
}

/** Every resource of a type across all templates, as [logicalId, resource] pairs. */
export function resourcesOfType(all: Template[], type: string): Array<[string, { Properties?: Record<string, unknown>; [k: string]: unknown }]> {
  return all.flatMap((t) => Object.entries(t.findResources(type)) as Array<[string, { Properties?: Record<string, unknown> }]>);
}
