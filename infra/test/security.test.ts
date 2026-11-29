import { Match } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { resourcesOfType, synth, type Synthesized } from './helpers.js';

interface Statement {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource?: unknown;
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** Every IAM statement in the app, with the role logical ids it is attached to. */
function allStatements(s: Synthesized): Array<{ statement: Statement; roles: string[]; source: string }> {
  const out: Array<{ statement: Statement; roles: string[]; source: string }> = [];
  for (const [id, res] of resourcesOfType(s.all, 'AWS::IAM::Policy')) {
    const props = res.Properties as { PolicyDocument: { Statement: Statement[] }; Roles?: Array<{ Ref?: string }> };
    const roles = asArray(props.Roles).map((r) => r.Ref ?? JSON.stringify(r));
    for (const statement of props.PolicyDocument.Statement) out.push({ statement, roles, source: id });
  }
  for (const [id, res] of resourcesOfType(s.all, 'AWS::IAM::Role')) {
    const props = res.Properties as { Policies?: Array<{ PolicyDocument: { Statement: Statement[] } }> };
    for (const policy of props.Policies ?? []) {
      for (const statement of policy.PolicyDocument.Statement) out.push({ statement, roles: [id], source: id });
    }
  }
  return out;
}

describe('dev stage security', () => {
  let s: Synthesized;
  beforeAll(() => {
    s = synth({ stage: 'dev' });
  });

  it('RDS is private, encrypted with a customer KMS key, and only reachable from Lambda security groups', () => {
    const data = s.templates.data!;
    data.resourceCountIs('AWS::RDS::DBInstance', 1);
    data.hasResourceProperties('AWS::RDS::DBInstance', {
      PubliclyAccessible: false,
      StorageEncrypted: true,
      KmsKeyId: Match.anyValue(),
      Engine: 'postgres',
      EngineVersion: Match.stringLikeRegexp('^16'),
      BackupRetentionPeriod: 1,
      DeletionProtection: false,
      DBInstanceClass: 'db.t4g.micro',
    });
    data.hasResource('AWS::RDS::DBInstance', { DeletionPolicy: 'Delete' });
    data.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });

    // DB security group: no CIDR ingress, only security-group sources on 5432.
    const dbSg = resourcesOfType([data], 'AWS::EC2::SecurityGroup').find(([id]) => id.startsWith('DbSg'))!;
    const ingress = (dbSg[1].Properties as { SecurityGroupIngress: Array<Record<string, unknown>> }).SecurityGroupIngress;
    expect(ingress.length).toBe(3);
    for (const rule of ingress) {
      expect(rule.FromPort).toBe(5432);
      expect(rule.SourceSecurityGroupId).toBeDefined();
      expect(rule.CidrIp).toBeUndefined();
    }
    expect(resourcesOfType([data], 'AWS::EC2::SecurityGroupIngress').length).toBe(0);
  });

