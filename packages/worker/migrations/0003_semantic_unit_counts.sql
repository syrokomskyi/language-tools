-- Migration number: 0003 	 2026-12-29T13:40:00.000Z
-- Semantic-unit operational metadata. Historical rows are preserved; retired
-- positional count columns are renamed and exclusion counts default to zero.

ALTER TABLE evaluations RENAME COLUMN segment_count TO evaluated_unit_count;
ALTER TABLE evaluations ADD COLUMN excluded_unit_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE evaluation_input_artifacts RENAME COLUMN segment_count TO evaluated_unit_count;
ALTER TABLE evaluation_input_artifacts ADD COLUMN excluded_unit_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE interactive_check_metering RENAME COLUMN segment_count TO unit_count;
ALTER TABLE interactive_check_metering RENAME COLUMN checked_segment_count TO checked_unit_count;
