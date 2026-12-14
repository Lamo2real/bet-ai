output "bucket_name" {
  description = "Private site bucket name."
  value       = aws_s3_bucket.site.bucket
}

output "bucket_arn" {
  description = "Private site bucket ARN."
  value       = aws_s3_bucket.site.arn
}

output "distribution_id" {
  description = "CloudFront distribution id."
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_domain_name" {
  description = "CloudFront domain name."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "web_origin" {
  description = "HTTPS origin of the web app: the custom domain when set, otherwise the CloudFront domain."
  value       = local.has_custom ? "https://${var.custom_domain_name}" : "https://${aws_cloudfront_distribution.this.domain_name}"
}

output "web_acl_arn" {
  description = "WAF web ACL attached to the distribution, or null when there is none."
  value       = aws_cloudfront_distribution.this.web_acl_id
}