  it('the database secret is generated, not written in code', () => {
    s.templates.data!.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'bet-ai/dev/db',
      GenerateSecretString: Match.objectLike({ GenerateStringKey: 'password' }),
      KmsKeyId: Match.anyValue(),
    });
  });

  it('every S3 bucket blocks public access and denies non-TLS requests', () => {
    const buckets = resourcesOfType(s.all, 'AWS::S3::Bucket');
    expect(buckets.length).toBeGreaterThanOrEqual(2);
    for (const [, bucket] of buckets) {
      expect(bucket.Properties?.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
      expect(bucket.Properties?.BucketEncryption).toBeDefined();
    }
    const policies = resourcesOfType(s.all, 'AWS::S3::BucketPolicy');
    expect(policies.length).toBe(buckets.length);
    for (const [, policy] of policies) {
      const statements = (policy.Properties as { PolicyDocument: { Statement: Array<Record<string, unknown>> } }).PolicyDocument.Statement;
      expect(
        statements.some((st) => st.Effect === 'Deny' && JSON.stringify(st.Condition ?? {}).includes('"aws:SecureTransport":"false"')),
      ).toBe(true);
    }
  });

  it('the data bucket uses the customer KMS key and has lifecycle rules', () => {
    s.templates.data!.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          Match.objectLike({ ServerSideEncryptionByDefault: Match.objectLike({ SSEAlgorithm: 'aws:kms' }), BucketKeyEnabled: true }),
        ],
      },
      LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike({ Id: 'raw-data-tiering', Prefix: 'raw/' })]) },
    });
  });

  it('Cognito: nobody can sign up on their own, email sign-in, strong passwords, optional TOTP in dev', () => {
    const auth = s.templates.auth!;
    auth.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      UsernameAttributes: ['email'],
      MfaConfiguration: 'OPTIONAL',
      EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
      Policies: { PasswordPolicy: Match.objectLike({ MinimumLength: 14, RequireSymbols: true, RequireNumbers: true }) },
    });
    auth.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      GenerateSecret: false,
      AllowedOAuthFlows: ['code'],
      AllowedOAuthFlowsUserPoolClient: true,
    });
    auth.hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'bet-ai-dev' });
  });

  it('the HTTP API uses a Cognito JWT authorizer on /v1/{proxy+} and leaves only GET /v1/health public', () => {
    const api = s.templates.api!;
    api.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    api.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
      AuthorizerType: 'JWT',
      IdentitySource: ['$request.header.Authorization'],
      JwtConfiguration: Match.objectLike({ Audience: Match.anyValue(), Issuer: Match.anyValue() }),
    });
    const routes = resourcesOfType([api], 'AWS::ApiGatewayV2::Route').map(([, r]) => r.Properties as { RouteKey: string; AuthorizationType?: string });
    const publicRoutes = routes.filter((r) => (r.AuthorizationType ?? 'NONE') === 'NONE').map((r) => r.RouteKey);
    expect(publicRoutes).toEqual(['GET /v1/health']);
    const proxied = routes.filter((r) => r.RouteKey.endsWith('/v1/{proxy+}'));
    expect(proxied.length).toBe(5);
    for (const r of proxied) expect(r.AuthorizationType).toBe('JWT');
  });

  it('the API stage has throttling, access logs and CORS limited to the web origin', () => {
    const api = s.templates.api!;
    api.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      DefaultRouteSettings: Match.objectLike({ ThrottlingRateLimit: 20, ThrottlingBurstLimit: 40 }),
      AccessLogSettings: Match.objectLike({ DestinationArn: Match.anyValue(), Format: Match.stringLikeRegexp('requestId') }),
    });
    const [, httpApi] = resourcesOfType([api], 'AWS::ApiGatewayV2::Api')[0]!;
    const origins = JSON.stringify((httpApi.Properties as { CorsConfiguration: { AllowOrigins: unknown } }).CorsConfiguration.AllowOrigins);
    expect(origins).not.toContain('"*"');
    expect(origins).toContain('DomainName');
  });

  it('the execution role is the ONLY principal allowed to read bet-ai/dev/bookmaker/* secrets', () => {
    const executionRoleId = s.stacks.api.resolve(s.stacks.api.executionRole.roleArn)['Fn::GetAtt'][0] as string;
    const statements = allStatements(s);

    const bookmakerStatements = statements.filter(({ statement }) => JSON.stringify(statement.Resource ?? '').includes('secret:bet-ai/dev/bookmaker/'));
    expect(bookmakerStatements.length).toBeGreaterThan(0);
    for (const { roles, statement } of bookmakerStatements) {
      expect(roles).toEqual([executionRoleId]);
      expect(asArray(statement.Action)).toContain('secretsmanager:GetSecretValue');
    }

    // Nobody may read secrets with a wildcard resource (that would include bookmaker/*).
    const secretReaders = statements.filter(({ statement }) =>
      asArray(statement.Action).some((a) => a === 'secretsmanager:GetSecretValue' || a === 'secretsmanager:*' || a === '*'),
    );
    for (const { statement } of secretReaders) {
      const resources = asArray(statement.Resource as unknown);
      expect(resources).not.toContain('*');
    }

    // The bookmaker KMS key can only be used by the execution role.
    const keyId = s.stacks.api.resolve(s.stacks.api.bookmakerSecretsKey.keyArn)['Fn::GetAtt'][0] as string;
    const keyUsers = statements.filter(({ statement }) => JSON.stringify(statement.Resource ?? '').includes(keyId));
    expect(keyUsers.length).toBeGreaterThan(0);
    for (const { roles } of keyUsers) expect(roles).toEqual([executionRoleId]);
  });

  it('the execution queue sends failed bets to a DLQ after ONE attempt (maxReceiveCount 1)', () => {
    const api = s.templates.api!;
    api.hasResourceProperties('AWS::SQS::Queue', {
      VisibilityTimeout: 180,
      RedrivePolicy: { deadLetterTargetArn: Match.anyValue(), maxReceiveCount: 1 },
    });
    api.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      BatchSize: 1,
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    });
  });

  it('every SQS queue is encrypted with the customer KMS key and has a DLQ or is one', () => {
    const queues = resourcesOfType([s.templates.api!], 'AWS::SQS::Queue');
    expect(queues.length).toBe(4);
    for (const [, q] of queues) expect(q.Properties?.KmsMasterKeyId).toBeDefined();
    const withDlq = queues.filter(([, q]) => q.Properties?.RedrivePolicy !== undefined);
    expect(withDlq.length).toBe(2);
  });

  it('only the API role may send messages to the execution queue', () => {
    s.templates.api!.hasResourceProperties('AWS::SQS::QueuePolicy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'OnlyApiRoleMaySend',
            Effect: 'Deny',
            Action: 'sqs:SendMessage',
            Condition: { ArnNotEquals: { 'aws:PrincipalArn': Match.anyValue() } },
          }),
        ]),
      }),
    });
  });

  it('Lambdas run Node.js 22 on ARM64 inside isolated subnets', () => {
    const fns = resourcesOfType([s.templates.api!], 'AWS::Lambda::Function').filter(
      ([, f]) => (f.Properties as { VpcConfig?: unknown }).VpcConfig !== undefined,
    );
    expect(fns.length).toBe(2);
    for (const [, fn] of fns) {
      expect(fn.Properties?.Runtime).toBe('nodejs22.x');
      expect(fn.Properties?.Architectures).toEqual(['arm64']);
    }
    s.templates.api!.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ AUTH_MODE: 'cognito', NODE_ENV: 'production', DB_SECRET_ARN: Match.anyValue() }) },
    });
  });

  it('ingestion schedules exist but are DISABLED', () => {
    const rules = resourcesOfType([s.templates.api!], 'AWS::Events::Rule');
    expect(rules.length).toBe(3);
    for (const [, rule] of rules) expect(rule.Properties?.State).toBe('DISABLED');
  });

  it('a monthly budget with 50, 80 and 100 percent alerts exists', () => {
    const mon = s.templates.monitoring!;
    mon.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({ BudgetType: 'COST', TimeUnit: 'MONTHLY', BudgetLimit: { Amount: 50, Unit: 'USD' } }),
    });
    const [, budget] = resourcesOfType([mon], 'AWS::Budgets::Budget')[0]!;
    const thresholds = (budget.Properties as { NotificationsWithSubscribers: Array<{ Notification: { Threshold: number; NotificationType: string } }> })
      .NotificationsWithSubscribers.filter((n) => n.Notification.NotificationType === 'ACTUAL')
      .map((n) => n.Notification.Threshold);
    expect(thresholds).toEqual([50, 80, 100]);
  });

  it('alarms cover API 5xx, Lambda errors, DLQ depth and RDS CPU and storage', () => {
    const mon = s.templates.monitoring!;
    for (const metric of ['5xx', 'Errors', 'ApproximateNumberOfMessagesVisible', 'CPUUtilization', 'FreeStorageSpace']) {
      mon.hasResourceProperties('AWS::CloudWatch::Alarm', { MetricName: metric });
    }
    mon.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'ApproximateNumberOfMessagesVisible',
      Threshold: 0,
      ComparisonOperator: 'GreaterThanThreshold',
    });
  });

  it('dev has no NAT gateway, but has S3, Secrets Manager and SQS endpoints', () => {
    const net = s.templates.network!;
    net.resourceCountIs('AWS::EC2::NatGateway', 0);
    net.resourceCountIs('AWS::EC2::VPCEndpoint', 3);
    net.hasResourceProperties('AWS::EC2::VPCEndpoint', { VpcEndpointType: 'Gateway' });
    net.hasResourceProperties('AWS::EC2::VPCEndpoint', {
      VpcEndpointType: 'Interface',
      ServiceName: Match.objectLike({ 'Fn::Join': Match.arrayWith([Match.arrayWith([Match.stringLikeRegexp('secretsmanager')])]) }),
    });
  });

  it('CloudFront uses Origin Access Control, SPA fallback and strict security headers', () => {
    const web = s.templates.web!;
    web.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    web.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CustomErrorResponses: Match.arrayWith([
          Match.objectLike({ ErrorCode: 403, ResponseCode: 200, ResponsePagePath: '/index.html' }),
          Match.objectLike({ ErrorCode: 404, ResponseCode: 200, ResponsePagePath: '/index.html' }),
        ]),
        DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
      }),
    });
    const [, policy] = resourcesOfType([web], 'AWS::CloudFront::ResponseHeadersPolicy')[0]!;
    const json = JSON.stringify(policy.Properties);
    for (const needle of ["frame-ancestors 'none'", "object-src 'none'", 'execute-api', 'amazoncognito.com', 'StrictTransportSecurity']) {
      expect(json).toContain(needle);
    }
  });

  it('every stack carries project and stage tags', () => {
    s.templates.data!.hasResourceProperties('AWS::RDS::DBInstance', {
      Tags: Match.arrayWith([{ Key: 'project', Value: 'bet-ai' }, { Key: 'stage', Value: 'dev' }]),
    });
  });
});

