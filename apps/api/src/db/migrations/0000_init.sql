CREATE TABLE "account_balance_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"balance" numeric(28, 8) NOT NULL,
	"available" numeric(28, 8) NOT NULL,
	"open_exposure" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "account_balance_snapshots_data_source_chk" CHECK ("account_balance_snapshots"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"detail" text NOT NULL,
	"data" jsonb,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bet_intents" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"recommendation_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"mode" text NOT NULL,
	"state" text NOT NULL,
	"bookmaker_provider_id" text NOT NULL,
	"account_id" text NOT NULL,
	"requested_odds" numeric(18, 8) NOT NULL,
	"accepted_odds" numeric(18, 8),
	"stake" numeric(28, 8) NOT NULL,
	"potential_return" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"platform_reference" text,
	"state_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bet_intents_idempotency_key_uq" UNIQUE("idempotency_key"),
	CONSTRAINT "bet_intents_mode_chk" CHECK ("bet_intents"."mode" in ('PAPER','LIVE')),
	CONSTRAINT "bet_intents_state_chk" CHECK ("bet_intents"."state" in ('CREATED','AWAITING_USER','ACCEPTED_BY_USER','REVALIDATING','SUBMISSION_PENDING','BOOKMAKER_ACCEPTED','BOOKMAKER_REJECTED','SUBMISSION_UNKNOWN','FAILED','SETTLED','VOIDED'))
);
--> statement-breakpoint
CREATE TABLE "bet_status_events" (
	"id" text PRIMARY KEY NOT NULL,
	"bet_intent_id" text NOT NULL,
	"seq" integer NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"reason" text,
	"actor" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bets" (
	"id" text PRIMARY KEY NOT NULL,
	"bet_intent_id" text NOT NULL,
	"account_id" text NOT NULL,
	"mode" text NOT NULL,
	"platform_reference" text NOT NULL,
	"accepted_odds" numeric(18, 8) NOT NULL,
	"stake" numeric(28, 8) NOT NULL,
	"potential_return" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"placed_at" timestamp with time zone NOT NULL,
	"raw_response" jsonb,
	CONSTRAINT "bets_bet_intent_uq" UNIQUE("bet_intent_id"),
	CONSTRAINT "bets_mode_chk" CHECK ("bets"."mode" in ('PAPER','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "bookmaker_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"display_name" text NOT NULL,
	"connection" text NOT NULL,
	"mode" text NOT NULL,
	"currency" text NOT NULL,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookmaker_accounts_data_source_chk" CHECK ("bookmaker_accounts"."data_source" in ('DEMO','LIVE')),
	CONSTRAINT "bookmaker_accounts_mode_chk" CHECK ("bookmaker_accounts"."mode" in ('PAPER','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "bookmaker_capabilities" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"capability" text NOT NULL,
	"status" text NOT NULL,
	"notes" text,
	"verified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "competitions" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"country" text,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "competitions_data_source_chk" CHECK ("competitions"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "data_providers" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_providers_key_unique" UNIQUE("key"),
	CONSTRAINT "data_providers_data_source_chk" CHECK ("data_providers"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "fixtures" (
	"id" text PRIMARY KEY NOT NULL,
	"competition_id" text NOT NULL,
	"season_id" text,
	"home_team_id" text NOT NULL,
	"away_team_id" text NOT NULL,
	"kickoff_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"home_goals" integer,
	"away_goals" integer,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixtures_data_source_chk" CHECK ("fixtures"."data_source" in ('DEMO','LIVE')),
	CONSTRAINT "fixtures_status_chk" CHECK ("fixtures"."status" in ('SCHEDULED','LIVE','FINISHED','POSTPONED','CANCELLED'))
);
--> statement-breakpoint
CREATE TABLE "lineup_players" (
	"id" text PRIMARY KEY NOT NULL,
	"lineup_id" text NOT NULL,
	"player_id" text NOT NULL,
	"position" text NOT NULL,
	"role_description" text NOT NULL,
	"certainty" text NOT NULL,
	"is_starter" boolean NOT NULL,
	"expected_minutes" integer,
	"minutes_certainty" numeric(5, 4)
);
--> statement-breakpoint
CREATE TABLE "lineups" (
	"id" text PRIMARY KEY NOT NULL,
	"fixture_id" text NOT NULL,
	"team_id" text NOT NULL,
	"status" text NOT NULL,
	"formation" text,
	"published_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "lineups_data_source_chk" CHECK ("lineups"."data_source" in ('DEMO','LIVE')),
	CONSTRAINT "lineups_status_chk" CHECK ("lineups"."status" in ('CONFIRMED','EXPECTED'))
);
--> statement-breakpoint
CREATE TABLE "market_selections" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"selection" text NOT NULL,
	"label" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "markets" (
	"id" text PRIMARY KEY NOT NULL,
	"fixture_id" text NOT NULL,
	"player_id" text,
	"bookmaker_provider_id" text NOT NULL,
	"market_type" text NOT NULL,
	"line" numeric(10, 2),
	"settlement_rules" text NOT NULL,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "markets_identity_uq" UNIQUE NULLS NOT DISTINCT("fixture_id","player_id","bookmaker_provider_id","market_type","line"),
	CONSTRAINT "markets_data_source_chk" CHECK ("markets"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "match_events" (
	"id" text PRIMARY KEY NOT NULL,
	"fixture_id" text NOT NULL,
	"player_id" text,
	"team_id" text,
	"minute" integer NOT NULL,
	"event_type" text NOT NULL,
	"detail" text,
	"data_source" text NOT NULL,
	CONSTRAINT "match_events_data_source_chk" CHECK ("match_events"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "model_predictions" (
	"id" text PRIMARY KEY NOT NULL,
	"model_version_id" text NOT NULL,
	"strategy_run_id" text,
	"fixture_id" text NOT NULL,
	"player_id" text NOT NULL,
	"market_type" text NOT NULL,
	"line" numeric(10, 2),
	"selection" text NOT NULL,
	"probability" numeric(18, 8) NOT NULL,
	"predicted_at" timestamp with time zone NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "model_predictions_data_source_chk" CHECK ("model_predictions"."data_source" in ('DEMO','LIVE')),
	CONSTRAINT "model_predictions_probability_chk" CHECK ("model_predictions"."probability" >= 0 and "model_predictions"."probability" <= 1)
);
--> statement-breakpoint
CREATE TABLE "model_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"description" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_versions_version_unique" UNIQUE("version")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"link" text,
	"created_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "odds_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"market_selection_id" text NOT NULL,
	"odds" numeric(18, 8) NOT NULL,
	"market_status" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "odds_snapshots_data_source_chk" CHECK ("odds_snapshots"."data_source" in ('DEMO','LIVE')),
	CONSTRAINT "odds_snapshots_odds_chk" CHECK ("odds_snapshots"."odds" > 1)
);
--> statement-breakpoint
CREATE TABLE "player_match_statistics" (
	"id" text PRIMARY KEY NOT NULL,
	"fixture_id" text NOT NULL,
	"player_id" text NOT NULL,
	"team_id" text NOT NULL,
	"position_played" text NOT NULL,
	"minutes" integer NOT NULL,
	"shots" integer NOT NULL,
	"shots_on_target" integer NOT NULL,
	"goals" integer NOT NULL,
	"assists" integer NOT NULL,
	"passes" integer,
	"tackles" integer,
	"recorded_at" timestamp with time zone NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "player_match_statistics_data_source_chk" CHECK ("player_match_statistics"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "player_position_history" (
	"id" text PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"position" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date,
	"source" text NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "player_position_history_data_source_chk" CHECK ("player_position_history"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"team_id" text,
	"usual_position" text NOT NULL,
	"date_of_birth" date,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "players_data_source_chk" CHECK ("players"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "provider_identifier_mappings" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"internal_id" text NOT NULL,
	"external_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recommendation_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"recommendation_id" text NOT NULL,
	"user_id" text NOT NULL,
	"decision" text NOT NULL,
	"reason" text,
	"note" text,
	"seen_odds" numeric(18, 8),
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "recommendation_decisions_recommendation_uq" UNIQUE("recommendation_id"),
	CONSTRAINT "recommendation_decisions_decision_chk" CHECK ("recommendation_decisions"."decision" in ('ACCEPT','REJECT'))
);
--> statement-breakpoint
CREATE TABLE "recommendation_evidence" (
	"id" text PRIMARY KEY NOT NULL,
	"recommendation_id" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"source" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recommendations" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"status" text NOT NULL,
	"mode" text NOT NULL,
	"data_source" text NOT NULL,
	"fixture_id" text NOT NULL,
	"player_id" text NOT NULL,
	"market_selection_id" text NOT NULL,
	"odds_snapshot_id" text NOT NULL,
	"model_prediction_id" text NOT NULL,
	"strategy_run_id" text NOT NULL,
	"model_version" text NOT NULL,
	"match_role" jsonb NOT NULL,
	"tactical_headline" text NOT NULL,
	"comparable_prices" jsonb NOT NULL,
	"estimated_probability" numeric(18, 8) NOT NULL,
	"implied_probability" numeric(18, 8) NOT NULL,
	"margin_adjusted_probability" numeric(18, 8),
	"expected_value" numeric(18, 8) NOT NULL,
	"confidence" integer NOT NULL,
	"confidence_factors" jsonb NOT NULL,
	"proposed_stake" numeric(28, 8) NOT NULL,
	"potential_return" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"reasons" jsonb NOT NULL,
	"risks" jsonb NOT NULL,
	"strategies" jsonb NOT NULL,
	"lineup_at" timestamp with time zone,
	"stats_at" timestamp with time zone,
	"odds_checked_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "recommendations_data_source_chk" CHECK ("recommendations"."data_source" in ('DEMO','LIVE')),
	CONSTRAINT "recommendations_mode_chk" CHECK ("recommendations"."mode" in ('PAPER','LIVE')),
	CONSTRAINT "recommendations_status_chk" CHECK ("recommendations"."status" in ('AWAITING_USER','ACCEPTED','REJECTED','EXPIRED','INVALIDATED')),
	CONSTRAINT "recommendations_confidence_chk" CHECK ("recommendations"."confidence" between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "risk_limits" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"limit_key" text NOT NULL,
	"value" numeric(28, 8) NOT NULL,
	"currency" text,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seasons" (
	"id" text PRIMARY KEY NOT NULL,
	"competition_id" text NOT NULL,
	"name" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "seasons_data_source_chk" CHECK ("seasons"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "settlements" (
	"id" text PRIMARY KEY NOT NULL,
	"bet_id" text NOT NULL,
	"result" text NOT NULL,
	"payout" numeric(28, 8) NOT NULL,
	"profit" numeric(28, 8) NOT NULL,
	"currency" text NOT NULL,
	"source" text NOT NULL,
	"settled_at" timestamp with time zone NOT NULL,
	CONSTRAINT "settlements_bet_uq" UNIQUE("bet_id")
);
--> statement-breakpoint
CREATE TABLE "strategy_definitions" (
	"key" text NOT NULL,
	"version" text NOT NULL,
	"name" text NOT NULL,
	"plain_description" text NOT NULL,
	"status" text NOT NULL,
	"relevant_markets" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "strategy_definitions_key_version_pk" PRIMARY KEY("key","version")
);
--> statement-breakpoint
CREATE TABLE "strategy_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"strategy_key" text NOT NULL,
	"strategy_version" text NOT NULL,
	"fixture_id" text NOT NULL,
	"player_id" text NOT NULL,
	"outcome" text NOT NULL,
	"market_type" text,
	"line" numeric(10, 2),
	"selection" text,
	"reasons" jsonb NOT NULL,
	"features" jsonb NOT NULL,
	"ran_at" timestamp with time zone NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "strategy_runs_data_source_chk" CHECK ("strategy_runs"."data_source" in ('DEMO','LIVE')),
	CONSTRAINT "strategy_runs_outcome_chk" CHECK ("strategy_runs"."outcome" in ('ABSTAIN','RECOMMENDED','NO_BET','INSUFFICIENT_DATA','NO_PRICE'))
);
--> statement-breakpoint
CREATE TABLE "tactical_observations" (
	"id" text PRIMARY KEY NOT NULL,
	"fixture_id" text NOT NULL,
	"player_id" text,
	"team_id" text,
	"kind" text NOT NULL,
	"description" text NOT NULL,
	"certainty" text NOT NULL,
	"source" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"data_source" text NOT NULL,
	CONSTRAINT "tactical_observations_data_source_chk" CHECK ("tactical_observations"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"short_name" text,
	"attack_index" numeric(10, 4),
	"defence_weakness_index" numeric(10, 4),
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "teams_data_source_chk" CHECK ("teams"."data_source" in ('DEMO','LIVE'))
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"settings" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"auth_subject" text NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_auth_subject_unique" UNIQUE("auth_subject")
);
--> statement-breakpoint
ALTER TABLE "account_balance_snapshots" ADD CONSTRAINT "account_balance_snapshots_account_id_bookmaker_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."bookmaker_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bet_intents" ADD CONSTRAINT "bet_intents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bet_intents" ADD CONSTRAINT "bet_intents_recommendation_id_recommendations_id_fk" FOREIGN KEY ("recommendation_id") REFERENCES "public"."recommendations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bet_intents" ADD CONSTRAINT "bet_intents_bookmaker_provider_id_data_providers_id_fk" FOREIGN KEY ("bookmaker_provider_id") REFERENCES "public"."data_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bet_intents" ADD CONSTRAINT "bet_intents_account_id_bookmaker_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."bookmaker_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bet_status_events" ADD CONSTRAINT "bet_status_events_bet_intent_id_bet_intents_id_fk" FOREIGN KEY ("bet_intent_id") REFERENCES "public"."bet_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bets" ADD CONSTRAINT "bets_bet_intent_id_bet_intents_id_fk" FOREIGN KEY ("bet_intent_id") REFERENCES "public"."bet_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bets" ADD CONSTRAINT "bets_account_id_bookmaker_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."bookmaker_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookmaker_accounts" ADD CONSTRAINT "bookmaker_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookmaker_accounts" ADD CONSTRAINT "bookmaker_accounts_provider_id_data_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."data_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookmaker_capabilities" ADD CONSTRAINT "bookmaker_capabilities_provider_id_data_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."data_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixtures" ADD CONSTRAINT "fixtures_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixtures" ADD CONSTRAINT "fixtures_season_id_seasons_id_fk" FOREIGN KEY ("season_id") REFERENCES "public"."seasons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixtures" ADD CONSTRAINT "fixtures_home_team_id_teams_id_fk" FOREIGN KEY ("home_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixtures" ADD CONSTRAINT "fixtures_away_team_id_teams_id_fk" FOREIGN KEY ("away_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lineup_players" ADD CONSTRAINT "lineup_players_lineup_id_lineups_id_fk" FOREIGN KEY ("lineup_id") REFERENCES "public"."lineups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lineup_players" ADD CONSTRAINT "lineup_players_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lineups" ADD CONSTRAINT "lineups_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lineups" ADD CONSTRAINT "lineups_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_selections" ADD CONSTRAINT "market_selections_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_bookmaker_provider_id_data_providers_id_fk" FOREIGN KEY ("bookmaker_provider_id") REFERENCES "public"."data_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_events" ADD CONSTRAINT "match_events_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_events" ADD CONSTRAINT "match_events_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "match_events" ADD CONSTRAINT "match_events_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_predictions" ADD CONSTRAINT "model_predictions_model_version_id_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."model_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_predictions" ADD CONSTRAINT "model_predictions_strategy_run_id_strategy_runs_id_fk" FOREIGN KEY ("strategy_run_id") REFERENCES "public"."strategy_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_predictions" ADD CONSTRAINT "model_predictions_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_predictions" ADD CONSTRAINT "model_predictions_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odds_snapshots" ADD CONSTRAINT "odds_snapshots_market_selection_id_market_selections_id_fk" FOREIGN KEY ("market_selection_id") REFERENCES "public"."market_selections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_match_statistics" ADD CONSTRAINT "player_match_statistics_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_match_statistics" ADD CONSTRAINT "player_match_statistics_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_match_statistics" ADD CONSTRAINT "player_match_statistics_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_position_history" ADD CONSTRAINT "player_position_history_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "players" ADD CONSTRAINT "players_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_identifier_mappings" ADD CONSTRAINT "provider_identifier_mappings_provider_id_data_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."data_providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_decisions" ADD CONSTRAINT "recommendation_decisions_recommendation_id_recommendations_id_fk" FOREIGN KEY ("recommendation_id") REFERENCES "public"."recommendations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_decisions" ADD CONSTRAINT "recommendation_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_evidence" ADD CONSTRAINT "recommendation_evidence_recommendation_id_recommendations_id_fk" FOREIGN KEY ("recommendation_id") REFERENCES "public"."recommendations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_market_selection_id_market_selections_id_fk" FOREIGN KEY ("market_selection_id") REFERENCES "public"."market_selections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_odds_snapshot_id_odds_snapshots_id_fk" FOREIGN KEY ("odds_snapshot_id") REFERENCES "public"."odds_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_model_prediction_id_model_predictions_id_fk" FOREIGN KEY ("model_prediction_id") REFERENCES "public"."model_predictions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_strategy_run_id_strategy_runs_id_fk" FOREIGN KEY ("strategy_run_id") REFERENCES "public"."strategy_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_limits" ADD CONSTRAINT "risk_limits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seasons" ADD CONSTRAINT "seasons_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_bet_id_bets_id_fk" FOREIGN KEY ("bet_id") REFERENCES "public"."bets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strategy_runs" ADD CONSTRAINT "strategy_runs_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tactical_observations" ADD CONSTRAINT "tactical_observations_fixture_id_fixtures_id_fk" FOREIGN KEY ("fixture_id") REFERENCES "public"."fixtures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tactical_observations" ADD CONSTRAINT "tactical_observations_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tactical_observations" ADD CONSTRAINT "tactical_observations_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "abs_account_time_idx" ON "account_balance_snapshots" USING btree ("account_id","captured_at");--> statement-breakpoint
CREATE INDEX "audit_events_at_idx" ON "audit_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_events_entity_idx" ON "audit_events" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bet_intents_one_active_per_recommendation_uq" ON "bet_intents" USING btree ("recommendation_id") WHERE state NOT IN ('FAILED','BOOKMAKER_REJECTED');--> statement-breakpoint
CREATE INDEX "bet_intents_user_state_idx" ON "bet_intents" USING btree ("user_id","state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bet_status_events_intent_seq_uq" ON "bet_status_events" USING btree ("bet_intent_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "bets_account_reference_uq" ON "bets" USING btree ("account_id","platform_reference");--> statement-breakpoint
CREATE UNIQUE INDEX "bookmaker_accounts_user_provider_mode_uq" ON "bookmaker_accounts" USING btree ("user_id","provider_id","mode");--> statement-breakpoint
CREATE UNIQUE INDEX "bookmaker_capabilities_provider_cap_uq" ON "bookmaker_capabilities" USING btree ("provider_id","capability");--> statement-breakpoint
CREATE INDEX "fixtures_kickoff_idx" ON "fixtures" USING btree ("kickoff_at");--> statement-breakpoint
CREATE INDEX "fixtures_status_kickoff_idx" ON "fixtures" USING btree ("status","kickoff_at");--> statement-breakpoint
CREATE UNIQUE INDEX "lineup_players_lineup_player_uq" ON "lineup_players" USING btree ("lineup_id","player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lineups_fixture_team_status_uq" ON "lineups" USING btree ("fixture_id","team_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "market_selections_market_selection_uq" ON "market_selections" USING btree ("market_id","selection");--> statement-breakpoint
CREATE INDEX "markets_fixture_player_idx" ON "markets" USING btree ("fixture_id","player_id");--> statement-breakpoint
CREATE INDEX "match_events_fixture_idx" ON "match_events" USING btree ("fixture_id");--> statement-breakpoint
CREATE INDEX "model_predictions_fixture_player_idx" ON "model_predictions" USING btree ("fixture_id","player_id");--> statement-breakpoint
CREATE INDEX "notifications_user_created_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "odds_snapshots_selection_time_idx" ON "odds_snapshots" USING btree ("market_selection_id","captured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pms_fixture_player_uq" ON "player_match_statistics" USING btree ("fixture_id","player_id");--> statement-breakpoint
CREATE INDEX "pms_player_idx" ON "player_match_statistics" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "pph_player_idx" ON "player_position_history" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "players_team_idx" ON "players" USING btree ("team_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pim_provider_entity_external_uq" ON "provider_identifier_mappings" USING btree ("provider_id","entity_type","external_id");--> statement-breakpoint
CREATE INDEX "pim_internal_idx" ON "provider_identifier_mappings" USING btree ("entity_type","internal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recommendation_evidence_rec_pos_uq" ON "recommendation_evidence" USING btree ("recommendation_id","position");--> statement-breakpoint
CREATE INDEX "recommendations_user_status_idx" ON "recommendations" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "recommendations_fixture_idx" ON "recommendations" USING btree ("fixture_id");--> statement-breakpoint
CREATE INDEX "risk_limits_user_key_idx" ON "risk_limits" USING btree ("user_id","limit_key","effective_from");--> statement-breakpoint
CREATE INDEX "seasons_competition_idx" ON "seasons" USING btree ("competition_id");--> statement-breakpoint
CREATE INDEX "settlements_settled_at_idx" ON "settlements" USING btree ("settled_at");--> statement-breakpoint
CREATE INDEX "strategy_runs_strategy_idx" ON "strategy_runs" USING btree ("strategy_key","ran_at");--> statement-breakpoint
CREATE INDEX "strategy_runs_fixture_idx" ON "strategy_runs" USING btree ("fixture_id");--> statement-breakpoint
CREATE INDEX "tactical_obs_fixture_idx" ON "tactical_observations" USING btree ("fixture_id");