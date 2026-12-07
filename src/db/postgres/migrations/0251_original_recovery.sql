-- Durable progress only; OCR results and usage keep their existing ledgers.
ALTER TABLE learning_preparations ADD COLUMN original_recovery jsonb NOT NULL DEFAULT '{}'::jsonb;
