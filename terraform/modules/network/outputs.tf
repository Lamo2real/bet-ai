output "vpc_id" {
  description = "VPC id."
  value       = aws_vpc.this.id
}

output "vpc_cidr" {
  description = "VPC CIDR block."
  value       = aws_vpc.this.cidr_block
}

output "database_subnet_ids" {
  description = "Isolated subnets (the database always lives here)."
  value       = [for az in local.azs : aws_subnet.isolated[az].id]
}

output "lambda_subnet_ids" {
  description = "Subnets for Lambdas: private-with-egress when NAT exists, otherwise the isolated subnets."
  value       = local.has_nat ? [for az in local.azs : aws_subnet.egress[az].id] : [for az in local.azs : aws_subnet.isolated[az].id]
}

output "lambda_security_group_ids" {
  description = "Lambda security groups keyed by role: api, execution, worker."
  value       = { for k, sg in aws_security_group.lambda : k => sg.id }
}

output "interface_endpoint_ids" {
  description = "Interface endpoint ids keyed by service."
  value       = { for k, ep in aws_vpc_endpoint.interface : k => ep.id }
}

output "nat_gateway_ids" {
  description = "NAT gateway ids (empty when nat_gateway_count is 0)."
  value       = aws_nat_gateway.this[*].id
}
