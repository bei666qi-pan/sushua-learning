-- 卡组管理升级：卡组重命名/软删，闪卡编辑（版本化）/软删/批量移动/批量导入。
-- 全部走 SECURITY DEFINER 函数（表均为 FORCE RLS 且只有 SELECT 策略），
-- 成员角色校验、错误码风格沿用 0069/0071。

-- 重命名卡组
CREATE FUNCTION rename_flashcard_deck_v1(p_deck uuid,p_title text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  deck flashcard_decks%ROWTYPE; violated text;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_deck IS NULL
    OR p_title IS NULL OR length(p_title) NOT BETWEEN 1 AND 200 OR btrim(p_title)<>p_title OR p_title ~ '[[:cntrl:]]'
    THEN RAISE EXCEPTION 'invalid_flashcard_deck_request'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_deck_not_found'; END IF;
  BEGIN
    UPDATE flashcard_decks SET title=p_title WHERE workspace_id=w AND id=p_deck AND deleted_at IS NULL RETURNING * INTO deck;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS violated=CONSTRAINT_NAME;
    IF violated='flashcard_decks_title_active' THEN RAISE EXCEPTION 'flashcard_deck_title_conflict'; END IF;
    RAISE;
  END;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_deck_not_found'; END IF;
  RETURN jsonb_build_object('id',deck.id,'workspaceId',w,'title',deck.title,'createdAt',deck.created_at);
END;
$$;
REVOKE ALL ON FUNCTION rename_flashcard_deck_v1(uuid,text) FROM PUBLIC;

-- 软删卡组（连同卡组内全部闪卡一起软删；复习历史 review_states/review_logs 保留）
CREATE FUNCTION delete_flashcard_deck_v1(p_deck uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  card_count integer;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_deck IS NULL THEN RAISE EXCEPTION 'invalid_flashcard_deck_request'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_deck_not_found'; END IF;
  UPDATE flashcard_decks SET deleted_at=now() WHERE workspace_id=w AND id=p_deck AND deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_deck_not_found'; END IF;
  UPDATE flashcards SET deleted_at=now() WHERE workspace_id=w AND deck_id=p_deck AND deleted_at IS NULL;
  GET DIAGNOSTICS card_count=ROW_COUNT;
  RETURN jsonb_build_object('id',p_deck,'workspaceId',w,'deletedCards',card_count);
END;
$$;
REVOKE ALL ON FUNCTION delete_flashcard_deck_v1(uuid) FROM PUBLIC;

-- 编辑闪卡：追加新版本并切换 current_version_id。
-- 手工编辑后的文本不再保证 cloze/formula 结构，类型统一收敛为 basic。
CREATE FUNCTION update_flashcard_v1(p_card uuid,p_version uuid,p_front text,p_back text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  c flashcards%ROWTYPE; v flashcard_versions%ROWTYPE; next_version integer;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_card IS NULL OR p_version IS NULL
    OR substring(p_version::text FROM 15 FOR 1)<>'7'
    OR p_front IS NULL OR p_back IS NULL OR length(btrim(p_front)) NOT BETWEEN 1 AND 20000 OR length(btrim(p_back)) NOT BETWEEN 1 AND 20000
    OR btrim(p_front)<>p_front OR btrim(p_back)<>p_back
    OR translate(p_front,E'\n\r\t','') ~ '[[:cntrl:]]' OR translate(p_back,E'\n\r\t','') ~ '[[:cntrl:]]'
    THEN RAISE EXCEPTION 'invalid_flashcard_request'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  SELECT * INTO c FROM flashcards WHERE workspace_id=w AND id=p_card AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  PERFORM 1 FROM flashcard_decks d WHERE d.workspace_id=w AND d.id=c.deck_id AND d.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  SELECT coalesce(max(version),0)+1 INTO next_version FROM flashcard_versions WHERE workspace_id=w AND flashcard_id=p_card;
  INSERT INTO flashcard_versions(id,workspace_id,flashcard_id,version,front,back)
    VALUES(p_version,w,p_card,next_version,p_front,p_back) RETURNING * INTO v;
  UPDATE flashcards SET current_version_id=p_version,type='basic' WHERE workspace_id=w AND id=p_card;
  RETURN jsonb_build_object('card',jsonb_build_object('id',c.id,'workspaceId',w,'deckId',c.deck_id,
    'versionId',v.id,'version',v.version,'type','basic','origin',c.origin,'status',c.status,
    'front',v.front,'back',v.back,'createdAt',c.created_at));
END;
$$;
REVOKE ALL ON FUNCTION update_flashcard_v1(uuid,uuid,text,text) FROM PUBLIC;

-- 批量软删闪卡（最多 100 张）
CREATE FUNCTION delete_flashcards_v1(p_cards uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id(); affected integer;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_cards IS NULL OR cardinality(p_cards)<1 OR cardinality(p_cards)>100
    THEN RAISE EXCEPTION 'invalid_flashcard_request'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    WHERE ws.id=w AND ws.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  UPDATE flashcards SET deleted_at=now() WHERE workspace_id=w AND id=ANY(p_cards) AND deleted_at IS NULL;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN jsonb_build_object('affected',affected);
END;
$$;
REVOKE ALL ON FUNCTION delete_flashcards_v1(uuid[]) FROM PUBLIC;

-- 批量移动闪卡到同空间另一个卡组（最多 100 张）
CREATE FUNCTION move_flashcards_v1(p_cards uuid[],p_target uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id(); affected integer;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_cards IS NULL OR cardinality(p_cards)<1 OR cardinality(p_cards)>100 OR p_target IS NULL
    THEN RAISE EXCEPTION 'invalid_flashcard_request'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    JOIN flashcard_decks d ON d.workspace_id=ws.id AND d.id=p_target
    WHERE ws.id=w AND ws.deleted_at IS NULL AND d.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m,d;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  UPDATE flashcards SET deck_id=p_target WHERE workspace_id=w AND id=ANY(p_cards) AND deleted_at IS NULL;
  GET DIAGNOSTICS affected=ROW_COUNT;
  RETURN jsonb_build_object('affected',affected);
END;
$$;
REVOKE ALL ON FUNCTION move_flashcards_v1(uuid[],uuid) FROM PUBLIC;

-- 批量导入闪卡（最多 500 条；同卡组内 front+back 完全相同的活跃卡去重跳过）
CREATE FUNCTION import_flashcards_v1(p_deck uuid,p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  w uuid:=app_current_workspace_id(); actor uuid:=app_current_learner_id();
  item jsonb; created integer:=0; skipped integer:=0;
  card_id text; version_id text; front text; back text;
BEGIN
  IF w IS NULL OR actor IS NULL OR p_deck IS NULL OR p_items IS NULL OR jsonb_typeof(p_items)<>'array'
    OR jsonb_array_length(p_items)<1 OR jsonb_array_length(p_items)>500 THEN RAISE EXCEPTION 'invalid_flashcard_import'; END IF;
  PERFORM 1 FROM workspaces ws JOIN workspace_members m ON m.workspace_id=ws.id
    JOIN flashcard_decks d ON d.workspace_id=ws.id AND d.id=p_deck
    WHERE ws.id=w AND ws.deleted_at IS NULL AND d.deleted_at IS NULL AND m.learner_id=actor AND m.role IN ('owner','editor') FOR SHARE OF ws,m,d;
  IF NOT FOUND THEN RAISE EXCEPTION 'flashcard_not_found'; END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(item)<>'object' THEN RAISE EXCEPTION 'invalid_flashcard_import'; END IF;
    card_id:=item->>'id'; version_id:=item->>'versionId'; front:=item->>'front'; back:=item->>'back';
    IF card_id IS NULL OR version_id IS NULL OR front IS NULL OR back IS NULL
      OR card_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR version_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      OR length(btrim(front)) NOT BETWEEN 1 AND 20000 OR length(btrim(back)) NOT BETWEEN 1 AND 20000
      OR btrim(front)<>front OR btrim(back)<>back
      OR translate(front,E'\n\r\t','') ~ '[[:cntrl:]]' OR translate(back,E'\n\r\t','') ~ '[[:cntrl:]]'
      THEN RAISE EXCEPTION 'invalid_flashcard_import'; END IF;
    PERFORM 1 FROM flashcards c JOIN flashcard_versions v ON v.id=c.current_version_id AND v.flashcard_id=c.id AND v.workspace_id=c.workspace_id
      WHERE c.workspace_id=w AND c.deck_id=p_deck AND c.deleted_at IS NULL AND v.front=front AND v.back=back;
    IF FOUND THEN skipped:=skipped+1; CONTINUE; END IF;
    INSERT INTO flashcards(id,workspace_id,deck_id,type,origin) VALUES(card_id::uuid,w,p_deck,'basic','user');
    INSERT INTO flashcard_versions(id,workspace_id,flashcard_id,version,front,back) VALUES(version_id::uuid,w,card_id::uuid,1,front,back);
    UPDATE flashcards SET current_version_id=version_id::uuid,status='ready' WHERE workspace_id=w AND id=card_id::uuid;
    created:=created+1;
  END LOOP;
  RETURN jsonb_build_object('created',created,'skipped',skipped);
END;
$$;
REVOKE ALL ON FUNCTION import_flashcards_v1(uuid,jsonb) FROM PUBLIC;
