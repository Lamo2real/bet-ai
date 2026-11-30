# network

VPC across 2 availability zones with private subnets only.

| Resource | Notes |
|---|---|
| VPC | `cidr` input, DNS support on. The default security group is emptied. |
| Isolated subnets | 2 (one per AZ), no route to the internet. The database always lives here. Lambdas live here too when `nat_gateway_count = 0`. |
| Public and private-with-egress subnets | Created only when `nat_gateway_count > 0` (internet gateway, NAT gateways, route tables). Lambdas then move to the egress subnets. |
| S3 gateway endpoint | Free. S3 traffic never uses the internet. |
| Interface endpoints | Only `sqs` and `secretsmanager` by default (`interface_endpoint_services`). Aurora IAM auth tokens are signed locally, so no RDS or STS endpoint is needed. |
| Security groups | `api`, `execution`, `worker` Lambda groups (egress only). One endpoint group (HTTPS from the VPC CIDR). The database group lives in the `database` module. |
| Flow logs | REJECT traffic to CloudWatch when `flow_logs_enabled` (prod). |

Dev uses `nat_gateway_count = 0`: Lambdas cannot reach the internet. Stage 2 ingestion and Stage 7 bookmaker calls need at least 1.

Outputs: `vpc_id`, `vpc_cidr`, `database_subnet_ids`, `lambda_subnet_ids`, `lambda_security_group_ids`, `interface_endpoint_ids`.
