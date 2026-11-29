# Provider Capability Matrix

Verified on 2026-11-29

## Purpose

This document records what each candidate bookmaker, prediction market, football data provider and odds feed actually offers through official, documented channels. It feeds two decisions in the roadmap: which licensed football data and odds feeds replace the DEMO data (Stage 2), and which bookmaker adapter, if any, can back LIVE mode (Stage 7, see `docs/ARCHITECTURE.md`). Every claim below was checked against official documentation where it could be reached. Anything that could not be confirmed from a primary source is marked UNVERIFIED. Nothing here is legal advice, and no provider should be contracted, funded or used for real-money betting without the human approvals listed at the end.

## Legend

| Marker | Meaning |
| --- | --- |
| Supported | Documented in an official source that was read on or before 2026-11-29 |
| Not supported | Officially absent, or the provider states it does not offer it |
| Partner-only | Available only through a sales contract, application or B2B agreement |
| UNVERIFIED | Claimed by a snippet, third party or marketing page, or the official page could not be read |

## 1. Bookmakers and prediction markets: summary

| Provider | Odds feed | Player props | Balance | Bet history | Bet placement | Status reconciliation | Currencies/crypto | Auth | Rate limits | Sandbox | Access requirements | Docs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cloudbet | Supported (Feed API v2, REST, JSON or protobuf; no streaming documented) | Partial: soccer anytime and last goalscorer only | Supported (Account API v1) | Supported (GET /pub/v4/bets) | Supported (Trading API v4, straight and multiple) | Supported (referenceId lookup, betId persisted) | Crypto only (BTC, ETH, USDC, USDT and more; PLAY_EUR test) | Long-lived JWT in X-API-Key | Trading 2 RPS; Feed and Account UNVERIFIED | No separate host; PLAY_EUR test funds via support | Player account, about 10 EUR balance, geo restrictions, KYC at USD 2,200 deposits | [cloudbet.com/api](https://www.cloudbet.com/api/) |
| Polymarket International | Supported (Gamma, CLOB, Data API, Sports WebSocket; free, no key) | Supported, very thin liquidity | Supported (CLOB balance allowance, positions) | Supported (Data API, CLOB ledger) | Supported by API, but NOT USABLE for this app | Partial (UMA resolution; markets can stay active after full time) | Crypto only (pUSD on Polygon, gas in POL) | L1 EIP-712 plus L2 HMAC headers; reads need no key | Per IP, documented in detail | NEX Sandbox, by request (Polygon Amoy) | Wallet, approvals, location not blocked or close-only (US and UK close-only) | [docs.polymarket.com](https://docs.polymarket.com/llms.txt) |
| Polymarket US | Supported (public gateway, market WebSocket) | UNVERIFIED | Partial (private WebSocket) | UNVERIFIED | Supported by API, but NOT USABLE for this app | UNVERIFIED | UNVERIFIED | keyId and secretKey | UNVERIFIED | UNVERIFIED | UNVERIFIED (CFTC-regulated, US platform) | [docs.polymarket.us](https://docs.polymarket.us/) |
| Betfair Exchange | Supported (listMarketBook polling; Stream API on application) | UNVERIFIED (soccer player markets not confirmed) | UNVERIFIED in detail (Accounts API exists) | Supported (listClearedOrders) | Supported (placeOrders) | Supported (listCurrentOrders, listClearedOrders) | UNVERIFIED (no crypto documented) | Session token plus X-Application key | 200 weight points per request | Free delayed key (1 to 180 s delay) | Full KYC, GBP 499 live key fee, personal use only | [developer.betfair.com](https://developer.betfair.com/) |
| Stake | Not supported (no official API) | Not supported | Not supported | Not supported | Not supported | Not supported | Crypto-first site; no API | None official | UNVERIFIED | None for sportsbook | Terms ban automation, US and UK prohibited | [Terms](https://stake.com/policies/terms) |
| Sportsbet.io | Not supported (no official API) | Not supported | Not supported | Not supported | Not supported | Not supported | Crypto and fiat on site; no API | None | UNVERIFIED | None | Terms ban automation; operating status UNVERIFIED | [Terms PDF](https://s3.us-east-1.amazonaws.com/cdn.coingaming.io/SB_TC_en.pdf) |

## 2. Football data providers

| Provider | Lineups | Formations | Position granularity | Player stats | Live latency | History | Pricing | License |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Sportmonks Football API v3 | Supported: official lineups about 1 hour before kickoff, refreshed every 5 minutes in the final hour; Premium Expected Lineups add-on | Supported: formation_field (for example "2:2") and formation_position slot | Detailed position (Goalkeeper, Right-back, Central Midfield, Attacker) | Supported per fixture via include=lineups.details on all base plans; player xG is an add-on | Goals typically within 10 seconds | Three most recent seasons by default; older seasons from EUR 29 one-time | Free plan (2 leagues); Starter EUR 29, Growth EUR 99, Pro EUR 249 per month; Enterprise custom | ToS Art. 6.3 says personal and non-commercial use only; Art. 6.2 bans redistribution including via MCP servers; needs written clarification |
| API-Football (api-sports.io) | UNVERIFIED (docs return 403) | UNVERIFIED | UNVERIFIED (grid "X:Y" positions per an old news post) | UNVERIFIED (/fixtures/players) | UNVERIFIED | UNVERIFIED | UNVERIFIED (snippets: Free 100/day; RapidAPI Pro $19, Ultra $29, Mega $39 per month) | UNVERIFIED (snippet suggests extra rights-holder licenses for betting use) |
| football-data.org v4 | Supported from Free + Deep Data (EUR 29) | Supported (per team) | Text position, no grid | Not supported per player (team stats add-on only) | UNVERIFIED (free tier delayed) | Up to 10 seasons (ML Pack Light) | Free to EUR 199 per month; Odds and Statistic add-ons EUR 15 each | UNVERIFIED (attribution required per snippet) |
| Stats Perform / Opta | Supported (MA1 feed, lineUp) | Supported (formationUsed, formationPlace) | Detailed (position, positionSide, subPosition) | UNVERIFIED | RunningBall under 1 second (vendor claim) | UNVERIFIED | Partner-only (no public pricing) | Partner-only; Football DataCo licence needed for betting use of official data |
| StatsBomb (Hudl) | Open data: historical lineups; commercial UNVERIFIED | UNVERIFIED for commercial API | UNVERIFIED for commercial API | Open data: historical event level | Open data: none; commercial live latency not published | Open data: selected historical competitions | Open data free; commercial Partner-only | Open data is research only, no commercial use or redistribution |

## 3. Odds feeds

| Provider | Soccer player props | History snapshots | Latency | Pricing |
| --- | --- | --- | --- | --- |
| The Odds API | Supported for EPL, Ligue 1, Bundesliga, Serie A, La Liga, MLS: anytime, first and last goalscorer, assists, shots, shots on target, cards. US bookmakers only | Paid plans: player props since 2023-05-03 at 5 minute snapshots | Player props refresh every 60 s pre-match and in-play; polling only | Free 500 credits; $30, $59, $119, $249 per month |
| Sportmonks odds add-ons | Supported: broadest list (goalscorers, assists, shots, shots on target, tackles, passes, fouls, cards); availability varies by bookmaker and fixture | Shallow: Premium kept until 7 days after kickoff; Standard latest value only (UNVERIFIED) | Standard pre-match 1 to 10 min; Premium about 1 min; in-play 2 to 10 s (typical, not guaranteed) | Odds and Predictions bundle about EUR 15 per month (price labels inconsistent); Premium Odds Feed from EUR 129 per month; plus a base plan |
| OpticOdds | UNVERIFIED market list (marketing claims top-league props) | Rolling 2 months via API; longer history via sales UNVERIFIED | SSE streaming; under 800 ms is a vendor claim | Partner-only (no public pricing; free trial terms UNVERIFIED) |
| OddsJam API | UNVERIFIED (reportedly delivered through OpticOdds) | UNVERIFIED | UNVERIFIED | UNVERIFIED |
| API-Football odds | UNVERIFIED | UNVERIFIED (snippet: 7 days) | UNVERIFIED (snippets: live odds every 5 s, pre-match every 3 hours) | UNVERIFIED |
| Betfair Exchange | UNVERIFIED | Historical data for purchase; prices UNVERIFIED | Delayed key 1 to 180 s; live key real time; Stream API on application | Delayed key free; live key GBP 499 activation |
| Polymarket International (reference prices) | Supported, very thin liquidity | Supported (/prices-history) | Sports WebSocket documented; latency UNVERIFIED | Free to read |

## 4. Provider details

### 4.1 Cloudbet (Feed API v2, Trading API v4, Account API v1)

**Capabilities**

* Bet placement: Trading API v4.0.0 at `https://sports-api.cloudbet.com` exposes exactly three paths: `POST /pub/v4/bets/place/straight`, `POST /pub/v4/bets/place/multiple` and `GET /pub/v4/bets`. Required request fields: referenceId, currency, stake, acceptPartialStake, priceChange (NONE, BETTER or SLIPPAGE_TOLERANCE with slippageToleranceRatio). Selections need eventId, marketUrl (for example `soccer.match_odds/home`) and price. Stake is a decimal string with at most 16 integer and 8 fractional digits.
* Bet states: PENDING_ACCEPTANCE, ACCEPTED, REJECTED, COMPLETED, CANCELLED. Rejection codes include INSUFFICIENT_FUNDS, PRICE_ABOVE_MARKET, STAKE_ABOVE_MAX, STAKE_BELOW_MIN, LIABILITY_LIMIT_EXCEEDED, MARKET_SUSPENDED, RESTRICTED, VERIFICATION_REQUIRED, DUPLICATE_REQUEST. Rejections may carry reofferStake, reofferMaxStake and reofferPrice.
* Idempotency and reconciliation: submitting the same referenceId twice returns 400. After a network failure, look the bet up by referenceId. Reference IDs are guaranteed only for one day, so the adapter must persist betId. betIds (max 20) and referenceIds are mutually exclusive filters.
* Bet history: `GET /pub/v4/bets` covers straight, multiple and cashout bets, filters by isSettled and from/to (default 90 days back).
* Cashout: cashout bets appear in history, but there is no cashout placement path in the v4 spec (UNVERIFIED via API).
* Settlement outcomes beyond state COMPLETED (WIN, LOSS, PUSH, HALF_*) come from the older v3 package and are UNVERIFIED for v4.
* Odds feed: Feed API v2 (`/v2/odds/sports`, `/competitions/{key}`, `/events`, `/events/{id}`, `/fixtures`, `POST /v2/odds/lines`). Max 7 market keys per sport per request, limit max 1000. The Affiliate key may serve data up to 1 minute stale; the Trading key gives real-time data. No WebSocket or streaming is documented.
* Player props: the official markets list (gist linked from the Trading spec, updated 2026-09-14) has only `soccer.anytime_goalscorer` and `soccer.last_goalscorer` among about 50 soccer market keys. The `players=true` feed parameter exists but its content is UNVERIFIED.
* Balance: `GET /v1/account/currencies` and `GET /v1/account/currencies/{currency}/balance`.
* Auth: one long-lived JWT API key in `X-API-Key`. Trading key from My account > API. The wiki warns of an undescribed penalty for rotating keys too often.
* Rate limits: 2 requests per second shared across place, status and history, with X-RateLimit-Limit and X-RateLimit-Remaining headers and HTTP 429. X-RateLimit-Reset is not in the current spec (UNVERIFIED). Feed and Account limits are UNVERIFIED.
* Sandbox: none. Test funds (PLAY_EUR) are enabled by customer support on a production account, then self-service.
* Pricing: no API fee published (UNVERIFIED that none exists). Terms allow a handling charge of up to 5% on deposits and withdrawals and USD 5 per month after 12 months of inactivity.

**Terms and eligibility**

* API requests from the US and its territories, the UK, Curaçao, China, Macau, Hong Kong SAR, Singapore and others return 403, and the user must not be physically located there. Terms 7.1.3 also lists Germany, France and certain Ukrainian regions; the rest of the list must be checked on the live Terms page.
* KYC is required once cumulative deposits reach USD 2,200 (21.1.5). One account per customer, IP, household or phone (7.1.12).
* Clause 5.6 restricts automated systems but explicitly does not apply to use of the API page. A rejection rate above about 80% of the last 100 bets is treated as abusive. Clause 16.1 bans any other automated software, with voided bets and a permanent block (16.2). Non-API automation and scraping are prohibited.
* Clause 15.5: domestic and private use only. Bonus and loyalty are not available to API users.
* Licensee Halcyon Super Holdings B.V., Curaçao Gaming Authority licence OGL/2024/328/0599.
* Terms content was read through a fetch summary. Re-read the live Terms before any compliance decision.

**Docs:** [API home](https://www.cloudbet.com/api/), [Trading v4 spec](https://www.cloudbet.com/api/openapi-trading-v2.yaml), [Feed spec](https://www.cloudbet.com/api/swagger.yaml), [Account spec](https://www.cloudbet.com/api/swagger-account.yaml), [Deprecated v3](https://www.cloudbet.com/api/swagger-trading.yaml), [Wiki](https://cloudbet.github.io/wiki/en/docs/sports/api/_print), [Markets gist](https://gist.github.com/kgravenreuth/6703e1e213aecac4d5728f2f699d34e7), [GitHub docs](https://github.com/Cloudbet/docs), [Terms](https://www.cloudbet.com/en/help/terms), [API key page](https://www.cloudbet.com/en/player/api), [Affiliate token](https://affiliates.cloudbet.com/affiliate_api_token), [Postman](https://www.postman.com/cloudbet/workspace/cloudbet-api/overview)

### 4.2 Polymarket International (Gamma, CLOB, Data API)

**Capabilities**

* Market data (free, no key): Gamma `https://gamma-api.polymarket.com` (/events, /markets, /tags, /public-search, /sports/market-types), CLOB `https://clob.polymarket.com` (/book, /books, /price, /midpoint, /prices-history), Data API `https://data-api.polymarket.com` (v1 and v2), Sports WebSocket spec at `asyncapi-sports.json`.
* Prices: shares trade between $0.00 and $1.00, price equals implied probability, decimal odds equal 1 / price (use the best ask for a tradeable price). The displayed price is the midpoint, or the last trade when the spread exceeds $0.10. Winners redeem at $1.00, unknown or 50-50 at $0.50.
* Soccer player market types (live on 2026-11-29): anytime goalscorer, player goals, assists, goals plus assists, shots, shots on target, goalkeeper saves, starting eleven. Player IDs are in `eventMetadata.preListedPlayers` and as the numeric slug suffix; fall back to name matching.
* Liquidity snapshot of 12 anytime-goalscorer markets: volume about $2.5 to $578 (missing on half), liquidity about $77 to $1,402, bestBid missing on 11 of 12, one 0.5/0.5 placeholder, and markets still active after the game ended.
* Bet placement: supported by the API through EIP-712 signed orders (GTC, GTD, FOK, FAK, post-only) with pUSD collateral on Polygon and several on-chain approvals. This is real-money on-chain trading and is NOT USABLE for this app.
* Fees: taker fee = C x feeRate x p x (1 - p); sports taker rate 0.05, makers pay nothing.
* Rate limits: per IP via Cloudflare, throttled rather than rejected. Examples: Gamma /markets 300 per 10 s, /events 500 per 10 s, CLOB /book 1,500 per 10 s. Per-signer trading tiers exist; live enforcement date UNVERIFIED.
* Resolution: UMA Optimistic Oracle, about 2 hours undisputed, 4 to 6 days disputed.
* Sandbox: NEX Sandbox on Polygon Amoy, by request only.
* UNVERIFIED: spread, last trade and fee-rate endpoint paths; balance allowance schemas; the exact CLOB rejection wording for missing approvals.

**Terms and eligibility**

* Fully blocked: Iran, Syria, Cuba, North Korea, Crimea, Donetsk, Luhansk. Close-only on site and API: includes US, UK, France, Germany, Italy, Belgium, Poland, Australia, Singapore, Taiwan, Thailand, several Canadian provinces and others. Close-only on the website only (API not restricted): Ireland, Japan, Netherlands, South Korea, Malta (sports).
* ToS (effective 2026-08-11): minimum age 18 (4.1), Restricted Persons including US and UK may not trade (1), VPN circumvention banned (1, 4.1, 4.2), scraping banned and market data distributors need written agreement (4.2), personal non-sublicensable licence only (5.1).
* Whether showing Polymarket prices in a commercial third-party app is permitted is UNVERIFIED and needs counsel.

**Docs:** [llms.txt](https://docs.polymarket.com/llms.txt), [Rate limits](https://docs.polymarket.com/api-reference/rate-limits.md), [Trading rate limits](https://docs.polymarket.com/api-reference/trading-rate-limits.md), [Prices and orderbook](https://docs.polymarket.com/concepts/prices-orderbook.md), [Resolution](https://docs.polymarket.com/concepts/resolution.md), [Fees](https://docs.polymarket.com/trading/fees.md), [Wallets and auth](https://docs.polymarket.com/trading/wallets-auth.md), [Place orders](https://docs.polymarket.com/trading/place-orders.md), [Geoblock](https://docs.polymarket.com/api-reference/geoblock.md), [NEX](https://docs.polymarket.com/nex/overview.md), [Market details](https://docs.polymarket.com/market-data/market-details.md), [Sports WebSocket](https://docs.polymarket.com/asyncapi-sports.json), [Market types](https://gamma-api.polymarket.com/sports/market-types), [ToS](https://polymarket.com/tos)

### 4.3 Polymarket US

* Separate CFTC-regulated platform. Authenticated API at `https://api.polymarket.us` with keyId and secretKey; public data at `https://gateway.polymarket.us` with no key; WebSockets for markets and private orders, positions and balances. Official Python and TypeScript SDKs.
* Rate limits, KYC, eligibility, sandbox and player props: UNVERIFIED. Confidence LOW to MEDIUM.
* Order placement is documented but must not be automated by this app.

**Docs:** [Home](https://docs.polymarket.us/), [API reference](https://docs.polymarket.us/api-reference/introduction)

### 4.4 Stake (stake.com)

* No official public or partner sportsbook API, developer portal or key program. Stake Engine is official but is a casino RGS and math SDK with no sportsbook access.
* The community StakeAPI wrapper calls the internal GraphQL endpoint with a session token that reportedly allows withdrawals. It is unofficial and breaches the Terms. Do not use it.
* Third-party vendors sell Stake odds they collect themselves; provenance and legality UNVERIFIED.
* Terms (read 2026-11-29): 2.2 Terms cover website APIs; 5.1(g) and 5.1(y) ban automated and software-assisted play; 17.3 bans automated analysis or capture of site information; 17.4(c) bans robots; 17.4(e) bans source discovery; 4.22 termination without notice; 4.9 funds retention in multiple-account cases; 14.3 US, UK and other Prohibited Jurisdictions barred, including physical presence; 14.4 VPN use is a breach; 4.8 and 8.12 KYC at Stake's discretion.

**Docs:** [Terms](https://stake.com/policies/terms), [Stake Engine API](https://stakeengine.github.io/docs/docs/api), [Stake Engine RGS](https://stakeengine.github.io/math-sdk/rgs_docs/RGS), [Unofficial wrapper FAQ](https://chipadevteam.github.io/StakeAPI/resources/faq), [Unofficial wrapper client](https://chipadevteam.github.io/StakeAPI/api-reference/client), [Vendor: SportsGameOdds](https://sportsgameodds.com/bookmakers/stake-odds-api), [Vendor: OddsPapi](https://oddspapi.io/sportsbooks/stake)

### 4.5 Sportsbet.io

* No official public or partner API for odds, balance, history or placement. Inbound supply deals only (OpticOdds via TradeArt, Oddin.gg for esports).
* Operating status UNVERIFIED: trade press reports a 2025 shutdown decision by Yolo Group and stalled sale talks with Betsson in 2026. The site returns 403 to automated fetches.
* Terms PDF (read 2026-11-29): operated by EZ Spins Ltd. under an Anjouan licence; 2.1.5 and 2.1.13 personal and recreational use only; 2.1.19 detection of automated play; 20.1(IV) suspension, cancelled bets and confiscation of funds for robots, spiders, software or AI systems; 2.1.18 one account per person; extra checks for withdrawals over USD 10,000.

**Docs:** [Terms PDF](https://s3.us-east-1.amazonaws.com/cdn.coingaming.io/SB_TC_en.pdf), [Terms page](https://sportsbet.io/terms-and-conditions), [Oddin.gg deal](https://igamingbusiness.com/company-news/yolo-group-chooses-oddin-ggs-iframe-solution/), [Affiliate listing](https://www.affpaying.com/sportsbetioaffiliates), [SBC News](https://sbcnews.co.uk/sportsbook/2026/02/03/tim-heath-betsson-sportsbet-io/), [The Straight](https://thestraight.com.au/a-crazy-ride-to-the-moon-yolo-bids-farewell-to-the-grey-market-and-aims-to-take-crypto-betting-into-the-regulated-market)

### 4.6 Betfair Exchange API

* Betting API (JSON-RPC and REST, all POST): placeOrders, cancelOrders, listCurrentOrders, listClearedOrders, listMarketCatalogue, listMarketBook. Real-money betting needs an activated Live Application Key.
* Delayed key is free (1 to 180 s delay). Live key costs a GBP 499 activation fee and the account must be funded to cover it. Stream API and commercial licences are on application.
* Request weighting: 200 points per request, otherwise TOO_MUCH_DATA (not re-fetched this pass).
* Soccer player market types and their liquidity are UNVERIFIED; confirm with listMarketTypes or listMarketCatalogue for eventTypeId 1. The claim that the delayed key returns no matched volume is UNVERIFIED.
* Terms: account must be fully KYC verified; app keys are for personal betting only; any commercial use needs Betfair approval and unauthorised commercial use is blocked. No official restricted-country list was reached (US exclusion UNVERIFIED).

**Docs:** [Developer home](https://developer.betfair.com/), [Application Keys](https://betfair-developer-docs.atlassian.net/wiki/spaces/1smk3cen4v3lu3yomq5qye0ni/pages/2687105/Application+Keys), [Betting API](https://betfair-developer-docs.atlassian.net/wiki/spaces/1smk3cen4v3lu3yomq5qye0ni/pages/2687158/Betting+API), [Request limits](https://betfair-developer-docs.atlassian.net/wiki/spaces/1smk3cen4v3lu3yomq5qye0ni/pages/2687478/Market+Data+Request+Limits), [Betting types](https://betfair-developer-docs.atlassian.net/wiki/spaces/1smk3cen4v3lu3yomq5qye0ni/pages/2687465/Betting+Type+Definitions), [Historic data](https://historicdata.betfair.com/), [Data scientists note](https://betfair-datascientists.github.io/api/apiappkey/)

### 4.7 Sportmonks Football API v3 (data and odds add-ons)

* Lineups about 1 hour before kickoff, updated every 5 minutes in the final hour (4 to 6 times a day earlier). type_id 11 starting XI, 12 bench. formation_field and formation_position, plus detailed positions.
* Expected lineups: the docs contradict each other on whether the predictedLineups include is free (UNVERIFIED). Premium Expected Lineups are human-curated, EUR 199 per month on Growth or higher, accuracy about 75% to 88% and explicitly not guaranteed.
* Player stats per fixture via include=lineups.details: shots 42, shots on target 86, passes 80, accurate passes 116, tackles 78, rating 118, minutes 119, xG 5304 (xG is an add-on). A missing stat key must not be read as zero.
* Odds: player markets include 64, 65, 66, 90, 92, 100, 267, 268, 287, 290, 331 to 340; standard in-play (bet365 only) covers 64, 66, 90 and 100. Which bookmakers carry each market per league is UNVERIFIED. Winning calculations exist only for non-player markets. Premium odds history kept until 7 days after kickoff.
* Plans: free plan (Danish Superliga, Scottish Premiership); Starter EUR 29, Growth EUR 99, Pro EUR 249 per month (cheaper yearly); Enterprise custom. Calls per entity per hour: 2,000, 2,500, 3,000, 5,000. 14-day trial charges the card unless cancelled. VAT treatment not stated.
* Terms: 5.3 data "as is"; 5.4 no reselling without consent; 5.6 multi-domain use needs consent; 6.2 no reproduction, distribution or storage, explicitly including MCP servers; 6.3 personal and non-commercial use only (conflicts with commercial plans); 6.4 covers logos, images and videos only; Dutch law (13.1).

**Docs:** [Pricing](https://www.sportmonks.com/football-api/plans-pricing/), [Lineups](https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/lineups-and-formations), [Premium expected lineups](https://docs.sportmonks.com/v3/endpoints-and-entities/endpoints/premium-expected-lineups), [Fixture statistics](https://docs.sportmonks.com/v3/tutorials-and-guides/tutorials/statistics/fixture-statistics), [Player stat types](https://docs.sportmonks.com/v3/definitions/types/statistics/player-statistics), [API FAQ](https://docs.sportmonks.com/v3/api-faq), [Odds markets](https://docs.sportmonks.com/football/tutorials-and-guides/tutorials/odds-and-predictions/markets), [Odds FAQ](https://docs.sportmonks.com/v3/faq/odds), [Premium odds feed](https://docs.sportmonks.com/football/endpoints-and-entities/endpoints/premium-odds-feed), [Terms](https://www.sportmonks.com/terms-of-service/)

### 4.8 API-Football (api-sports.io)

* Every official page (docs, pricing, terms, news) returned HTTP 403 to automated fetches on 2026-11-29. All capabilities are UNVERIFIED.
* Snippets of official docs mention /odds (fixtures 1 to 14 days ahead), /odds/live (every 5 s, no history), /odds/live/bets, lineups, player grid positions and /fixtures/players. Snippet pricing: Free 100 requests per day; RapidAPI Pro $19, Ultra $29, Mega $39 per month (marketplace prices may differ from direct prices).
* A snippet suggests betting, broadcasting and fantasy use may need extra rights-holder licences.
* To verify: read the docs in a browser, or call /status, /odds/bets and /fixtures/lineups with a free key.

**Docs:** [Docs v3](https://www.api-football.com/documentation-v3), [api-sports docs](https://api-sports.io/documentation/football/v3), [Pricing](https://www.api-football.com/pricing), [Terms](https://www.api-football.com/terms), [In-play odds](https://www.api-football.com/news/post/in-play-odds), [Endpoints](https://www.api-football.com/news/post/list-of-all-available-endpoints), [Grid positions](https://www.api-football.com/news/108/players-positions-on-the-grid), [Getting started](https://www.api-football.com/news/post/how-to-get-started-with-api-football-the-complete-beginners-guide), [RapidAPI pricing](https://rapidapi.com/api-sports/api/api-football/pricing)

### 4.9 football-data.org (API v4)

* Lineups, bench, formation and text positions from the Free + Deep Data plan (EUR 29) upward. Team-level statistics only (Statistic add-on EUR 15). Odds add-on (EUR 15) is pre-match 1X2 only. No per-player stats, no player props.
* Plans EUR 0 to EUR 199 per month; VAT may apply. Rate limits on the pricing page (Standard 60, Advanced 100, Pro 120 per minute) conflict with the policies page; treat as UNVERIFIED until confirmed.
* Licence terms UNVERIFIED (attribution required per snippet).

**Docs:** [Pricing](https://www.football-data.org/pricing), [Match resource](https://docs.football-data.org/general/v4/match.html), [Policies](https://docs.football-data.org/general/v4/policies.html), [Register](https://api.football-data.org/register)

### 4.10 Stats Perform / Opta

* MA1 feed: lineups with formationUsed, position, positionSide, subPosition, formationPlace, captain flag; polling about every 60 s near kickoff. RunningBall in-venue scouts deliver events in under one second (vendor claim).
* Predicted lineups (TM15), player match stats, odds, history and pricing: UNVERIFIED. Enterprise contract only.
* Football DataCo states betting and gaming companies need an IP licence for official data.

**Docs:** [MA1](https://developers.statsperform.com/feed-ma1-detailed-fixtures-results), [TM15](https://developers.statsperform.com/feed-tm15-team-player-predictions), [Low latency](https://developers.statsperform.com/low-latency-sports-data-for-in-play-markets), [Football DataCo](https://football-dataco.com/betting-data-licence-requirements)

### 4.11 StatsBomb (Hudl Statsbomb)

* Open data on GitHub: competitions, matches, events, lineups and 360 freeze-frames for selected historical matches. No live feed.
* Public Data User Agreement: no distribution to third parties (1.2.1), no commercial exploitation (1.2.2), logo required (1.4). Unsuitable for a commercial betting product.
* Commercial product (3,400+ events per match, 300+ competitions, live data) is contract only; latency, granularity and terms UNVERIFIED.

**Docs:** [Open data](https://github.com/statsbomb/open-data), [Licence](https://raw.githubusercontent.com/statsbomb/open-data/master/LICENSE.pdf), [Commercial](https://www.hudl.com/en_gb/products/statsbomb)

### 4.12 The Odds API

* Not a wagering operator and accepts no bets.
* Soccer player prop keys: player_goal_scorer_anytime, player_first_goal_scorer, player_last_goal_scorer, player_assists (and alternate), player_shots (and alternate), player_shots_on_target (and alternate), player_to_receive_card, player_to_receive_red_card. Leagues: EPL, Ligue 1, Bundesliga, Serie A, La Liga, MLS. US bookmakers only. Fetched one event at a time.
* Refresh: player props 60 s pre-match and in-play; featured markets 60 s and 40 s; intervals shorten in the six hours before kickoff. Polling only.
* History (paid plans): odds from 2020-06-06 (10 minute snapshots, 5 minutes from September 2022); player props from 2023-05-03 at 5 minute snapshots, 10 credits x markets x regions.
* Pricing: free 500 credits; $30 (20K), $59 (100K), $119 (5M), $249 (15M) per month. Quota headers x-requests-remaining, x-requests-used, x-requests-last. Per-second limit UNVERIFIED.
* Auth: apiKey query parameter or x-api-key header.
* Terms: no resale or redistribution as a standalone data product; commercial use allowed if the data is not the primary product; ML training permitted; key may be revoked on suspected violation.

**Docs:** [Betting markets](https://the-odds-api.com/sports-odds-data/betting-markets.html), [v4 guide](https://the-odds-api.com/liveapi/guides/v4/), [Update intervals](https://the-odds-api.com/sports-odds-data/update-intervals.html), [Home and pricing](https://the-odds-api.com/), [Terms](https://the-odds-api.com/terms-and-conditions.html)

### 4.13 OpticOdds and OddsJam

* OpticOdds: REST v3 plus Server-Sent Events (no webhooks or WebSockets). Rate limits: historical 10 per 15 s, new streams 250 per 15 s, others 2,500 per 15 s. Auth via X-Api-Key header or key parameter. API history is a rolling 2 months and timeseries needs a key permission. Soccer prop market names, pricing and terms are UNVERIFIED (sales contact). Soccer player props settle on 90 minutes plus stoppage time and require the player to start (not re-fetched). Vendor has published a litigation update involving Swish Analytics (status not reviewed).
* OddsJam: consumer tool. Gambling.com Group acquired its parent in early January 2025 (press releases). That its enterprise API is OpticOdds is PLAUSIBLE, not officially confirmed. Evaluate OpticOdds directly.

**Docs:** [OpticOdds llms.txt](https://developer.opticodds.com/llms.txt), [FAQ](https://developer.opticodds.com/docs/api-faq), [Historical odds](https://developer.opticodds.com/reference/get_fixtures-odds-historical.md), [Soccer rules](https://developer.opticodds.com/docs/soccer.md), [Statistics guide](https://developer.opticodds.com/docs/statistics-api-guide.md), [Markets](https://developer.opticodds.com/reference/get_markets.md), [Betting API](https://opticodds.com/sports-betting-api), [Soccer](https://opticodds.com/sports/soccer), [OddsJam API](https://oddsjam.com/odds-api), [Acquisition announcement](https://www.businesswire.com/news/home/20241212903186/en), [Acquisition close](https://www.businesswire.com/news/home/20250102618058/en)

## 5. Recommendation for Stage 2 and Stage 7

### Stage 2: licensed data to replace DEMO data

1. **Football data: Sportmonks** is the best-verified option for lineups, formations, positions and per-fixture player stats. Build and test against the free plan (Danish Superliga, Scottish Premiership) first.
2. **Player prop odds: The Odds API** is the most verifiable low-cost source with prop history (since 2023-05-03). Its soccer props come from US bookmakers only, so prices are reference prices, not prices the user can bet at a non-US book. Start on the free 500-credit tier.
3. **Optional supplementary odds: Sportmonks odds add-ons** give the broadest prop market list, but history is short, so the app must store its own snapshots.
4. **Reference prices: Polymarket International** (read-only, free) may be shown as a secondary signal, with a liquidity filter (drop markets with no bestBid, spread over $0.10, near-zero volume, 0.5/0.5 placeholders or finished games). Do not show it commercially until counsel has reviewed ToS 4.2 and 5.1.
5. **Not recommended:** API-Football (everything UNVERIFIED until manually checked), football-data.org (team stats and 1X2 only), StatsBomb open data (research only), Stats Perform and OpticOdds (enterprise contracts, revisit only if scale demands it).

### Stage 7: LIVE mode bookmaker adapter

1. **Primary candidate: Cloudbet Trading API v4.** It is the only crypto bookmaker with an official, documented placement, status, history and balance API whose Terms carve out API use. Adapter rules: 2 RPS shared budget, UUID referenceId per intent, persist betId immediately, reconcile by referenceId within one day, keep rejection rate far below 80% of the last 100 bets, use the Trading key (not the Affiliate key), test only with PLAY_EUR.
2. **Possible alternative: Betfair Exchange** has a documented placeOrders API but needs full KYC, a GBP 499 live key and is licensed for personal betting only; commercial use needs Betfair approval. Soccer player markets are UNVERIFIED.
3. **Excluded:** Stake and Sportsbet.io (no official API, Terms ban automation and allow account closure or fund confiscation), Polymarket International and Polymarket US placement (real-money on-chain or exchange trading that this app will not automate).
4. LIVE mode stays human-gated as defined in `docs/ARCHITECTURE.md`: the AI recommends, only an authenticated ACCEPT BET creates an intent.

### Decisions that need the user's approval

| # | Decision | Cost or commitment | Why it needs approval |
| --- | --- | --- | --- |
| 1 | Subscribe to a Sportmonks paid plan (Starter EUR 29, Growth EUR 99 or Pro EUR 249 per month) and optionally Premium Expected Lineups (EUR 199 per month, Growth or higher) | Recurring payment; trial charges the card unless cancelled | Paid plan; and ToS Art. 6.2 and 6.3 must first be clarified in writing with Sportmonks for commercial use |
| 2 | Subscribe to a paid The Odds API plan ($30 to $249 per month) for prop history | Recurring payment | Paid plan; redistribution limits in its terms apply to any shared or commercial product |
| 3 | Add Sportmonks odds add-ons (about EUR 15 per month bundle, Premium Odds from EUR 129 per month) | Recurring payment | Paid plan; price labels on the pricing page are inconsistent and must be confirmed |
| 4 | Open or use a Cloudbet player account for Stage 7, fund it (about 10 EUR minimum) and request PLAY_EUR test funds | Real deposit; KYC once deposits reach USD 2,200 | Account eligibility: the operator must be physically outside restricted jurisdictions (US, UK, Curaçao, China, Macau, Hong Kong, Singapore, Germany, France and others in Terms 7.1.3); Terms 5.6, 15.5 and 16 must be re-read on the live page |
| 5 | Pay Betfair's GBP 499 live key fee, if Betfair is chosen instead of or alongside Cloudbet | One-time fee plus funded, KYC-verified account | Paid fee, account eligibility, personal-use-only licence |
| 6 | Show Polymarket prices in the product | No direct cost | Legal review of ToS 4.2 and 5.1, and possibly a written agreement with Polymarket |
| 7 | Any switch from PAPER to LIVE mode with real funds | Real-money risk | Requires human legal review of provider terms and local gambling law; this document is research, not legal or financial advice |
