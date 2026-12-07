-- 修复 0132 中 import_flashcards_v1 的局部变量 front/back 与列名歧义（变量改名 item_front/item_back）。
-- 批量导入闪卡（最多 500 条；同卡组内 front+back 完全相同的活跃卡去重跳过）
CREATE OR REPLACE FUNCTION import_flashcards_v1(p_deck uuid,p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  item jsonb; created integer:=0; skipped integer:=0;
  card_id text; version_id text; item_front text; item_back text;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_deck IS NULL OR p_items IS NULL OR jsonb_typeof(p_items)<>'array'
    OR jsonb_array_length(p_items)<1 OR jsonb_array_length(p_items)>500 THEN RAISE EXCEPTION 'invalid_flashcard_import'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    JOIN flashcard_decks d ON d.workspace_id=ws.id AND d.id=p_deck
    WHERE ws.id=w AND ws.deleted_at IS NULL AND d.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m,d;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(item)<>'object' THEN RAISE EXCEPTION 'invalid_flashcard_import'; END IF;
    card_id:=item->>'id'; version_id:=item->>'versionId'; item_front:=item->>'front'; item_back:=item->>'back';
    IF card_id IS NULL OR version_id IS NULL OR item_front IS NULL OR item_back IS NULL
      OR card_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR version_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR length(btrim(item_front)) NOT BETWEEN 1 AND 20000 OR length(btrim(item_back)) NOT BETWEEN 1 AND 20000
      OR btrim(item_front)<>item_front OR btrim(item_back)<>item_back
      OR translate(item_front,E'\n\r\t','') ~ '[[:cntrl:]]' OR translate(item_back,E'\n\r\t','') ~ '[[:cntrl:]]'
      THEN RAISE EXCEPTION 'invalid_flashcard_import'; END IF;
    PERFORM 1 FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
      WHERE c.workspace_id=w AND c.deck_id=p_deck AND c.deleted_at IS NULL AND v.front=item_front AND v.back=item_back;
    IF FOUND THEN skipped:=skipped+1; CONTINUE; END IF;
    INSERT INTO flashcards(id,workspace_id,deck_id,type,origin) VALUES(card_id::uuid,w,p_deck,'basic','user');
    INSERT INTO flashcard_versions(id,workspace_id,flashcard_id,version,front,back) VALUES(version_id::uuid,w,card_id::uuid,1,item_front,item_back);
    UPDATE flashcards SET current_version_id=version_id::uuid,status='ready' WHERE workspace_id=w AND id=card_id::uuid;
    created:=created+1;
  END LOOP;
  RETURN jsonb_build_object('created',created,'skipped',skipped);
END;
$$;
REVOKE ALL ON FUNCTION import_flashcards_v1(uuid,jsonb) FROM PUBLIC;
