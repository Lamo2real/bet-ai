import path from 'node:path';
import { Annotations, Aws, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpUserPoolAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { AccessLogFormat } from 'aws-cdk-lib/aws-apigateway';
import type * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import type * as cognito from 'aws-cdk-lib/aws-cognito';
import type * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as rds from 'aws-cdk-lib/aws-rds';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import type { StageConfig } from './config.js';
import { DEFAULT_API_LAMBDA_DIR, REPO_ROOT, hasHandlerModule } from './paths.js';

/**
 * Secret naming convention: bet-ai/<stage>/<kind>/<name>.
 * Bookmaker credentials live under bet-ai/<stage>/bookmaker/. Only the execution role may read them.
 */
export function bookmakerSecretPrefix(stage: string): string {
  return `bet-ai/${stage}/bookmaker/`;
}

export interface ApiStackProps extends StackProps {
  readonly config: StageConfig;
  readonly vpc: ec2.IVpc;
  readonly subnets: ec2.SubnetSelection;
  readonly apiLambdaSg: ec2.ISecurityGroup;
  readonly executionLambdaSg: ec2.ISecurityGroup;
  readonly database: rds.DatabaseInstance;
  /** Customer KMS key that encrypts the database secret (lives in the Data stack). */
  readonly dataKey: kms.IKey;
  readonly userPool: cognito.IUserPool;
  readonly webClient: cognito.IUserPoolClient;
  readonly cognitoHostedDomainUrl: string;
  readonly webOrigin: string;
  readonly webBucket: s3.IBucket;
  readonly webDistribution: cloudfront.IDistribution;
  /** Folder with the bundled API Lambda (index.js and execution.js). Defaults to apps/api/dist/lambda. */
  readonly apiLambdaDir?: string;
}

const API_PLACEHOLDER = [
  'exports.handler = async () => ({',
  '  statusCode: 503,',
  "  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },",
  "  body: JSON.stringify({ error: { code: 'NOT_DEPLOYED', message: 'The app server is not installed yet. Build the API (npm run build -w @bet-ai/api) and deploy again.' } }),",
  '});',
].join('\n');

// Fails every message on purpose: with maxReceiveCount 1 it lands in the DLQ and the DLQ alarm fires.
// Nothing is ever sent to a bookmaker by this placeholder.
const EXECUTION_PLACEHOLDER = [
  'exports.handler = async (event) => {',
  '  const records = (event && event.Records) || [];',
  "  console.warn(JSON.stringify({ msg: 'Execution service not installed yet. Moving messages to the dead-letter queue.', count: records.length }));",
  '  return { batchItemFailures: records.map((r) => ({ itemIdentifier: r.messageId })) };',
  '};',
].join('\n');

/**
 * Read access to the DB secret through identity policies only. secret.grantRead() would also edit the
 * KMS key policy in the Data stack, which creates a circular dependency between the stacks.
 */
function grantDbSecretRead(role: iam.IRole, secretArn: string, keyArn: string): void {
  role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: 'ReadDatabaseSecret',
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
      resources: [secretArn],
    }),
  );
  role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: 'DecryptDatabaseSecretViaSecretsManager',
      actions: ['kms:Decrypt'],
      resources: [keyArn],
      conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${Aws.REGION}.amazonaws.com` } },
    }),
  );
}

/**
 * Dashboard API (Lambda behind an HTTP API with a Cognito JWT authorizer), the isolated bet execution
 * Lambda fed by an SQS queue, and the (disabled) ingestion schedules.
 */
export class ApiStack extends Stack {
  public readonly httpApi: apigw.HttpApi;
  public readonly apiUrl: string;
  public readonly apiFunction: lambda.Function;
  public readonly executionFunction: lambda.Function;
  public readonly executionRole: iam.Role;
  public readonly executionQueue: sqs.Queue;
  public readonly executionDlq: sqs.Queue;
  public readonly ingestionQueue: sqs.Queue;
  public readonly ingestionDlq: sqs.Queue;
  public readonly bookmakerSecretsKey: kms.Key;
  public readonly queueKey: kms.Key;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    const { config } = props;
    const isProd = config.stage === 'prod';
    const retention = config.logRetentionDays as logs.RetentionDays;
    const logRemoval = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    const lambdaDir = props.apiLambdaDir ?? DEFAULT_API_LAMBDA_DIR;
    const relativeDir = path.relative(REPO_ROOT, lambdaDir);
    const shownDir = relativeDir.startsWith('..') ? lambdaDir : relativeDir.split(path.sep).join('/');
    const apiBuilt = hasHandlerModule(lambdaDir, 'index');
    const executionBuilt = hasHandlerModule(lambdaDir, 'execution');
    if (!apiBuilt) {
      Annotations.of(this).addWarning(
        `API Lambda bundle not found (${shownDir}/index.js). Using a placeholder that answers 503. Run "npm run build -w @bet-ai/api" first.`,
      );
    }
    if (!executionBuilt) {
      Annotations.of(this).addWarning(
        `Execution Lambda bundle not found (${shownDir}/execution.js). Using a placeholder that sends every message to the dead-letter queue.`,
      );
    }

    const bookmakerPrefix = bookmakerSecretPrefix(config.stage);
    const dbSecret = props.database.secret;
    if (!dbSecret) throw new Error('The database must have a generated secret.');

    // ---------- Queues (customer KMS key; EventBridge may use it to deliver schedule messages) ----------
    this.queueKey = new kms.Key(this, 'QueueKey', {
      description: `bet-ai ${config.stage}: encrypts SQS queues`,
      alias: `alias/bet-ai-${config.stage}-queues`,
      enableKeyRotation: true,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      pendingWindow: Duration.days(isProd ? 30 : 7),
    });
    const queueEncryption = { encryption: sqs.QueueEncryption.KMS, encryptionMasterKey: this.queueKey, dataKeyReuse: Duration.hours(1) };
    this.executionDlq = new sqs.Queue(this, 'ExecutionDlq', {
      ...queueEncryption,
      enforceSSL: true,
      retentionPeriod: Duration.days(14),
      removalPolicy: logRemoval,
    });
    this.executionQueue = new sqs.Queue(this, 'ExecutionQueue', {
      ...queueEncryption,
      enforceSSL: true,
      // At least 6x the execution Lambda timeout (AWS guidance for Lambda event sources).
      visibilityTimeout: Duration.seconds(180),
      retentionPeriod: Duration.days(1),
      // maxReceiveCount 1: a bet message is tried ONCE. If it fails or times out it goes to the DLQ
      // for human review and reconciliation. Never a blind retry that could place a bet twice.
      deadLetterQueue: { queue: this.executionDlq, maxReceiveCount: 1 },
      removalPolicy: logRemoval,
    });

    this.ingestionDlq = new sqs.Queue(this, 'IngestionDlq', {
      ...queueEncryption,
      enforceSSL: true,
      retentionPeriod: Duration.days(14),
      removalPolicy: logRemoval,
    });
    this.ingestionQueue = new sqs.Queue(this, 'IngestionQueue', {
      ...queueEncryption,
      enforceSSL: true,
      visibilityTimeout: Duration.minutes(6),
      // Reading data is safe to retry, unlike placing a bet.
      deadLetterQueue: { queue: this.ingestionDlq, maxReceiveCount: 3 },
      removalPolicy: logRemoval,
    });

    // ---------- Dashboard API Lambda ----------
    const apiLogGroup = new logs.LogGroup(this, 'ApiFunctionLogs', { retention, removalPolicy: logRemoval });
    this.apiFunction = new lambda.Function(this, 'ApiFunction', {
      description: `bet-ai ${config.stage} Dashboard API`,
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      code: apiBuilt ? lambda.Code.fromAsset(lambdaDir) : lambda.Code.fromInline(API_PLACEHOLDER),
      handler: 'index.handler',
      memorySize: config.api.lambdaMemoryMb,
      timeout: Duration.seconds(29),
      vpc: props.vpc,
      vpcSubnets: props.subnets,
      securityGroups: [props.apiLambdaSg],
      logGroup: apiLogGroup,
      environment: {
        NODE_ENV: 'production',
        AUTH_MODE: 'cognito',
        APP_STAGE: config.stage,
        COGNITO_USER_POOL_ID: props.userPool.userPoolId,
        COGNITO_CLIENT_ID: props.webClient.userPoolClientId,
        COGNITO_REGION: Aws.REGION,
        DB_SECRET_ARN: dbSecret.secretArn,
        DB_HOST: props.database.dbInstanceEndpointAddress,
        DB_PORT: props.database.dbInstanceEndpointPort,
        DB_NAME: 'betai',
        WEB_ORIGIN: props.webOrigin,
        EXECUTION_QUEUE_URL: this.executionQueue.queueUrl,
        SEED_DEMO: 'false',
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    grantDbSecretRead(this.apiFunction.role!, dbSecret.secretArn, props.dataKey.keyArn);
    this.executionQueue.grantSendMessages(this.apiFunction);
    // Only the API role may put bet messages on the execution queue (a forged message is a threat in docs/SECURITY.md).
    this.executionQueue.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'OnlyApiRoleMaySend',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['sqs:SendMessage'],
        resources: [this.executionQueue.queueArn],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': this.apiFunction.role!.roleArn } },
      }),
    );

    // ---------- Bet execution Lambda (isolated role) ----------
    this.bookmakerSecretsKey = new kms.Key(this, 'BookmakerSecretsKey', {
      description: `bet-ai ${config.stage}: encrypts bookmaker credentials (${bookmakerPrefix}* secrets)`,
      alias: `alias/bet-ai-${config.stage}-bookmaker`,
      enableKeyRotation: true,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      pendingWindow: Duration.days(isProd ? 30 : 7),
    });

    this.executionRole = new iam.Role(this, 'ExecutionRole', {
      description: `bet-ai ${config.stage} bet execution: the ONLY role allowed to read ${bookmakerPrefix}* secrets`,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaVPCAccessExecutionRole')],
    });
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'ReadBookmakerSecretsOnly',
        actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
        resources: [`arn:${Aws.PARTITION}:secretsmanager:${Aws.REGION}:${Aws.ACCOUNT_ID}:secret:${bookmakerPrefix}*`],
      }),
    );
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: 'DecryptBookmakerSecretsViaSecretsManager',
        actions: ['kms:Decrypt'],
        resources: [this.bookmakerSecretsKey.keyArn],
        conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${Aws.REGION}.amazonaws.com` } },
      }),
    );

    const executionLogGroup = new logs.LogGroup(this, 'ExecutionFunctionLogs', { retention, removalPolicy: logRemoval });
    this.executionFunction = new lambda.Function(this, 'ExecutionFunction', {
      description: `bet-ai ${config.stage} bet execution service`,
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      code: executionBuilt ? lambda.Code.fromAsset(lambdaDir) : lambda.Code.fromInline(EXECUTION_PLACEHOLDER),
      handler: executionBuilt ? 'execution.handler' : 'index.handler',
      role: this.executionRole,
      memorySize: 512,
      timeout: Duration.seconds(30),
      vpc: props.vpc,
      vpcSubnets: props.subnets,
      securityGroups: [props.executionLambdaSg],
      logGroup: executionLogGroup,
      environment: {
        NODE_ENV: 'production',
        APP_STAGE: config.stage,
        DB_SECRET_ARN: dbSecret.secretArn,
        DB_HOST: props.database.dbInstanceEndpointAddress,
        DB_PORT: props.database.dbInstanceEndpointPort,
        DB_NAME: 'betai',
        BOOKMAKER_SECRET_PREFIX: bookmakerPrefix,
        NODE_OPTIONS: '--enable-source-maps',
      },
    });
    grantDbSecretRead(this.executionRole, dbSecret.secretArn, props.dataKey.keyArn);
    this.executionFunction.addEventSource(
      new SqsEventSource(this.executionQueue, {
        batchSize: 1,
        reportBatchItemFailures: true,
        maxConcurrency: 2,
      }),
    );

    // ---------- HTTP API ----------
    const accessLogs = new logs.LogGroup(this, 'ApiAccessLogs', { retention, removalPolicy: logRemoval });
    this.httpApi = new apigw.HttpApi(this, 'HttpApi', {
      apiName: `bet-ai-${config.stage}`,
      description: `bet-ai ${config.stage} Dashboard API`,
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [props.webOrigin, ...config.auth.extraCallbackOrigins],
        allowMethods: [
          apigw.CorsHttpMethod.GET,
          apigw.CorsHttpMethod.POST,
          apigw.CorsHttpMethod.PATCH,
          apigw.CorsHttpMethod.PUT,
          apigw.CorsHttpMethod.DELETE,
          apigw.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ['authorization', 'content-type', 'idempotency-key', 'x-request-id'],
        allowCredentials: false,
        maxAge: Duration.hours(1),
      },
    });

    new apigw.HttpStage(this, 'DefaultStage', {
      httpApi: this.httpApi,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: config.api.throttleRateLimit, burstLimit: config.api.throttleBurstLimit },
      accessLogSettings: {
        destination: new apigw.LogGroupLogDestination(accessLogs),
        // No headers, no tokens, no bodies: only request metadata.
        format: AccessLogFormat.custom(
          JSON.stringify({
            requestId: '$context.requestId',
            time: '$context.requestTime',
            method: '$context.httpMethod',
            path: '$context.path',
            routeKey: '$context.routeKey',
            status: '$context.status',
            latencyMs: '$context.responseLatency',
            integrationError: '$context.integrationErrorMessage',
            authorizerError: '$context.authorizer.error',
            sourceIp: '$context.identity.sourceIp',
          }),
        ),
      },
    });

    const integration = new HttpLambdaIntegration('ApiIntegration', this.apiFunction);
    const authorizer = new HttpUserPoolAuthorizer('CognitoAuthorizer', props.userPool, {
      userPoolClients: [props.webClient],
      identitySource: ['$request.header.Authorization'],
    });

    // Public: liveness only.
    this.httpApi.addRoutes({ path: '/v1/health', methods: [apigw.HttpMethod.GET], integration });
    // Everything else under /v1 needs a valid Cognito token. OPTIONS is answered by the CORS preflight.
    this.httpApi.addRoutes({
      path: '/v1/{proxy+}',
      methods: [apigw.HttpMethod.GET, apigw.HttpMethod.POST, apigw.HttpMethod.PATCH, apigw.HttpMethod.PUT, apigw.HttpMethod.DELETE],
      integration,
      authorizer,
    });

    this.apiUrl = `https://${this.httpApi.apiId}.execute-api.${Aws.REGION}.${Aws.URL_SUFFIX}`;

    // ---------- Runtime config for the SPA ----------
    // Written here (not in the Web stack) because only this stack knows the API URL and Cognito ids.
    new s3deploy.BucketDeployment(this, 'WebRuntimeConfig', {
      sources: [
        s3deploy.Source.jsonData('config.json', {
          stage: config.stage,
          apiBaseUrl: this.apiUrl,
          auth: {
            mode: 'cognito',
            region: Aws.REGION,
            userPoolId: props.userPool.userPoolId,
            clientId: props.webClient.userPoolClientId,
            hostedDomain: props.cognitoHostedDomainUrl,
            redirectPath: '/auth/callback',
          },
        }),
      ],
      destinationBucket: props.webBucket,
      distribution: props.webDistribution,
      distributionPaths: ['/config.json'],
      prune: false,
      cacheControl: [s3deploy.CacheControl.noCache()],
      memoryLimit: 256,
    });

    // ---------- Ingestion schedules (created DISABLED, Stage 2 enables them) ----------
    const schedules: Array<{ id: string; job: string; schedule: events.Schedule; description: string }> = [
      { id: 'FixturesSchedule', job: 'fixtures', schedule: events.Schedule.rate(Duration.hours(6)), description: 'Refresh fixtures' },
      { id: 'LineupsSchedule', job: 'lineups', schedule: events.Schedule.rate(Duration.minutes(15)), description: 'Check for confirmed lineups' },
      { id: 'OddsSchedule', job: 'odds', schedule: events.Schedule.rate(Duration.minutes(5)), description: 'Refresh player-prop odds' },
    ];
    for (const s of schedules) {
      new events.Rule(this, s.id, {
        description: `${s.description} (disabled until Stage 2)`,
        schedule: s.schedule,
        enabled: false,
        targets: [new targets.SqsQueue(this.ingestionQueue, { message: events.RuleTargetInput.fromObject({ job: s.job }) })],
      });
    }

    new CfnOutput(this, 'ApiUrl', { value: this.apiUrl, description: 'Dashboard API base URL' });
    new CfnOutput(this, 'ExecutionQueueUrl', { value: this.executionQueue.queueUrl });
    new CfnOutput(this, 'BookmakerSecretsKeyAlias', { value: `alias/bet-ai-${config.stage}-bookmaker` });
  }
}
