/**
 * Readable names for the API types.
 *
 * Everything here is derived from `./generated/schema.d.ts`, which `npm run generate:api` writes
 * from `backend/openapi.json`. Do not copy shapes by hand: add an alias here and let the
 * generated file stay the single source of truth.
 */
import type { components, operations } from './generated/schema';

type S = components['schemas'];

// Settings
export type Settings = S['Settings'];
export type MoneySettings = S['MoneySettings'];
export type PicksSettings = S['PicksSettings'];
export type AlertSettings = S['AlertSettings'];
export type AppearanceSettings = S['AppearanceSettings'];
export type ExecutionMode = MoneySettings['mode'];
export type BackgroundPreset = AppearanceSettings['background'];
export type SettingsSection = S['ResetRequest']['section'];

// Football
export type FixtureSummary = S['FixtureSummary'];
export type PlayerSummary = S['PlayerSummary'];
export type MatchRole = S['MatchRole'];
export type Position = PlayerSummary['usualPosition'];
export type PositionGroup = S['PositionInfo']['group'];
export type Certainty = MatchRole['certainty'];
export type MonitoredFixture = S['MonitoredFixture'];
export type FixturesResponse = S['MonitoredFixturesResponse'];
export type LineupStatus = MonitoredFixture['lineupStatus'];
export type FixtureStatus = FixtureSummary['status'];

// Recommendations and bets
export type Money = S['Money'];
export type Recommendation = S['Recommendation'];
export type RecommendationStatus = Recommendation['status'];
export type MarketType = S['MarketSpec']['type'];
export type Evidence = S['Evidence'];
export type EvidenceKind = Evidence['kind'];
export type DevigMethod = PicksSettings['devigMethod'];
export type ConfidenceFactor = S['ConfidenceFactor'];
export type ConfidenceFactorKey = ConfidenceFactor['key'];
export type RecommendationFilter = NonNullable<operations['recommendations']['parameters']['query']>;
export type AcceptRecommendationRequest = S['AcceptRecommendationRequest'];
export type RejectRecommendationRequest = S['RejectRecommendationRequest'];
export type AcceptOutcome = S['SubmittedOutcome'] | S['NeedsReapprovalOutcome'] | S['BlockedOutcome'];
export type BetIntent = S['BetIntent'];
export type BetIntentState = BetIntent['state'];
/** A bet as My bets shows it: the intent plus its closing line value (filled once it settles). */
export type BetView = S['BetIntentView'];
export type BetResult = NonNullable<BetIntent['result']>;
export type DataSource = S['MonitoredFixture']['dataSource'];

// Pages
export type Overview = S['Overview'];
export type BookmakerAccount = S['BookmakerAccount'];
export type Capability = S['CapabilityEntry']['capability'];
export type CapabilityStatus = S['CapabilityEntry']['status'];
export type ConnectionStatus = BookmakerAccount['connection'];
export type FeedStatus = S['Feed']['status'];
export type HealthStatus = S['HealthReport']['status'];
export type Notification = S['Notification'];
export type AdminUser = S['AdminUser'];
export type StrategyPerformance = S['StrategyPerformance'];
export type EdgeSummary = S['EdgeSummary'];
export type EvidenceVerdict = S['EvidenceVerdict'];
export type DecimalInterval = S['DecimalInterval'];
export type CalibrationBucket = S['CalibrationBucketResponse'];
export type PerformanceResponse = S['PerformanceResponse'];
export type HealthReport = S['HealthReport'];

// App constants (GET /v1/meta)
export type Meta = S['MetaResponse'];
export type StrategySkillMeta = S['StrategySkillMeta'];
export type SafeLimitRule = S['SafeLimitRule'];
export type ApiErrorBody = S['ApiError'];
