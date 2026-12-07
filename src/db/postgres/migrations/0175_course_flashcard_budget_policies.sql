-- Reuse operator-configured model prices; never invent a free fallback rate.
-- Existing flashcard policies are authoritative and are not overwritten.
INSERT INTO ai_model_budget_policies(provider,model,task_type,enabled,max_input_tokens,max_output_tokens,unit_rates)
SELECT provider,model,'flashcards.generate',enabled,max_input_tokens,least(max_output_tokens,8000),unit_rates
FROM ai_model_budget_policies WHERE task_type='question.generate'
ON CONFLICT(provider,model,task_type) DO NOTHING;
