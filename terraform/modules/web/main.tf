locals {
  name           = "bet-ai-${var.stage}"
  has_custom     = var.custom_domain_name != ""
  api_origin     = var.api_connect_origin != "" ? var.api_connect_origin : "https://*.execute-api.${var.region}.amazonaws.com"
  cognito_hosted = "https://${var.cognito_domain_prefix}.auth.${var.region}.amazoncognito.com"
  cognito_idp    = "https://cognito-idp.${var.region}.amazonaws.com"

  csp = join("; ", [
    "default-src 'self'",
    "script-src 'self'",
    # React inline style attributes and the liquid-glass SVG filters need inline styles.
    "style-src 'self' 'unsafe-inline'",
    # data: and blob: for generated displacement maps and the user's own background image.
    "img-src 'self' data: blob:",
    "font-src 'self'",
    # api.github.com: the Get the app page reads which desktop downloads are published (a public,
    # read-only GitHub API call without credentials). The downloads themselves are plain links.
    "connect-src 'self' ${local.api_origin} ${local.cognito_hosted} ${local.cognito_idp} https://api.github.com",
    "form-action 'self' ${local.cognito_hosted}",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "upgrade-insecure-requests",
  ])
}

data "aws_caller_identity" "current" {}

# ---------- Private site bucket ----------
resource "aws_s3_bucket" "site" {
  bucket        = "${local.name}-web-${data.aws_caller_identity.current.account_id}"
  force_destroy = !var.protect_data
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket = aws_s3_bucket.site.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.site.arn, "${aws_s3_bucket.site.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "AllowCloudFrontRead"
        Effect    = "Allow"
        Principal = { Service = "cloudfront.amazonaws.com" }
        Action    = "s3:GetObject"
        Resource  = "${aws_s3_bucket.site.arn}/*"
        Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.this.arn } }
      },
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.site]
}

# ---------- CloudFront ----------
resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "${local.name}-site"
  description                       = "bet-ai ${var.stage} site bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_response_headers_policy" "security" {
  name    = "${local.name}-security-headers"
  comment = "bet-ai ${var.stage}: strict security headers"

  security_headers_config {
    content_security_policy {
      content_security_policy = local.csp
      override                = true
    }

    strict_transport_security {
      access_control_max_age_sec = 63072000
      include_subdomains         = true
      preload                    = true
      override                   = true
    }

    content_type_options {
      override = true
    }

    frame_options {
      frame_option = "DENY"
      override     = true
    }

    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }

    # Modern guidance (OWASP) is "X-XSS-Protection: 0"; the CSP above is the real protection.
    xss_protection {
      protection = false
      override   = true
    }
  }

  custom_headers_config {
    items {
      header   = "Permissions-Policy"
      value    = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
      override = true
    }

    items {
      header   = "Cross-Origin-Opener-Policy"
      value    = "same-origin"
      override = true
    }
  }
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

resource "aws_cloudfront_distribution" "this" {
  enabled             = true
  comment             = "bet-ai ${var.stage} web app"
  default_root_object = "index.html"
  http_version        = "http2and3"
  price_class         = "PriceClass_100"
  aliases             = local.has_custom ? [var.custom_domain_name] : []
  web_acl_id          = var.web_acl_arn != "" ? var.web_acl_arn : null

  origin {
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_id                = "site"
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  default_cache_behavior {
    target_origin_id           = "site"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id
    compress                   = true
  }

  # SPA fallback: unknown paths load the app, which then shows its own "page not found".
  custom_error_response {
    error_code            = 403
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 0
  }

  custom_error_response {
    error_code            = 404
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 0
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  # The default *.cloudfront.net certificate always allows TLS 1.0 for old clients (an AWS rule).
  # Only a custom certificate lets CloudFront enforce TLS 1.2 or newer.
  viewer_certificate {
    cloudfront_default_certificate = !local.has_custom
    acm_certificate_arn            = local.has_custom ? var.custom_certificate_arn : null
    ssl_support_method             = local.has_custom ? "sni-only" : null
    minimum_protocol_version       = local.has_custom ? "TLSv1.2_2021" : null
  }
}
