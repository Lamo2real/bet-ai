#!/usr/bin/env node
/**
 * bet-ai CDK entry point.
 *   npx cdk synth -c stage=dev            (no AWS credentials needed)
 *   npx cdk deploy --all -c stage=dev     (needs credentials, see docs/DEPLOYMENT.md)
 * Optional context: alarmEmail, cognitoDomainPrefix, monthlyBudgetUsd, natGateways,
 *   webDomainName + webCertificateArn (custom domain, ACM certificate in us-east-1).
 */
import { App } from 'aws-cdk-lib';
import { addBetAiStacks } from '../lib/bet-ai-app.js';

const app = new App();
addBetAiStacks(app);
app.synth();
