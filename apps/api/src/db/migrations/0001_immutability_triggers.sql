-- Immutability rules (docs/DATA_MODEL.md, "Immutability").
-- odds_snapshots, model_predictions, recommendation_evidence and audit_events
-- keep the exact record of what we saw, predicted, showed and did. Rows can be
-- added but never changed or removed. TRUNCATE (used only by the local demo
-- reset) does not fire row triggers.
CREATE OR REPLACE FUNCTION bet_ai_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only: % is not allowed.', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER odds_snapshots_immutable BEFORE UPDATE OR DELETE ON odds_snapshots
  FOR EACH ROW EXECUTE FUNCTION bet_ai_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER model_predictions_immutable BEFORE UPDATE OR DELETE ON model_predictions
  FOR EACH ROW EXECUTE FUNCTION bet_ai_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER recommendation_evidence_immutable BEFORE UPDATE OR DELETE ON recommendation_evidence
  FOR EACH ROW EXECUTE FUNCTION bet_ai_reject_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION bet_ai_reject_mutation();
