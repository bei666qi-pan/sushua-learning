-- Validation requests are bounded work, not full-document generation. The
-- default 110k input reservation plus two 32k completions exceeded the existing
-- one-yuan task limit before either independent solve could settle. Keep that
-- limit and frozen receipts intact; preserve non-default operator input caps.
UPDATE ai_model_budget_policies
SET max_input_tokens=65536
WHERE provider='volcano' AND model ~* '^deepseek-v4[.-]1-flash(-|$)'
 AND task_type='question.validate' AND max_input_tokens=110000;
