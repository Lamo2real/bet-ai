import { Aws, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { Annotations } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import type { StageConfig } from './config.js';
import path from 'node:path';
import { DEFAULT_WEB_DIST_DIR, REPO_ROOT, hasIndexHtml } from './paths.js';

export interface WebStackProps extends StackProps {
  readonly config: StageConfig;
  /** Folder with the built SPA. Deployed only when it contains index.html. */
  readonly webDistDir?: string;
  /**
   * Optional custom domain. Needs an ACM certificate in us-east-1 (a CloudFront rule).
   * Only with a custom certificate can CloudFront enforce TLS 1.2 or newer.
   */
  readonly customDomain?: { readonly domainName: string; readonly certificateArn: string };
}

/**
 * Private S3 bucket behind CloudFront (Origin Access Control).
 * This stack deploys BEFORE Auth and Api so they can use the CloudFront origin for CORS and
 * Cognito callback URLs without circular references. Because of that, the CSP allows the API
 * by its regional execute-api wildcard and the Cognito hosted domain by its predictable name.
 */
function shownDir(dir: string): string {
  const rel = path.relative(REPO_ROOT, dir);
  return rel.startsWith('..') ? dir : rel.split(path.sep).join('/');
}

export class WebStack extends Stack {
  public readonly bucket: s3.Bucket;
  public readonly distribution: cloudfront.Distribution;
  /** https://<id>.cloudfront.net */
  public readonly webOrigin: string;

  constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);
    const { config } = props;
    const isProd = config.stage === 'prod';

    this.bucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !isProd,
    });

    const region = Aws.REGION;
    const apiOrigin = `https://*.execute-api.${region}.amazonaws.com`;
    const cognitoHosted = `https://${config.auth.domainPrefix}.auth.${region}.amazoncognito.com`;
    const cognitoIdp = `https://cognito-idp.${region}.amazonaws.com`;

    const csp = [
      "default-src 'self'",
      "script-src 'self'",
      // React inline style attributes and the liquid-glass SVG filters need inline styles.
      "style-src 'self' 'unsafe-inline'",
      // data: and blob: for generated displacement maps and the user's own background image.
      "img-src 'self' data: blob:",
      "font-src 'self'",
      `connect-src 'self' ${apiOrigin} ${cognitoHosted} ${cognitoIdp}`,
      `form-action 'self' ${cognitoHosted}`,
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
      'upgrade-insecure-requests',
    ].join('; ');

    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: `bet-ai ${config.stage}: strict security headers`,
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: csp, override: true },
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(730),
          includeSubdomains: true,
          preload: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        // Modern guidance (OWASP) is "X-XSS-Protection: 0"; the CSP above is the real protection.
        xssProtection: { protection: false, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()', override: true },
          { header: 'Cross-Origin-Opener-Policy', value: 'same-origin', override: true },
        ],
      },
    });

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: `bet-ai ${config.stage} web app`,
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        compress: true,
      },
      // SPA fallback: unknown paths load the app, which then shows its own "page not found".
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: Duration.seconds(0) },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: '/index.html', ttl: Duration.seconds(0) },
      ],
      ...(props.customDomain
        ? {
            domainNames: [props.customDomain.domainName],
            certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', props.customDomain.certificateArn),
            minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
          }
        : {}),
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
    });

    this.webOrigin = props.customDomain
      ? `https://${props.customDomain.domainName}`
      : `https://${this.distribution.distributionDomainName}`;

    new CfnOutput(this, 'WebUrl', { value: this.webOrigin, description: 'Open this address to use the app' });
    new CfnOutput(this, 'DistributionDomainName', { value: this.distribution.distributionDomainName });
    new CfnOutput(this, 'SiteBucketName', { value: this.bucket.bucketName });

    const distDir = props.webDistDir ?? DEFAULT_WEB_DIST_DIR;
    if (hasIndexHtml(distDir)) {
      new s3deploy.BucketDeployment(this, 'DeploySite', {
        sources: [s3deploy.Source.asset(distDir)],
        destinationBucket: this.bucket,
        distribution: this.distribution,
        distributionPaths: ['/*'],
        // config.json is written by the Api stack (it knows the API URL and Cognito ids).
        exclude: ['config.json'],
        prune: true,
        memoryLimit: 512,
      });
    } else {
      Annotations.of(this).addWarning(
        `Web build not found (${shownDir(distDir)}/index.html). The bucket and CloudFront are created empty. Run "npm run build -w @bet-ai/web" and deploy again.`,
      );
    }
  }
}
