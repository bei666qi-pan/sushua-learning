'use client';
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';
import React, {useEffect, useId, useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {Field, FieldError, FieldGroup, FieldLabel} from '@/components/ui/field';
import {Input} from '@/components/ui/input';
import {DRIVE_NAMES, driveCodeValid, driveShareHref, type DriveShare} from './cloud-drive-link';
import {CloudDriveBrowser, type DriveImportOptions, type DriveStatus} from './cloud-drive-browser';

export function CloudDriveShare({share, onChooseFile, courseId, resolveCourse, onImported, options, onBusyChange, onShareChange, onSourceTitle}: {
  share: DriveShare; onChooseFile?: () => void; courseId?: string; resolveCourse?: () => Promise<string>;
  onImported?: () => void; options?: DriveImportOptions; onBusyChange?: (busy: boolean) => void; onShareChange?: (share: DriveShare) => void; onSourceTitle?: (title: string) => void;
}) {
  const text = useUiText(), id = useId(), input = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState(share.code ?? ''), [appliedCode, setAppliedCode] = useState(share.code ?? '');
  const [needsCode, setNeedsCode] = useState(false), [invalid, setInvalid] = useState(false);
  const [status, setStatus] = useState<DriveStatus>(), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    const query = share.provider === 'quark' ? '' : '?provider=' + share.provider;
    void fetch('/api/v1/drive/status' + query, {credentials: 'same-origin', cache: 'no-store', signal: controller.signal})
      .then(async response => {
        const result = await response.json();
        if (!response.ok || typeof result.data?.enabled !== 'boolean') throw Error(result.error?.message ?? '暂时无法读取网盘状态，请重试。');
        if (!controller.signal.aborted) setStatus({...result.data, provider: share.provider});
      }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '暂时无法读取网盘状态，请重试。'); });
    return () => controller.abort();
  }, [share.provider, revision]);
  const activeShare = {...share, code: appliedCode || undefined}, href = driveShareHref(activeShare);
  function applyCode(value: string) {
    if (!driveCodeValid(share.provider, value)) { setInvalid(true); input.current?.focus(); return; }
    setAppliedCode(value); setInvalid(false);
    onShareChange?.({...share, code: value});
  }
  return <section className="v2-drive-share" aria-label={text('{v0}分享', {v0: DRIVE_NAMES[share.provider]})}>
    <div><strong>{DRIVE_NAMES[share.provider]}</strong>
      {status?.enabled === false && <p>{text('此网盘暂不支持直接读取，可选择已有文件。')}</p>}
      {needsCode && <FieldGroup className="v2-drive-code"><Field data-invalid={invalid || undefined}>
        <FieldLabel htmlFor={id}>{text('分享提取码')}</FieldLabel>
        <Input autoFocus id={id} ref={input} value={code} maxLength={['baidu', 'quark', 'aliyun', 'pan123'].includes(share.provider) ? 4 : 128} autoComplete="off" autoCapitalize="off" spellCheck={false}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? id + '-error' : undefined}
          onChange={event => { const value = event.target.value.trim(); setCode(value); setInvalid(false); if (['baidu', 'quark', 'aliyun', 'pan123'].includes(share.provider) && driveCodeValid(share.provider, value)) applyCode(value); }}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyCode(code); } }}/>
        {invalid && <FieldError id={id + '-error'}>{text('请检查分享提取码。')}</FieldError>}
        {!['baidu', 'quark', 'aliyun', 'pan123'].includes(share.provider) && <Button variant="outline" onClick={() => applyCode(code)}>{text('继续')}</Button>}
      </Field></FieldGroup>}
    </div>
    {error && <div role="alert" className="drive-error">{text.error(error)}<Button variant="ghost" onClick={() => setRevision(value => value + 1)}>{text('重试')}</Button></div>}
    {status?.enabled && <CloudDriveBrowser key={status.learnerId + ':' + href} shareKey={share.provider + ':' + share.shareId} url={href} status={status} onStatus={setStatus}
      courseId={courseId} resolveCourse={resolveCourse} onImported={onImported} options={options} onBusyChange={onBusyChange} onSourceTitle={onSourceTitle}
      onCodeRequired={invalid => { setNeedsCode(true); setInvalid(invalid); }}/>}
    <div className="v2-drive-share-actions">
      <Button variant={status?.enabled ? 'ghost' : 'outline'} asChild><a href={href} target="_blank" rel="noreferrer">{text('查看原分享')}</a></Button>
      {onChooseFile && <Button variant={status?.enabled ? 'ghost' : 'default'} onClick={onChooseFile}>{text('选择已有文件')}</Button>}
    </div>
  </section>;
}