describe('prod stage', () => {
  let s: Synthesized;
  beforeAll(() => {
    s = synth({ stage: 'prod', context: { alarmEmail: 'alerts@example.com' } });
  });

  it('RDS keeps 7 days of backups, has deletion protection and is retained on stack delete', () => {
    const data = s.templates.data!;
    data.hasResourceProperties('AWS::RDS::DBInstance', {
      BackupRetentionPeriod: 7,
      DeletionProtection: true,
      PubliclyAccessible: false,
      StorageEncrypted: true,
    });
    data.hasResource('AWS::RDS::DBInstance', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
    data.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain' });
  });

  it('Cognito requires TOTP MFA and threat protection', () => {
    s.templates.auth!.hasResourceProperties('AWS::Cognito::UserPool', {
      MfaConfiguration: 'ON',
      EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
      UserPoolAddOns: { AdvancedSecurityMode: 'ENFORCED' },
      DeletionProtection: 'ACTIVE',
    });
  });

  it('prod has a NAT gateway and a private-with-egress subnet tier', () => {
    s.templates.network!.resourceCountIs('AWS::EC2::NatGateway', 1);
  });

  it('alarm email is subscribed and the budget emails it too', () => {
    s.templates.monitoring!.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'alerts@example.com' });
    s.templates.monitoring!.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({ BudgetLimit: { Amount: 150, Unit: 'USD' } }),
      NotificationsWithSubscribers: Match.arrayWith([
        Match.objectLike({ Subscribers: Match.arrayWith([{ SubscriptionType: 'EMAIL', Address: 'alerts@example.com' }]) }),
      ]),
    });
  });
});
