-- Reasoning and final output share DeepSeek's completion budget. Existing
-- reservations keep their immutable limits and prices; only future calls grow.
UPDATE ai_model_budget_policies
SET max_output_tokens=greatest(max_output_tokens,32768)
WHERE provider='volcano' AND model ~* '^deepseek-v4[.-]1-flash(-|$)'
  AND task_type='question.generate';
