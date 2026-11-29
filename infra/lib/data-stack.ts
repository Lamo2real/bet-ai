import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import type { StageConfig } from './config.js';

export interface DataStackProps extends StackProps {
  readonly config: StageConfig;
  readonly vpc: ec2.IVpc;
  /** Security groups that may connect to PostgreSQL on 5432. Nothing else can. */
  readonly dbClientSecurityGroups: readonly ec2.ISecurityGroup[];
}

/** RDS PostgreSQL 16 in isolated subnets, a customer KMS key, and the S3 data bucket. */
export class DataStack extends Stack {
  public readonly dataKey: kms.Key;
  public readonly database: rds.DatabaseInstance;
  public readonly dbSecurityGroup: ec2.SecurityGroup;
  public readonly dataBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    const { config, vpc } = props;
    const isProd = config.stage === 'prod';

    this.dataKey = new kms.Key(this, 'DataKey', {
      description: `bet-ai ${config.stage}: encrypts the database, its secret and the data bucket`,
      enableKeyRotation: true,
      alias: `alias/bet-ai-${config.stage}-data`,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      pendingWindow: Duration.days(isProd ? 30 : 7),
    });

    this.dbSecurityGroup = new ec2.SecurityGroup(this, 'DbSg', {
      vpc,
      description: 'PostgreSQL: only reachable from the API, execution and worker Lambdas',
      allowAllOutbound: false,
    });
    for (const [index, sg] of props.dbClientSecurityGroups.entries()) {
      // Peer by id (not by construct) so the rule lives in this stack and no circular reference appears.
      this.dbSecurityGroup.addIngressRule(
        ec2.Peer.securityGroupId(sg.securityGroupId),
        ec2.Port.tcp(5432),
        `PostgreSQL from Lambda security group ${index + 1}`,
      );
    }

    const engine = rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 });
    const parameterGroup = new rds.ParameterGroup(this, 'DbParams', {
      engine,
      description: 'bet-ai: TLS required for every connection',
      parameters: { 'rds.force_ssl': '1' },
    });

    this.database = new rds.DatabaseInstance(this, 'Database', {
      engine,
      instanceType: new ec2.InstanceType(config.database.instanceType),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [this.dbSecurityGroup],
      publiclyAccessible: false,
      multiAz: config.database.multiAz,
      databaseName: 'betai',
      credentials: rds.Credentials.fromGeneratedSecret('betai_admin', {
        secretName: `bet-ai/${config.stage}/db`,
        encryptionKey: this.dataKey,
      }),
      storageEncrypted: true,
      storageEncryptionKey: this.dataKey,
      storageType: rds.StorageType.GP3,
      allocatedStorage: config.database.allocatedStorageGiB,
      maxAllocatedStorage: config.database.maxAllocatedStorageGiB,
      parameterGroup,
      backupRetention: Duration.days(config.database.backupRetentionDays),
      deletionProtection: config.database.deletionProtection,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : config.removalPolicy,
      deleteAutomatedBackups: !isProd,
      autoMinorVersionUpgrade: true,
      copyTagsToSnapshot: true,
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: config.logRetentionDays as logs.RetentionDays,
    });

    this.dataBucket = new s3.Bucket(this, 'DataBucket', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: isProd,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !isProd,
      lifecycleRules: [
        { id: 'abort-incomplete-uploads', abortIncompleteMultipartUploadAfter: Duration.days(7) },
        {
          id: 'raw-data-tiering',
          prefix: 'raw/',
          transitions: [
            { storageClass: s3.StorageClass.INFREQUENT_ACCESS, transitionAfter: Duration.days(30) },
            { storageClass: s3.StorageClass.GLACIER_INSTANT_RETRIEVAL, transitionAfter: Duration.days(90) },
          ],
        },
        { id: 'reports-tiering', prefix: 'reports/', transitions: [{ storageClass: s3.StorageClass.INFREQUENT_ACCESS, transitionAfter: Duration.days(60) }] },
        ...(isProd ? [{ id: 'expire-old-versions', noncurrentVersionExpiration: Duration.days(30) }] : []),
      ],
    });

    new CfnOutput(this, 'DbSecretName', { value: `bet-ai/${config.stage}/db`, description: 'Name only, never the value' });
    new CfnOutput(this, 'DbEndpoint', { value: this.database.dbInstanceEndpointAddress });
    new CfnOutput(this, 'DataBucketName', { value: this.dataBucket.bucketName });
  }
}
