-- Eight independently solved originals share the model's reasoning and final
-- completion limit. Match the existing generation allowance for new receipts;
-- settled/unknown reservations keep their frozen limits and real usage.
UPDATE ai_model_budget_policies
SET max_output_tokens=greatest(max_output_tokens,32768)
WHERE provider='volcano' AND model ~* '^deepseek-v4[.-]1-flash(-|$)'
 AND task_type='question.validate';
