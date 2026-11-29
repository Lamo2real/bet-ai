import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Annotations, Match } from 'aws-cdk-lib/assertions';
import { afterAll, describe, expect, it } from 'vitest';
import { getStageConfig } from '../lib/config.js';
import { resourcesOfType, synth } from './helpers.js';

describe('API Lambda bundle handling', () => {
  it('falls back to inline placeholders and warns when the API is not built', () => {
    const s = synth({ stage: 'dev' });
    const fns = resourcesOfType([s.templates.api!], 'AWS::Lambda::Function')
      .map(([, f]) => f.Properties as { Code: { ZipFile?: string }; Handler: string; Description?: string })
      .filter((p) => p.Description?.includes('bet-ai dev'));
    expect(fns.length).toBe(2);
    for (const fn of fns) {
      expect(fn.Code.ZipFile).toBeDefined();
      expect(fn.Handler).toBe('index.handler');
    }
    expect(fns.find((f) => f.Description?.includes('Dashboard API'))!.Code.ZipFile).toContain('503');

    const warnings = Annotations.fromStack(s.stacks.api).findWarning('*', Match.stringLikeRegexp('bundle not found'));
    expect(warnings.length).toBe(2);
  });

  const tmp = mkdtempSync(path.join(tmpdir(), 'bet-ai-lambda-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('uses the built asset with index.handler and execution.handler when the bundle exists', () => {
    writeFileSync(path.join(tmp, 'index.js'), 'export const handler = async () => ({ statusCode: 200 });\n');
    writeFileSync(path.join(tmp, 'execution.js'), 'export const handler = async () => ({ batchItemFailures: [] });\n');
    const s = synth({ stage: 'dev', apiLambdaDir: tmp });
    const fns = resourcesOfType([s.templates.api!], 'AWS::Lambda::Function')
      .map(([, f]) => f.Properties as { Code: { ZipFile?: string; S3Key?: unknown }; Handler: string; Description?: string })
      .filter((p) => p.Description?.includes('bet-ai dev'));
    expect(fns.map((f) => f.Handler).sort()).toEqual(['execution.handler', 'index.handler']);
    for (const fn of fns) {
      expect(fn.Code.ZipFile).toBeUndefined();
      expect(fn.Code.S3Key).toBeDefined();
    }
    expect(Annotations.fromStack(s.stacks.api).findWarning('*', Match.stringLikeRegexp('bundle not found')).length).toBe(0);
  });

  it('writes the SPA runtime config.json from the Api stack', () => {
    const s = synth({ stage: 'dev' });
    s.templates.api!.hasResourceProperties('Custom::CDKBucketDeployment', { Prune: false, DistributionPaths: ['/config.json'] });
  });
});

describe('stage configuration', () => {
  it('rejects an unknown stage', () => {
    expect(() => synth({ context: { stage: 'staging' } })).toThrow(/Unknown stage/);
  });

  it('dev saves money: no NAT, single-AZ endpoints, small database, USD 50 budget', () => {
    const dev = getStageConfig('dev');
    expect(dev.network.natGateways).toBe(0);
    expect(dev.network.interfaceEndpointAzs).toBe(1);
    expect(dev.database.instanceType).toBe('t4g.micro');
    expect(dev.monthlyBudgetUsd).toBe(50);
  });

  it('accepts overrides from context and validates them', () => {
    expect(getStageConfig('dev', { monthlyBudgetUsd: '75', natGateways: '1' }).monthlyBudgetUsd).toBe(75);
    expect(() => getStageConfig('dev', { monthlyBudgetUsd: '-1' })).toThrow();
    expect(() => getStageConfig('dev', { natGateways: '5' })).toThrow();
    expect(() => getStageConfig('dev', { cognitoDomainPrefix: 'My_Prefix' })).toThrow();
    expect(() => getStageConfig('dev', { cognitoDomainPrefix: 'aws-bet' })).toThrow();
  });

  it('natGateways 1 in dev adds a private-with-egress tier', () => {
    const s = synth({ stage: 'dev', context: { natGateways: 1 } });
    s.templates.network!.resourceCountIs('AWS::EC2::NatGateway', 1);
  });
});
