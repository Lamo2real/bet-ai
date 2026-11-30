data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  name      = "bet-ai-${var.stage}"
  azs       = slice(data.aws_availability_zones.available.names, 0, 2)
  has_nat   = var.nat_gateway_count > 0
  nat_count = var.nat_gateway_count
  ep_az_idx = range(var.interface_endpoint_az_count)
  # /24 slices: isolated 0-1, public 2-3, private with egress 4-5.
  isolated = { for i, az in local.azs : az => cidrsubnet(var.cidr, 8, i) }
  public   = { for i, az in local.azs : az => cidrsubnet(var.cidr, 8, i + 2) }
  egress   = { for i, az in local.azs : az => cidrsubnet(var.cidr, 8, i + 4) }
}

resource "aws_vpc" "this" {
  cidr_block           = var.cidr
  enable_dns_hostnames = true
  enable_dns_support   = true

  tags = { Name = local.name }
}

# The default security group is emptied so nothing can use it by accident.
resource "aws_default_security_group" "this" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "${local.name}-default-deny" }
}

# ---------- Isolated subnets: database and (without NAT) Lambdas. No route to the internet. ----------
resource "aws_subnet" "isolated" {
  for_each = local.isolated

  vpc_id                  = aws_vpc.this.id
  availability_zone       = each.key
  cidr_block              = each.value
  map_public_ip_on_launch = false

  tags = { Name = "${local.name}-isolated-${each.key}", tier = "isolated" }
}

resource "aws_route_table" "isolated" {
  vpc_id = aws_vpc.this.id

  tags = { Name = "${local.name}-isolated" }
}

resource "aws_route_table_association" "isolated" {
  for_each = aws_subnet.isolated

  subnet_id      = each.value.id
  route_table_id = aws_route_table.isolated.id
}

# Free gateway endpoint so S3 traffic never needs the internet.
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.this.id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids = concat(
    [aws_route_table.isolated.id],
    [for rt in aws_route_table.egress : rt.id],
  )

  tags = { Name = "${local.name}-s3" }
}

# ---------- Public and egress tiers exist only when NAT is on ----------
resource "aws_internet_gateway" "this" {
  count = local.has_nat ? 1 : 0

  vpc_id = aws_vpc.this.id

  tags = { Name = local.name }
}

resource "aws_subnet" "public" {
  for_each = local.has_nat ? local.public : {}

  vpc_id                  = aws_vpc.this.id
  availability_zone       = each.key
  cidr_block              = each.value
  map_public_ip_on_launch = false

  tags = { Name = "${local.name}-public-${each.key}", tier = "public" }
}

resource "aws_route_table" "public" {
  count = local.has_nat ? 1 : 0

  vpc_id = aws_vpc.this.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.this[0].id
  }

  tags = { Name = "${local.name}-public" }
}

resource "aws_route_table_association" "public" {
  for_each = aws_subnet.public

  subnet_id      = each.value.id
  route_table_id = aws_route_table.public[0].id
}

resource "aws_eip" "nat" {
  count = local.nat_count

  domain = "vpc"

  tags = { Name = "${local.name}-nat-${count.index}" }
}

resource "aws_nat_gateway" "this" {
  count = local.nat_count

  allocation_id = aws_eip.nat[count.index].id
  subnet_id     = aws_subnet.public[local.azs[count.index]].id

  tags = { Name = "${local.name}-${count.index}" }

  depends_on = [aws_internet_gateway.this]
}

resource "aws_subnet" "egress" {
  for_each = local.has_nat ? local.egress : {}

  vpc_id                  = aws_vpc.this.id
  availability_zone       = each.key
  cidr_block              = each.value
  map_public_ip_on_launch = false

  tags = { Name = "${local.name}-egress-${each.key}", tier = "private-with-egress" }
}

resource "aws_route_table" "egress" {
  for_each = aws_subnet.egress

  vpc_id = aws_vpc.this.id

  route {
    cidr_block = "0.0.0.0/0"
    # With one NAT gateway both AZs share it. With two, each AZ uses its own.
    nat_gateway_id = aws_nat_gateway.this[min(index(local.azs, each.key), local.nat_count - 1)].id
  }

  tags = { Name = "${local.name}-egress-${each.key}" }
}

resource "aws_route_table_association" "egress" {
  for_each = aws_subnet.egress

  subnet_id      = each.value.id
  route_table_id = aws_route_table.egress[each.key].id
}

# ---------- Flow logs (rejected traffic only) ----------
resource "aws_cloudwatch_log_group" "flow" {
  count = var.flow_logs_enabled ? 1 : 0

  name              = "/bet-ai/${var.stage}/vpc-flow-logs"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "flow" {
  count = var.flow_logs_enabled ? 1 : 0

  name = "${local.name}-vpc-flow-logs"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "vpc-flow-logs.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "flow" {
  count = var.flow_logs_enabled ? 1 : 0

  name = "write-flow-logs"
  role = aws_iam_role.flow[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
      Resource = "${aws_cloudwatch_log_group.flow[0].arn}:*"
    }]
  })
}

resource "aws_flow_log" "this" {
  count = var.flow_logs_enabled ? 1 : 0

  vpc_id               = aws_vpc.this.id
  traffic_type         = "REJECT"
  log_destination_type = "cloud-watch-logs"
  log_destination      = aws_cloudwatch_log_group.flow[0].arn
  iam_role_arn         = aws_iam_role.flow[0].arn
}

# ---------- Security groups ----------
resource "aws_security_group" "endpoints" {
  name        = "${local.name}-endpoints"
  description = "Interface VPC endpoints: HTTPS from inside the VPC only"
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${local.name}-endpoints" }
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_https" {
  security_group_id = aws_security_group.endpoints.id
  description       = "HTTPS from VPC"
  cidr_ipv4         = var.cidr
  from_port         = 443
  to_port           = 443
  ip_protocol       = "tcp"
}

locals {
  lambda_sgs = {
    api       = "Dashboard API Lambda"
    execution = "Bet execution Lambda (isolated role)"
    worker    = "Ingestion worker Lambdas (Stage 2)"
  }
}

resource "aws_security_group" "lambda" {
  for_each = local.lambda_sgs

  name        = "${local.name}-${each.key}-lambda"
  description = each.value
  vpc_id      = aws_vpc.this.id

  tags = { Name = "${local.name}-${each.key}-lambda" }
}

resource "aws_vpc_security_group_egress_rule" "lambda_all" {
  for_each = aws_security_group.lambda

  security_group_id = each.value.id
  description       = "Outbound: VPC endpoints, the database and (only when NAT exists) the internet"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

# ---------- Interface endpoints (only where required) ----------
resource "aws_vpc_endpoint" "interface" {
  for_each = toset(var.interface_endpoint_services)

  vpc_id              = aws_vpc.this.id
  service_name        = "com.amazonaws.${var.region}.${each.key}"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  security_group_ids  = [aws_security_group.endpoints.id]
  subnet_ids          = [for i in local.ep_az_idx : aws_subnet.isolated[local.azs[i]].id]

  tags = { Name = "${local.name}-${each.key}" }
}
