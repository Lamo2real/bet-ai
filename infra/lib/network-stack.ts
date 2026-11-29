import { Stack, type StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as logs from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import type { StageConfig } from './config.js';

export interface NetworkStackProps extends StackProps {
  readonly config: StageConfig;
}

/**
 * VPC with public and private-isolated subnets in 2 AZs.
 * A private-with-egress tier (behind NAT) exists only when natGateways > 0.
 * Lambda security groups live here so the database stack can allow them without circular references.
 */
export class NetworkStack extends Stack {
  public readonly vpc: ec2.Vpc;
  /** Subnets where Lambdas and RDS run. */
  public readonly appSubnets: ec2.SubnetSelection;
  public readonly apiLambdaSg: ec2.SecurityGroup;
  public readonly executionLambdaSg: ec2.SecurityGroup;
  public readonly workerLambdaSg: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: NetworkStackProps) {
    super(scope, id, props);
    const { config } = props;
    const hasNat = config.network.natGateways > 0;

    const subnetConfiguration: ec2.SubnetConfiguration[] = [
      { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
      { name: 'isolated', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
    ];
    if (hasNat) {
      subnetConfiguration.push({ name: 'private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 });
    }

    this.vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr(config.network.cidr),
      maxAzs: 2,
      natGateways: config.network.natGateways,
      subnetConfiguration,
      enableDnsHostnames: true,
      enableDnsSupport: true,
    });

    // Lambdas run in the isolated tier. Databases always stay isolated.
    this.appSubnets = { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };

    if (config.network.flowLogs) {
      const flowLogGroup = new logs.LogGroup(this, 'FlowLogs', {
        retention: config.logRetentionDays as logs.RetentionDays,
        removalPolicy: config.removalPolicy,
      });
      this.vpc.addFlowLog('FlowLog', {
        destination: ec2.FlowLogDestination.toCloudWatchLogs(flowLogGroup),
        trafficType: ec2.FlowLogTrafficType.REJECT,
      });
    }

    // Free gateway endpoint so S3 traffic never needs the internet.
    this.vpc.addGatewayEndpoint('S3Endpoint', { service: ec2.GatewayVpcEndpointAwsService.S3 });

    const endpointSubnets: ec2.SubnetSelection =
      config.network.interfaceEndpointAzs === 1
        ? { subnets: [this.vpc.isolatedSubnets[0]!] }
        : { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };

    const endpointSg = new ec2.SecurityGroup(this, 'EndpointSg', {
      vpc: this.vpc,
      description: 'Interface VPC endpoints: HTTPS from inside the VPC only',
      allowAllOutbound: false,
    });
    endpointSg.addIngressRule(ec2.Peer.ipv4(this.vpc.vpcCidrBlock), ec2.Port.tcp(443), 'HTTPS from VPC');

    // Secrets Manager: Lambdas read the DB secret (and, for execution only, bookmaker secrets).
    this.vpc.addInterfaceEndpoint('SecretsManagerEndpoint', {
      service: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      subnets: endpointSubnets,
      securityGroups: [endpointSg],
      privateDnsEnabled: true,
    });
    // SQS: the API Lambda puts accepted bets on the execution queue.
    this.vpc.addInterfaceEndpoint('SqsEndpoint', {
      service: ec2.InterfaceVpcEndpointAwsService.SQS,
      subnets: endpointSubnets,
      securityGroups: [endpointSg],
      privateDnsEnabled: true,
    });

    this.apiLambdaSg = new ec2.SecurityGroup(this, 'ApiLambdaSg', {
      vpc: this.vpc,
      description: 'Dashboard API Lambda',
      allowAllOutbound: true,
    });
    this.executionLambdaSg = new ec2.SecurityGroup(this, 'ExecutionLambdaSg', {
      vpc: this.vpc,
      description: 'Bet execution Lambda (isolated role)',
      allowAllOutbound: true,
    });
    this.workerLambdaSg = new ec2.SecurityGroup(this, 'WorkerLambdaSg', {
      vpc: this.vpc,
      description: 'Ingestion worker Lambdas (Stage 2)',
      allowAllOutbound: true,
    });
  }
}
