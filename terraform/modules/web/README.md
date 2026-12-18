# web

Private S3 bucket behind CloudFront with Origin Access Control.

- Bucket: all public access blocked, SSE-S3, TLS-only policy, only the CloudFront distribution may read (`AWS:SourceArn` condition).
- Distribution: redirect to HTTPS, GET and HEAD only, compression, HTTP/2 and HTTP/3, price class 100.
- SPA fallback: 403 and 404 return `/index.html` with status 200.
- Security headers: CSP (`default-src 'self'`, scripts only from self, `connect-src` only self, the API origin, the Cognito domains and `https://api.github.com` for the Get the app page's download check), HSTS 2 years with preload, `nosniff`, frame deny, strict referrer policy, restrictive Permissions-Policy, COOP same-origin.
- WAF: optional `web_acl_arn` (a CLOUDFRONT scope web ACL in us-east-1, from the `waf` module) is set as the distribution's `web_acl_id`. Empty means no WAF. A regional ACL ARN is rejected.
- TLS: with the default `*.cloudfront.net` certificate AWS always allows older TLS versions. Setting `custom_domain_name` and `custom_certificate_arn` (ACM certificate in us-east-1) enforces `TLSv1.2_2021`.

The API origin in the CSP defaults to the regional `*.execute-api.<region>.amazonaws.com` wildcard because CloudFront must exist before the API (CORS and Cognito callbacks need its domain). After the first apply you may set `api_connect_origin` to the exact API URL (a second apply).

The SPA files are uploaded by the build pipeline (`aws s3 sync`), not by Terraform. `config.json` is written by the `api` module.
