import { App, Tags, type Environment } from 'aws-cdk-lib';
import { ApiStack } from './api-stack.js';
import { AuthStack } from './auth-stack.js';
import { getStageConfig, isStageName, type StageConfig, type StageName } from './config.js';
import { DataStack } from './data-stack.js';
import { MonitoringStack } from './monitoring-stack.js';
import { NetworkStack } from './network-stack.js';
import { WebStack } from './web-stack.js';

export interface BetAiStacks {
  readonly config: StageConfig;
  readonly network: NetworkStack;
  readonly data: DataStack;
  readonly web: WebStack;
  readonly auth: AuthStack;
  readonly api: ApiStack;
  readonly monitoring: MonitoringStack;
}

export interface BuildOptions {
  /** Overrides the "stage" context value. */
  readonly stage?: StageName;
  /** Folder with the API Lambda bundle (tests point this at a missing or temporary folder). */
  readonly apiLambdaDir?: string;
  /** Folder with the built SPA. */
  readonly webDistDir?: string;
}

function contextString(app: App, key: string): string | undefined {
  const value: unknown = app.node.tryGetContext(key);
  if (value === undefined || value === null || value === '') return undefined;
  return String(value);
}

/**
 * Adds every bet-ai stack for one stage to the app.
 * Stacks are environment-agnostic (no account or region lookups) so `cdk synth` works without credentials.
 * Deploy order: Network, Data, Web, Auth, Api, Monitoring (CDK derives it from the references).
 */
export function addBetAiStacks(app: App, options: BuildOptions = {}): BetAiStacks {
  const rawStage = options.stage ?? contextString(app, 'stage') ?? 'dev';
  if (!isStageName(rawStage)) {
    throw new Error(`Unknown stage "${rawStage}". Use -c stage=dev, -c stage=test or -c stage=prod.`);
  }
  const alarmEmail = contextString(app, 'alarmEmail');
  const webDomainName = contextString(app, 'webDomainName');
  const webCertificateArn = contextString(app, 'webCertificateArn');
  if (Boolean(webDomainName) !== Boolean(webCertificateArn)) {
    throw new Error('Set both webDomainName and webCertificateArn, or neither.');
  }
  const config = getStageConfig(rawStage, {
    cognitoDomainPrefix: contextString(app, 'cognitoDomainPrefix'),
    alarmEmail,
    monthlyBudgetUsd: contextString(app, 'monthlyBudgetUsd'),
    natGateways: contextString(app, 'natGateways'),
  });

  // Optional explicit environment (CDK_DEPLOY_ACCOUNT/REGION). Synth never needs it.
  const account = process.env.CDK_DEPLOY_ACCOUNT;
  const region = process.env.CDK_DEPLOY_REGION;
  const env: Environment | undefined = account && region ? { account, region } : undefined;
  const common = { env, config };
  const p = config.stackPrefix;

  const network = new NetworkStack(app, `${p}-Network`, {
    ...common,
    description: `bet-ai ${config.stage}: VPC, subnets, endpoints, Lambda security groups`,
  });

  const data = new DataStack(app, `${p}-Data`, {
    ...common,
    description: `bet-ai ${config.stage}: RDS PostgreSQL, KMS key, S3 data bucket`,
    vpc: network.vpc,
    dbClientSecurityGroups: [network.apiLambdaSg, network.executionLambdaSg, network.workerLambdaSg],
  });

  const web = new WebStack(app, `${p}-Web`, {
    ...common,
    description: `bet-ai ${config.stage}: S3 + CloudFront static hosting`,
    webDistDir: options.webDistDir,
    customDomain: webDomainName && webCertificateArn ? { domainName: webDomainName, certificateArn: webCertificateArn } : undefined,
  });

  const auth = new AuthStack(app, `${p}-Auth`, {
    ...common,
    description: `bet-ai ${config.stage}: Cognito user pool`,
    webOrigin: web.webOrigin,
  });

  const api = new ApiStack(app, `${p}-Api`, {
    ...common,
    description: `bet-ai ${config.stage}: HTTP API, API Lambda, execution Lambda, queues, schedules`,
    vpc: network.vpc,
    subnets: network.appSubnets,
    apiLambdaSg: network.apiLambdaSg,
    executionLambdaSg: network.executionLambdaSg,
    database: data.database,
    dataKey: data.dataKey,
    userPool: auth.userPool,
    webClient: auth.webClient,
    cognitoHostedDomainUrl: auth.hostedDomainUrl,
    webOrigin: web.webOrigin,
    webBucket: web.bucket,
    webDistribution: web.distribution,
    apiLambdaDir: options.apiLambdaDir,
  });

  const monitoring = new MonitoringStack(app, `${p}-Monitoring`, {
    ...common,
    description: `bet-ai ${config.stage}: alarms, SNS topic, monthly budget`,
    httpApi: api.httpApi,
    functions: { ApiFunction: api.apiFunction, ExecutionFunction: api.executionFunction },
    deadLetterQueues: { ExecutionDlq: api.executionDlq, IngestionDlq: api.ingestionDlq },
    database: data.database,
    alarmEmail,
  });

  Tags.of(app).add('project', 'bet-ai');
  Tags.of(app).add('stage', config.stage);
  Tags.of(app).add('managed-by', 'cdk');

  return { config, network, data, web, auth, api, monitoring };
}
