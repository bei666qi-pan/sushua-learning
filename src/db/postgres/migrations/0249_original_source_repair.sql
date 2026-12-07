-- A repair request survives web/worker restarts; PDF work stays in the worker.
ALTER TABLE learning_preparations ADD COLUMN original_repair_requested boolean NOT NULL DEFAULT false;
