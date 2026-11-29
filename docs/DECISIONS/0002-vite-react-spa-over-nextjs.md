# ADR 0002: Vite + React single-page app instead of Next.js

- Status: Accepted
- Date: 2026-11-29

## Context

The brief proposes Next.js on AWS Amplify as a starting point and asks for trade-offs to be documented. bet-ai is a private dashboard behind a sign-in. Nothing needs to be indexed by search engines, there are no public pages, and every screen shows per-user data fetched after authentication.

## Decision

Build the web app as a React 19 single-page app with Vite, React Router and TanStack Query. Host the static build on S3 behind CloudFront (origin access control). All data comes from the Fastify API.

## Alternatives

- **Next.js on Amplify Hosting:** server-side rendering and SEO bring no value to an authenticated private dashboard, while adding a Node server runtime, more cost, more attack surface and more moving parts.
- **Next.js static export:** possible, but most Next.js features would go unused and its conventions add complexity without benefit.
- **Remix or other SSR frameworks:** same reasoning as Next.js.

## Consequences

- Hosting is cheap and simple: static files on S3 plus CloudFront, no server to patch.
- Fast local development with Vite; Playwright and vitest work directly.
- First paint depends on JavaScript; mitigated by route-level code splitting and a 250 KB initial bundle budget (PRD NFR-22).
- No server secrets can ever be bundled by accident because there is no server-side rendering layer; only `VITE_` variables reach the browser and none may hold secrets.
