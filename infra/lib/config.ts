import { RemovalPolicy } from 'aws-cdk-lib';

/** The three environments. Each one gets its own stacks, data and secrets. */
export type StageName = 'dev' | 'test' | 'prod';

export const STAGES: readonly StageName[] = ['dev', 'test', 'prod'];

export interface StageConfig {
  readonly stage: StageName;
  /** Name prefix used for stacks and resources, for example "BetAi-Dev". */
  readonly stackPrefix: string;
  readonly network: {
    readonly cidr: string;
    /**
     * Number of NAT gateways. 0 means Lambdas in the VPC have NO internet access,
     * which is fine for Stage 1 (they only talk to RDS, Secrets Manager, SQS and S3
     * through VPC endpoints). Stage 2 ingestion and Stage 7 bookmaker calls need 1.
     */
    readonly natGateways: number;
    /** How many AZs get an interface endpoint ENI. 1 halves endpoint cost in dev. */
    readonly interfaceEndpointAzs: 1 | 2;
    readonly flowLogs: boolean;
  };
  readonly database: {
    readonly instanceType: string;
    readonly allocatedStorageGiB: number;
    readonly maxAllocatedStorageGiB: number;
    readonly backupRetentionDays: number;
    readonly multiAz: boolean;
    readonly deletionProtection: boolean;
  };
  readonly auth: {
    /** Cognito hosted domain prefix. Must be unique per AWS region. Override with -c cognitoDomainPrefix=... */
    readonly domainPrefix: string;
    readonly mfa: 'OPTIONAL' | 'REQUIRED';
    /** Cognito "Plus" feature plan with threat protection (paid per active user). */
    readonly threatProtection: boolean;
    /** Extra callback origins (for example the local Vite dev server). */
    readonly extraCallbackOrigins: readonly string[];
  };
  readonly api: {
    readonly throttleRateLimit: number;
    readonly throttleBurstLimit: number;
    readonly lambdaMemoryMb: number;
  };
  readonly logRetentionDays: number;
  /** Monthly AWS Budgets amount in USD. */
  readonly monthlyBudgetUsd: number;
  /** What happens to stateful resources when a stack is deleted. */
  readonly removalPolicy: RemovalPolicy;
}

const CONFIGS: Record<StageName, StageConfig> = {
  dev: {
    stage: 'dev',
    stackPrefix: 'BetAi-Dev',
    network: { cidr: '10.40.0.0/16', natGateways: 0, interfaceEndpointAzs: 1, flowLogs: false },
    database: {
      instanceType: 't4g.micro',
      allocatedStorageGiB: 20,
      maxAllocatedStorageGiB: 30,
      backupRetentionDays: 1,
      multiAz: false,
      deletionProtection: false,
    },
    auth: {
      domainPrefix: 'bet-ai-dev',
      mfa: 'OPTIONAL',
      threatProtection: false,
      extraCallbackOrigins: ['http://localhost:5173'],
    },
    api: { throttleRateLimit: 20, throttleBurstLimit: 40, lambdaMemoryMb: 512 },
    logRetentionDays: 7,
    monthlyBudgetUsd: 50,
    removalPolicy: RemovalPolicy.DESTROY,
  },
  test: {
    stage: 'test',
    stackPrefix: 'BetAi-Test',
    network: { cidr: '10.41.0.0/16', natGateways: 0, interfaceEndpointAzs: 1, flowLogs: false },
    database: {
      instanceType: 't4g.micro',
      allocatedStorageGiB: 20,
      maxAllocatedStorageGiB: 30,
      backupRetentionDays: 1,
      multiAz: false,
      deletionProtection: false,
    },
    auth: {
      domainPrefix: 'bet-ai-test',
      mfa: 'OPTIONAL',
      threatProtection: false,
      extraCallbackOrigins: [],
    },
    api: { throttleRateLimit: 20, throttleBurstLimit: 40, lambdaMemoryMb: 512 },
    logRetentionDays: 14,
    monthlyBudgetUsd: 50,
    removalPolicy: RemovalPolicy.DESTROY,
  },
  prod: {
    stage: 'prod',
    stackPrefix: 'BetAi-Prod',
    network: { cidr: '10.42.0.0/16', natGateways: 1, interfaceEndpointAzs: 2, flowLogs: true },
    database: {
      instanceType: 't4g.small',
      allocatedStorageGiB: 20,
      maxAllocatedStorageGiB: 100,
      backupRetentionDays: 7,
      multiAz: false,
      deletionProtection: true,
    },
    auth: {
      domainPrefix: 'bet-ai-prod',
      mfa: 'REQUIRED',
      threatProtection: true,
      extraCallbackOrigins: [],
    },
    api: { throttleRateLimit: 50, throttleBurstLimit: 100, lambdaMemoryMb: 1024 },
    logRetentionDays: 90,
    monthlyBudgetUsd: 150,
    removalPolicy: RemovalPolicy.RETAIN,
  },
};

export function isStageName(value: unknown): value is StageName {
  return typeof value === 'string' && (STAGES as readonly string[]).includes(value);
}

/** Optional values that can be passed with `-c key=value` on the cdk command line. */
export interface ContextOverrides {
  readonly cognitoDomainPrefix?: string;
  readonly alarmEmail?: string;
  readonly monthlyBudgetUsd?: string | number;
  readonly natGateways?: string | number;
}

export function getStageConfig(stage: StageName, overrides: ContextOverrides = {}): StageConfig {
  const base = CONFIGS[stage];
  const budget = overrides.monthlyBudgetUsd !== undefined ? Number(overrides.monthlyBudgetUsd) : base.monthlyBudgetUsd;
  if (!Number.isFinite(budget) || budget <= 0) {
    throw new Error(`monthlyBudgetUsd must be a positive number, got "${String(overrides.monthlyBudgetUsd)}"`);
  }
  const nat = overrides.natGateways !== undefined ? Number(overrides.natGateways) : base.network.natGateways;
  if (!Number.isInteger(nat) || nat < 0 || nat > 2) {
    throw new Error(`natGateways must be 0, 1 or 2, got "${String(overrides.natGateways)}"`);
  }
  const prefix = overrides.cognitoDomainPrefix ?? base.auth.domainPrefix;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(prefix) || prefix.includes('cognito') || prefix.includes('aws')) {
    throw new Error(`cognitoDomainPrefix "${prefix}" is invalid: use lowercase letters, digits and hyphens, without "aws" or "cognito".`);
  }
  return {
    ...base,
    network: { ...base.network, natGateways: nat },
    auth: { ...base.auth, domainPrefix: prefix },
    monthlyBudgetUsd: budget,
  };
}
