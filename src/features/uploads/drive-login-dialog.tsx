'use client';
import React, {useEffect, useRef, useState} from 'react';
import Image from 'next/image';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {useUiText} from '@/i18n/text';
import {DRIVE_NAMES, type DriveProvider} from './cloud-drive-link';

type Challenge = {id: string; url: string; image?: string; mode: 'oauth' | 'qr'};
type Request = <T>(resource: string, body?: unknown, key?: string, signal?: AbortSignal) => Promise<T>;
export function DriveLoginDialog({open, provider, request, onOpenChange, onConnected}: {open: boolean; provider: DriveProvider; request: Request; onOpenChange: (open: boolean) => void; onConnected: (result: {label?: string}) => Promise<void>}) {
  const text = useUiText();
  const [challenge, setChallenge] = useState<Challenge>(), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  const connected = useRef(onConnected);
  const startup = useRef<{key: string; promise: Promise<Challenge>} | undefined>(undefined);
  connected.current = onConnected;
  useEffect(() => {
    if (!open) { startup.current = undefined; return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let finished = false;
    let exchanging = false;
    setChallenge(undefined); setError('');
    async function start() {
      try {
        const key = provider + ':' + revision;
        if (startup.current?.key !== key) startup.current = {key, promise: request<Challenge>('login', {})};
        const next = await startup.current.promise;
        if (controller.signal.aborted) return;
        setChallenge(next);
        async function complete(result: {label?: string}) {
          if (finished || controller.signal.aborted) return;
          finished = true;
          clearTimeout(timer);
          await connected.current(result);
        }
        if (next.mode === 'oauth') {
          const state = new URL(next.url).searchParams.get('state');
          const receive = async (event: Event) => {
            const result = (event as CustomEvent).detail;
            if (!state || result?.state !== state || result.cancelled || finished || exchanging) return;
            exchanging = true;
            try {
              if (result.error || typeof result.code !== 'string') throw Error('连接未完成，请重试。');
              await request('oauth-complete', {id: next.id, state, code: result.code}, undefined, controller.signal);
              await complete({});
            } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '连接未完成，请重试。'); }
            finally { exchanging = false; }
          };
          window.addEventListener('sushua-drive-oauth', receive);
          controller.signal.addEventListener('abort', () => window.removeEventListener('sushua-drive-oauth', receive), {once: true});
        }
        async function poll() {
          try {
            const result = await request<{connected: boolean; label?: string}>('login-status', {id: next.id}, undefined, controller.signal);
            if (controller.signal.aborted) return;
            if (result.connected) { await complete(result); return; }
            timer = setTimeout(() => void poll(), 2500);
          } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '连接未完成，请重试。'); }
        }
        timer = setTimeout(() => void poll(), 2500);
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '连接未完成，请重试。'); }
    }
    void start();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [open, provider, request, revision]);
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="drive-login-dialog"><DialogHeader>
    <DialogTitle>{text('连接 {v0}', {v0: DRIVE_NAMES[provider]})}</DialogTitle>
    <DialogDescription>{challenge?.mode === 'qr' ? text('使用网盘 App 扫码确认，完成后继续导入。') : text('在网盘官方页面完成授权，返回后继续导入。')}</DialogDescription>
  </DialogHeader>
    {error ? <div role="alert" className="drive-login-error">{text.error(error)}<Button variant="outline" onClick={() => setRevision(value => value + 1)}>{text('重新连接')}</Button></div>
      : !challenge ? <p role="status">{text('正在连接…')}</p>
        : <>
          {challenge.image && <Image unoptimized src={challenge.image} alt={text('网盘登录二维码')} width={232} height={232}/>}
          {challenge.mode === 'oauth' ? <Button asChild><a href={challenge.url} data-drive-oauth target="_blank" rel="noreferrer">{text('前往授权')}</a></Button>
            : <><p role="status">{text('等待扫码确认…')}</p><Button variant="outline" asChild><a href={challenge.url} target="_blank" rel="noreferrer">{text('在网盘中打开')}</a></Button><Button variant="ghost" onClick={() => setRevision(value => value + 1)}>{text('刷新二维码')}</Button></>}
        </>}
  </DialogContent></Dialog>;
}
