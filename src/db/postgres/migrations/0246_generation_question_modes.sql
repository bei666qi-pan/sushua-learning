-- NULL preserves the question policy of historical and already frozen requests.
ALTER TABLE learning_preparations ADD COLUMN question_mode text CHECK(question_mode IN ('auto','objective','short_answer'));
ALTER TABLE course_learning_check_items DROP CONSTRAINT course_learning_check_items_question_type_check;
ALTER TABLE course_learning_check_items ADD CONSTRAINT course_learning_check_items_question_type_check CHECK(question_type IN ('single_choice','short_answer','auto'));
