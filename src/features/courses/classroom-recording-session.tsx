'use client';
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { v7 as uuidv7 } from 'uuid';
import type { AudioSourceLanguage } from '@/features/audio/source-language';
import { useUiText } from '@/i18n/text';
import { multilingualAudioEnabled } from '@/i18n/browser';
import { trackLearningEvent } from '@/features/analytics/tracker';
import { readLearningContinuity } from '@/features/continuity/client';
import { ensureSiteAiConsent, readSiteAiStatus } from '@/features/ai/site-consent-browser';
import { useStudyLibrary } from '@/features/workspace/use-study-library';
import {
  classroomTitle,
  timedClassMark,
  recordingUploadParts,
  recordingSegments,
  canContinueRecording,
  type ClassroomDraft,
} from './classroom-model';
import { classroomCache } from './classroom-cache';
import { createClassroomSync } from './classroom-client';
import { createRecordingClock } from './recording-clock';
import { guardRecordingNavigation, protectRecording, acquireRecordingLease } from './recording-lifecycle';
import { DEFAULT_NOTE_SETTINGS, COURSE_LIMITS } from './progressive-model';
import { courseRequest } from './client';
import { useClassroomMaterials } from './classroom-materials';
import { createLiveSession } from './live-session';
import { attachLiveMicrophone, resumeLiveAudio } from './live-capture';
import { flushProgressiveSlices, queueProgressiveSlice, nextProgressiveSequence } from './slice-outbox';
import type { ClassroomRecordingPhase } from './classroom-recording-panel';
import type { LiveNote } from './live-notes';
import type { CourseSummary } from './library';
import type { CourseDetail } from './model';

const RecordingContext = createContext<ReturnType<typeof useRecordingController> | null>(null);

export function ClassroomRecordingProvider({ children }: { children: React.ReactNode }) {
  const session = useRecordingController();
  return <RecordingContext.Provider value={session}>{children}</RecordingContext.Provider>;
}

export function useClassroomRecording() {
  return useContext(RecordingContext);
}

function useRecordingController() {
  const uiText = useUiText();

  const router = useRouter();
  const [ready, setReady] = useState(false);
  const library = useStudyLibrary(false);
  const [courses, setCourses] = useState<CourseSummary[]>([]),
    [courseId, setCourseId] = useState(''),
    [title, setTitle] = useState('');
  const preferencesTouched = useRef(false),
    initialLocale = useRef(uiText.locale);
  const [audioSourceLanguage, setAudioSourceLanguage] = useState<AudioSourceLanguage>('auto');
  const [course, setCourse] = useState<CourseDetail>(),
    [materials, setMaterials] = useState<string[]>([]),
    [settings, setSettings] = useState(DEFAULT_NOTE_SETTINGS);
  const [draft, setDraft] = useState<ClassroomDraft>(),
    [recoveries, setRecoveries] = useState<ClassroomDraft[]>([]),
    [phase, setPhase] = useState<ClassroomRecordingPhase>('idle');
  const liveDrain = useRef<Promise<unknown>>(Promise.resolve());
  const [time, setTime] = useState(0),
    [level, setLevel] = useState(0),
    [cloud, setCloud] = useState(''),
    [error, setError] = useState(''),
    [liveStatus, setLiveStatus] = useState<'starting' | 'active' | 'waiting'>('starting'),
    [lines, setLines] = useState<LiveNote[]>([]);
  const owner = useRef(''),
    device = useRef(''),
    data = useRef<ClassroomDraft | undefined>(undefined),
    media = useRef<MediaRecorder | undefined>(undefined),
    stream = useRef<MediaStream | undefined>(undefined),
    sync = useRef<ReturnType<typeof createClassroomSync> | undefined>(undefined);
  const clock = useRef(createRecordingClock()),
    write = useRef(Promise.resolve()),
    sequence = useRef(0),
    liveSequence = useRef(0),
    live = useRef<ReturnType<typeof createLiveSession> | undefined>(undefined),
    microphone = useRef<Awaited<ReturnType<typeof attachLiveMicrophone>> | undefined>(undefined);
  const meter = useRef<AudioContext | undefined>(undefined),
    analyser = useRef<AnalyserNode | undefined>(undefined),
    mounted = useRef(true),
    starting = useRef(false),
    finishing = useRef(false),
    stopAfter = useRef<() => void>(() => {});
  const protection = useRef<ReturnType<typeof protectRecording> | undefined>(undefined),
    finishRequested = useRef(false);
  const retryFinish = useRef<() => void>(() => {}),
    retryFinishWanted = useRef(false);
  const lifecycle = useRef({ restore, autoResume, verifyIdentity });
  lifecycle.current = { restore, autoResume, verifyIdentity };
  const generation = useRef(0),
    identityBlocked = useRef(false),
    autoAttempted = useRef(false);
  const releaseLease = useRef<(() => void) | undefined>(undefined);
  const stopDrain = useRef<Promise<void>>(Promise.resolve());
  const identityRequest = useRef<Promise<boolean> | undefined>(undefined);
  const localFailure = useRef(false),
    liveWanted = useRef(false),
    liveAttempt = useRef(0),
    emergencyParts = useRef<Blob[]>([]);
  function show(next: ClassroomDraft) {
    data.current = next;
    if (mounted.current && !identityBlocked.current) setDraft({ ...next });
  }
  function persist(patch: Partial<ClassroomDraft> = {}) {
    if (!data.current) return;
    const next = { ...data.current, ...patch, lastActiveAt: new Date().toISOString() };
    show(next);
    sync.current?.update(next);
    write.current = write.current.then(() => classroomCache.save(next)).then(() => {});
    void write.current.catch(() => {
      if (mounted.current) {
        localFailure.current = true;
        setError('本地保存失败，请立即结束并下载录音。');
      }
    });
  }
  function makeSync(next: ClassroomDraft) {
    sync.current = createClassroomSync(next, (value) => {
      if (data.current?.id === value.id) show({ ...data.current, workspaceId: value.workspaceId });
    });
  }
  useEffect(() => {
    const recordingClock = clock.current,
      lifetime = generation;
    mounted.current = true;
    const version = ++generation.current;
    const entry = new URL(window.location.href),
      legacy = entry.pathname === '/classroom' && entry.searchParams.get('legacy') === '1',
      requestedId = legacy ? null : entry.searchParams.get('recover');
    setCourseId(entry.pathname === '/classroom' ? (entry.searchParams.get('course') ?? '') : '');
    setTitle(
      (value) =>
        value ||
        classroomTitle(
          '',
          new Date(),
          initialLocale.current,
          Intl.DateTimeFormat().resolvedOptions().timeZone,
        ),
    );
    device.current = 'device:' + (localStorage.getItem('sushua.classroom-device') ?? uuidv7());
    localStorage.setItem('sushua.classroom-device', device.current.slice(7));
    void courseRequest<{ items: CourseSummary[] }>('')
      .then((r) => setCourses(r.items.filter((c) => !c.archived)))
      .catch(() => {});
    const recoverStored = async (stored: ClassroomDraft[]) => {
      if (!mounted.current || version !== generation.current) return;
      stored.sort((a, b) => (b.lastActiveAt ?? b.createdAt).localeCompare(a.lastActiveAt ?? a.createdAt));
      setRecoveries(stored);
      if (data.current || starting.current) return;
      const landing = !legacy && ['/', '/home', '/classroom'].includes(entry.pathname);
      const recovered = requestedId
        ? stored.find((d) => d.id === requestedId)
        : landing
          ? stored.find(canContinueRecording)
          : undefined;
      if (recovered) {
        await lifecycle.current.restore(recovered);
        if (entry.pathname !== '/classroom') router.replace(`/classroom?recover=${recovered.id}`);
        void lifecycle.current.autoResume();
      }
    };
    void readSiteAiStatus()
      .then(async (status) => {
        if (!mounted.current || version !== generation.current) return;
        owner.current = status.learnerId;
        if (!requestedId)
          void readLearningContinuity(status.learnerId)
            .then((s) => {
              if (mounted.current && !preferencesTouched.current && s.preferences.value.noteDetail)
                setSettings((old) => ({ ...old, detail: s.preferences.value.noteDetail! }));
            })
            .catch(() => {});
        await recoverStored([
          ...(await classroomCache.list(status.learnerId)),
          ...(await classroomCache.list(device.current)),
        ]);
      })
      .catch(async () => recoverStored(await classroomCache.list(device.current)))
      .catch(() => setError('此浏览器无法保存录音，请换用支持本地存储的浏览器。'))
      .finally(() => {
        if (mounted.current) setReady(true);
      });
    return () => {
      mounted.current = false;
      lifetime.current++;
      protection.current?.dispose();
      recordingClock.pause();
      liveWanted.current = false;
      const active = live.current;
      live.current = undefined;
      void active?.finish();
      void microphone.current?.stop();
      if (media.current && media.current.state !== 'inactive') media.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
      if (meter.current?.state !== 'closed') void meter.current?.close().catch(() => {});
      void stopDrain.current
        .then(() => write.current)
        .catch(() => {})
        .finally(() => {
          if (!starting.current) {
            releaseLease.current?.();
            releaseLease.current = undefined;
          }
        });
    };
    // Startup runs once per document, independently of route changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (library.learnerId && owner.current && library.learnerId !== owner.current)
      void lifecycle.current.verifyIdentity();
  }, [library.learnerId]);
  useEffect(() => {
    const returned = () => {
      if (document.visibilityState === 'hidden') {
        autoAttempted.current = false;
        return;
      }
      void lifecycle.current.verifyIdentity().then((valid) => {
        if (valid) void lifecycle.current.autoResume();
      });
    };
    document.addEventListener('visibilitychange', returned);
    document.addEventListener('resume', returned);
    window.addEventListener('pageshow', returned);
    window.addEventListener('focus', returned);
    return () => {
      document.removeEventListener('visibilitychange', returned);
      document.removeEventListener('resume', returned);
      window.removeEventListener('pageshow', returned);
      window.removeEventListener('focus', returned);
    };
  }, []);
  function verifyIdentity(): Promise<boolean> {
    identityRequest.current ??= (async () => {
      try {
        const status = await readSiteAiStatus();
        if (!mounted.current) return false;
        const current = data.current;
        const switched = !!owner.current && owner.current !== status.learnerId;
        if (
          switched ||
          (current && !current.ownerId.startsWith('device:') && current.ownerId !== status.learnerId)
        ) {
          identityBlocked.current = true;
          generation.current++;
          autoAttempted.current = true;
          setDraft(undefined);
          setRecoveries([]);
          setCourseId('');
          setCourse(undefined);
          protection.current?.dispose();
          clock.current.pause();
          detachLive();
          if (media.current && media.current.state !== 'inactive') media.current.stop();
          await stopDrain.current;
          await write.current.catch(() => {});
          if (localFailure.current) {
            setPhase('stopped');
            setError('本地保存失败，请保持页面打开并下载录音。');
            return false;
          }
          if (!starting.current) {
            releaseLease.current?.();
            releaseLease.current = undefined;
          }
          data.current = undefined;
          sync.current = undefined;
          media.current = undefined;
          setPhase('idle');
          setTime(0);
          setLines([]);
          setCloud('');
          setError(
            current ? '学习身份已变化，原录音已保留，请回到原账号继续。' : '学习身份已变化，请重新开始录音。',
          );
          setRecoveries(await classroomCache.list(status.learnerId).catch(() => []));
        }
        owner.current = status.learnerId;
        identityBlocked.current = false;
        if (current?.ownerId === status.learnerId) setDraft({ ...current });
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      identityRequest.current = undefined;
    });
    return identityRequest.current;
  }
  async function autoResume() {
    const current = data.current;
    if (
      !mounted.current ||
      identityBlocked.current ||
      document.visibilityState !== 'visible' ||
      autoAttempted.current ||
      starting.current ||
      finishing.current ||
      !navigator.locks ||
      !current ||
      current.captureIntent !== 'recording' ||
      !canContinueRecording(current)
    )
      return;
    const recorder = media.current;
    if (recorder?.state === 'recording') return;
    autoAttempted.current = true;
    if (!(await verifyIdentity()) || data.current?.id !== current.id) return;
    if (recorder?.state === 'paused' && protection.current?.canResume()) resumeRecording();
    else if (!recorder || recorder.state === 'inactive') await start(true);
  }
  async function openClassroom(id: string | null, selectedCourse: string | null) {
    if (id && data.current?.id !== id) {
      if (media.current && media.current.state !== 'inactive') {
        router.replace(`/classroom?recover=${data.current!.id}`);
        return;
      }
      const learner = owner.current;
      try {
        await stopDrain.current;
        await write.current;
        const stored = [
          ...(await classroomCache.list(learner)),
          ...(await classroomCache.list(device.current)),
        ];
        if (!mounted.current || learner !== owner.current) return;
        if (starting.current || (media.current && media.current.state !== 'inactive')) {
          if (data.current) router.replace(`/classroom?recover=${data.current.id}`);
          return;
        }
        const saved = stored.find((row) => row.id === id);
        if (saved) {
          await restore(saved);
          void autoResume();
        } else setError('本机未找到这节录音，请回到原设备、原浏览器查看。');
      } catch {
        if (mounted.current && learner === owner.current) setError('本机录音记录暂时无法读取，请重试。');
      }
    } else if (!data.current && selectedCourse) setCourseId(selectedCourse);
  }
  useEffect(() => {
    if (!courseId) {
      setCourse(undefined);
      return;
    }
    let alive = true;
    void courseRequest<CourseDetail>(courseId)
      .then((c) => {
        if (alive) setCourse(c);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [courseId]);
  useEffect(() => {
    if (!['recording', 'paused', 'interrupted'].includes(phase)) return;
    return guardRecordingNavigation(() => protection.current?.checkpoint(), { persistent: true });
  }, [phase]);
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused' && phase !== 'interrupted') return;
    const timer = setInterval(() => {
      const ms = clock.current.milliseconds();
      setTime(ms);
      if (data.current) data.current.durationMs = ms;
      if (phase === 'recording' && analyser.current) {
        const values = new Uint8Array(analyser.current.fftSize);
        analyser.current.getByteTimeDomainData(values);
        setLevel(
          Math.min(100, Math.sqrt(values.reduce((s, v) => s + (v - 128) ** 2, 0) / values.length) * 5),
        );
      }
      if (ms >= COURSE_LIMITS.durationMs) stopAfter.current();
    }, 200);
    return () => clearInterval(timer);
  }, [phase]);
  function detachLive() {
    liveAttempt.current++;
    liveWanted.current = false;
    setLiveStatus('waiting');
    const current = live.current;
    live.current = undefined;
    const workspaceId = data.current?.workspaceId,
      id = data.current?.id;
    liveDrain.current = Promise.all([current?.finish(), microphone.current?.stop()])
      .then(() => {
        if (workspaceId && id)
          void courseRequest(workspaceId, `sessions/${id}/summaries`, {}).catch(() => {});
      })
      .catch(() => {
        if (mounted.current) setError('部分实时内容尚未同步，已保存在本机。');
      });
    microphone.current = undefined;
  }
  const materialController = useClassroomMaterials(
    draft,
    async () => {
      await authorize();
      await sync.current!.ensure();
      return { draft: data.current!, sync: sync.current! };
    },
    async (files) => {
      const saving = write.current.then(async () => {
        for (const file of files) {
          const d = data.current!;
          await classroomCache.attachment({
            id: uuidv7(),
            ownerId: d.ownerId,
            recordingId: d.id,
            name: file.name,
            blob: file,
          });
        }
      });
      write.current = saving.catch(() => {});
      await saving;
    },
  );
  async function authorize() {
    const current = data.current;
    const learner = await ensureSiteAiConsent();
    if (!current || data.current?.id !== current.id || identityBlocked.current)
      throw Error('录音尚未准备好。');
    if (data.current.ownerId.startsWith('device:')) {
      write.current = write.current.then(async () => {
        if (data.current?.ownerId.startsWith('device:')) {
          show(await classroomCache.claim(data.current, learner));
          makeSync(data.current!);
        }
      });
      await write.current;
    } else if (learner !== data.current.ownerId) throw Error('学习身份已变化，请回到原账号同步。');
    owner.current = learner;
    return learner;
  }
  async function startLive() {
    if (liveWanted.current || live.current) return;
    const attempt = ++liveAttempt.current;
    persist({ liveUsed: true });
    liveWanted.current = true;
    setLiveStatus('starting');
    setError('');
    try {
      if (meter.current) await resumeLiveAudio(meter.current);
      await authorize();
      const record = await sync.current!.ensure();
      if (data.current?.nextLiveSequence === undefined) {
        let cursor = 0;
        do {
          const view = await courseRequest<{
            transcript: Array<{ sequence: number }>;
            transcriptNextCursor?: number;
          }>(record.workspaceId, `sessions/${record.id}?transcriptCursor=${cursor}`);
          liveSequence.current = Math.max(
            liveSequence.current,
            ...view.transcript.map((s) => s.sequence + 1),
          );
          if (view.transcriptNextCursor === undefined) break;
          cursor = view.transcriptNextCursor;
        } while (cursor <= COURSE_LIMITS.maxSequence);
        liveSequence.current = Math.max(
          liveSequence.current,
          await nextProgressiveSequence(record.workspaceId, record.id),
        );
        persist({ nextLiveSequence: liveSequence.current });
      }
      if (
        attempt !== liveAttempt.current ||
        !liveWanted.current ||
        !stream.current ||
        media.current?.state === 'inactive'
      )
        return;
      const announced = new Set<number>();
      const current = createLiveSession({
        initialSequence: liveSequence.current,
        clock: () => clock.current.milliseconds() / 1000,
        post: async (wav, seq, range) => {
          if (!mounted.current || data.current?.id !== record.id) return '';
          if (range)
            try {
              await write.current;
              const { delivered } = await queueProgressiveSlice(
                record.workspaceId,
                record.id,
                wav,
                seq,
                Math.round(range.startSeconds * 1000),
                Math.round(range.endSeconds * 1000),
              );
              void delivered
                .then(() => {
                  if (mounted.current && live.current === current) setLiveStatus('active');
                })
                .catch((error) => {
                  if (!mounted.current || live.current !== current) return;
                  setLiveStatus('waiting');
                  const code = (error as { code?: string }).code;
                  if (
                    code &&
                    [
                      'energy_insufficient',
                      'energy_confirmation_required',
                      'account_banned',
                      'authentication_required',
                    ].includes(code)
                  ) {
                    detachLive();
                    setError((error as Error).message + ' 录音继续保存在本机。');
                  }
                });
            } catch (error) {
              const code = (error as { code?: string }).code;
              if (
                code &&
                [
                  'energy_insufficient',
                  'energy_confirmation_required',
                  'account_banned',
                  'authentication_required',
                ].includes(code)
              ) {
                detachLive();
                setError((error as Error).message + ' 录音继续保存在本机。');
              }
              throw error;
            }
          return '';
        },
        onChange: (notes) => {
          liveSequence.current = Math.max(liveSequence.current, ...notes.map((n) => n.sequence + 1));
          persist({ nextLiveSequence: liveSequence.current });
          for (const note of notes) announced.add(note.sequence);
          if (mounted.current)
            setLines((old) =>
              [...old.filter((n) => !announced.has(n.sequence)), ...notes].sort(
                (a, b) => a.sequence - b.sequence,
              ),
            );
        },
      });
      live.current = current;
      if (media.current?.state === 'paused') void current.pause();
      const handle = await attachLiveMicrophone(
        stream.current,
        (pcm) => {
          if (live.current === current) current.push(pcm);
        },
        meter.current,
      );
      if (live.current !== current || attempt !== liveAttempt.current) {
        void current.finish();
        void handle.stop();
        return;
      }
      microphone.current = handle;
      setLiveStatus('active');
    } catch (e) {
      if (attempt === liveAttempt.current) {
        detachLive();
        setError((e as Error).message + ' 录音仍会保存。');
      }
    }
  }
  async function recoverLive() {
    if (media.current?.state !== 'recording') return;
    if (!live.current) {
      await startLive();
      return;
    }
    try {
      if (meter.current) await resumeLiveAudio(meter.current);
      const d = data.current;
      if (d?.workspaceId) {
        await flushProgressiveSlices(d.workspaceId, d.id);
        if (mounted.current) setLiveStatus('active');
      }
    } catch {
      if (mounted.current) setLiveStatus('waiting');
    }
  }
  useEffect(() => {
    if (phase !== 'recording') return;
    const retry = () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) void recoverLive();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
    // Reconnect only on lifecycle events, using the current recording handles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);
  async function finish() {
    if (finishing.current || !data.current || identityBlocked.current) return;
    finishRequested.current = true;
    autoAttempted.current = true;
    finishing.current = true;
    setPhase('syncing');
    setError('');
    const finishingId = data.current.id;
    try {
      if (!releaseLease.current) releaseLease.current = await acquireRecordingLease();
      persist({ captureIntent: 'finished', interrupted: false });
      await stopDrain.current;
      await liveDrain.current;
      await materialController.flush();
      await write.current;
      await authorize();
      sync.current!.update(data.current!);
      persist({ finishSubmitted: true });
      await write.current;
      const result = await sync.current!.finish();
      setCloud('正在整理已同步内容');
      setRecoveries((rows) => rows.filter((row) => row.id !== finishingId));
      if (mounted.current && data.current?.id === finishingId) {
        data.current = undefined;
        setDraft(undefined);
        setPhase('idle');
        router.push(`/classroom/${result.id}`);
      }
      releaseLease.current?.();
      releaseLease.current = undefined;
    } catch (e) {
      const failure = e as Error & { code?: string; status?: number };
      retryFinishWanted.current = failure.code === 'connection_failed' || (failure.status ?? 0) >= 500;
      setCloud(localFailure.current ? '录音尚未完整保存，请下载备份' : '录音已保存');
      setError(failure.code === 'connection_failed' || (failure.status ?? 0) >= 500 ? '' : failure.message);
      setPhase('stopped');
    } finally {
      finishing.current = false;
    }
  }
  async function start(continuing = false) {
    if (starting.current || identityBlocked.current || finishing.current) return;
    if (media.current?.state === 'recording' || media.current?.state === 'paused') return;
    const previous = continuing ? data.current : undefined;
    if (continuing && (!previous || !canContinueRecording(previous))) return;
    if (!continuing && data.current && canContinueRecording(data.current)) return;
    const version = generation.current;
    starting.current = true;
    setPhase('starting');
    setError('');
    let acquired: MediaStream | undefined;
    let completeStop = () => {};
    try {
      if (!navigator.mediaDevices || typeof MediaRecorder === 'undefined')
        throw Error('此浏览器不支持录音，请使用其他浏览器或导入音频。');
      if (!releaseLease.current) releaseLease.current = await acquireRecordingLease();
      if (!mounted.current || version !== generation.current) return;
      acquired = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current || version !== generation.current) {
        acquired.getTracks().forEach((t) => t.stop());
        return;
      }
      await stopDrain.current;
      await write.current;
      await liveDrain.current;
      const saved = previous ? await classroomCache.parts(previous.id, previous.ownerId) : [];
      if (
        saved.some((p, i) => p.sequence !== i) ||
        (previous?.expectedParts !== undefined && saved.length !== previous.expectedParts)
      )
        throw Error('录音尚未保存完整，请先下载备份。');
      const mime = [
        ...(previous ? [previous.mime] : []),
        'audio/webm;codecs=opus',
        'audio/mp4',
        'audio/webm',
      ].find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = new MediaRecorder(
        acquired,
        mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined,
      );
      const initial: ClassroomDraft = previous
        ? {
            ...previous,
            stopped: false,
            interrupted: false,
            expectedParts: undefined,
            segments: [
              ...(previous.segments ?? [{ sequence: 0, mime: previous.mime }]).filter(
                (s) => s.sequence < saved.length,
              ),
              { sequence: saved.length, mime: recorder.mimeType },
            ],
          }
        : {
            id: uuidv7(),
            notebookId: uuidv7(),
            ownerId: owner.current || device.current,
            title: classroomTitle(
              title,
              new Date(),
              uiText.locale,
              Intl.DateTimeFormat().resolvedOptions().timeZone,
            ),
            courseId: courseId || null,
            settings,
            ...(multilingualAudioEnabled() ? { audioSourceLanguage } : {}),
            materials: materials.map((documentVersionId) => ({ workspaceId: courseId, documentVersionId })),
            marks: [],
            cards: [],
            mime: recorder.mimeType,
            durationMs: 0,
            nextLiveSequence: 0,
            createdAt: new Date().toISOString(),
            stopped: false,
          };
      initial.captureIntent = 'recording';
      initial.lastActiveAt = new Date().toISOString();
      if (!mounted.current || version !== generation.current) {
        acquired.getTracks().forEach((t) => t.stop());
        return;
      }
      await classroomCache.save(initial);
      if (!mounted.current || version !== generation.current) {
        acquired.getTracks().forEach((track) => track.stop());
        await classroomCache.save(
          previous ?? { ...initial, captureIntent: 'paused', stopped: true, expectedParts: 0 },
        );
        return;
      }
      show(initial);
      makeSync(initial);
      sequence.current = saved.length;
      liveSequence.current = initial.nextLiveSequence ?? 0;
      emergencyParts.current = [];
      finishRequested.current = false;
      localFailure.current = false;
      media.current = recorder;
      stream.current = acquired;
      setLines([]);
      setCloud('录音保存在本机');
      stopDrain.current = new Promise<void>((resolve) => {
        completeStop = resolve;
      });
      recorder.ondataavailable = (e) => {
        if (!e.data.size || !data.current) return;
        emergencyParts.current.push(e.data);
        const parts = recordingUploadParts(
            e.data.type ? e.data : new Blob([e.data], { type: recorder.mimeType }),
          ),
          first = sequence.current,
          through = clock.current.milliseconds();
        sequence.current += parts.length;
        write.current = write.current.then(async () => {
          for (const [index, blob] of parts.entries()) {
            const d = { ...data.current!, durationMs: through };
            const part = await classroomCache.putPart(d, first + index, blob);
            if (first === 0 && index === 0) {
              trackLearningEvent('recording_started', d.id);
              trackLearningEvent('core_task_started', `recording:${d.id}`);
            }
            if (!d.ownerId.startsWith('device:'))
              void sync.current
                ?.enqueue(part)
                .then(() => {
                  if (mounted.current) setCloud('录音片段已同步');
                })
                .catch(() => {
                  if (mounted.current) setCloud('已存本机，待同步');
                });
          }
        });
        void write.current.catch(() => {
          localFailure.current = true;
          if (mounted.current) setError('本地保存失败，请保持页面打开并下载录音。');
        });
      };
      recorder.onstop = () => {
        protection.current?.dispose();
        if (!finishRequested.current && mounted.current) detachLive();
        clock.current.pause();
        const ms = Math.min(COURSE_LIMITS.durationMs, clock.current.milliseconds());
        persist({
          durationMs: ms,
          stopped: true,
          expectedParts: sequence.current,
          ...(!finishRequested.current ? { interrupted: true } : {}),
        });
        acquired!.getTracks().forEach((t) => t.stop());
        if (meter.current?.state !== 'closed') void meter.current?.close().catch(() => {});
        completeStop();
        if (mounted.current && !identityBlocked.current) {
          setTime(ms);
          setPhase('stopped');
          if (finishRequested.current) void finish();
          else {
            setCloud('录音已中断，已录内容保留在本机，可继续录音或整理。');
            void lifecycle.current.autoResume();
          }
        }
      };
      recorder.onerror = () => {
        finishRequested.current = false;
        clock.current.pause();
        if (recorder.state !== 'inactive') recorder.stop();
      };
      recorder.start(5000);
      clock.current.start(initial.durationMs);
      setPhase('recording');
      protection.current = protectRecording({
        recorder,
        stream: acquired,
        checkpoint: () => persist({ durationMs: clock.current.milliseconds() }),
        interrupt: () => {
          if (recorder.state !== 'recording') return;
          clock.current.pause();
          recorder.pause();
          void live.current?.pause();
          persist({ durationMs: clock.current.milliseconds(), interrupted: true });
          if (mounted.current) {
            setTime(clock.current.milliseconds());
            setPhase('interrupted');
            setCloud('收音暂时中断，麦克风恢复后会自动继续。');
          }
        },
        ended: () => {
          finishRequested.current = false;
          clock.current.pause();
          if (recorder.state !== 'inactive') recorder.stop();
        },
        resume: () => {
          void lifecycle.current.verifyIdentity().then((valid) => {
            if (valid) resumeRecording();
          });
        },
        returned: () => {
          if (mounted.current) setTime(clock.current.milliseconds());
          if (recorder.state === 'recording' && meter.current)
            void resumeLiveAudio(meter.current).catch(() => {
              if (mounted.current) setError('实时转写待恢复，本机录音继续保存。');
            });
        },
      });
      if (typeof AudioContext !== 'undefined') {
        try {
          const ctx = new AudioContext();
          meter.current = ctx;
          await ctx.resume();
          const a = ctx.createAnalyser();
          a.fftSize = 256;
          ctx.createMediaStreamSource(acquired).connect(a);
          analyser.current = a;
        } catch {
          /* recording is independent of its meter */
        }
      }
      if (mounted.current && recorder.state !== 'inactive') void startLive();
    } catch (e) {
      completeStop();
      acquired?.getTracks().forEach((t) => t.stop());
      if (mounted.current && version === generation.current) {
        autoAttempted.current = true;
        setError(
          (e as Error).name === 'NotAllowedError'
            ? '请允许使用麦克风，或导入音频文件。'
            : (e as Error).message,
        );
        setPhase(previous ? 'stopped' : 'idle');
      }
    } finally {
      starting.current = false;
      if (
        !mounted.current ||
        version !== generation.current ||
        !media.current ||
        media.current.state === 'inactive'
      ) {
        releaseLease.current?.();
        releaseLease.current = undefined;
      }
    }
  }
  function stop() {
    generation.current++;
    protection.current?.cancelAutoResume();
    finishRequested.current = true;
    autoAttempted.current = true;
    if (media.current && media.current.state !== 'inactive')
      persist({ interrupted: false, captureIntent: 'finished' });
    detachLive();
    clock.current.pause();
    if (media.current && media.current.state !== 'inactive') media.current.stop();
    else void finish();
  }
  useEffect(() => {
    if (phase !== 'stopped' || !retryFinishWanted.current) return;
    const retry = () => {
      if (navigator.onLine !== false) retryFinish.current();
    };
    window.addEventListener('online', retry);
    const timer = setTimeout(retry, 10000);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [phase]);
  retryFinish.current = () => void finish();
  stopAfter.current = stop;
  function resumeRecording() {
    if (
      !mounted.current ||
      finishRequested.current ||
      identityBlocked.current ||
      data.current?.captureIntent === 'paused' ||
      !protection.current?.canResume()
    )
      return;
    try {
      media.current!.resume();
    } catch {
      setError('麦克风尚未恢复，请点击继续录音。');
      return;
    }
    clock.current.resume();
    if (live.current) live.current.resume();
    else void startLive();
    setPhase('recording');
    setCloud('录音保存在本机');
    persist({ interrupted: false, captureIntent: 'recording' });
  }
  async function pause() {
    const recorder = media.current;
    if (!recorder || recorder.state === 'inactive') {
      await start(true);
      return;
    }
    if (recorder.state === 'recording') {
      protection.current?.cancelAutoResume();
      autoAttempted.current = false;
      clock.current.pause();
      setTime(clock.current.milliseconds());
      recorder.pause();
      recorder.requestData();
      void live.current?.pause();
      setPhase('paused');
      persist({ durationMs: clock.current.milliseconds(), captureIntent: 'paused', interrupted: false });
      return;
    }
    if (!protection.current?.canResume()) {
      if (stream.current?.getAudioTracks().some((t) => t.readyState === 'ended')) {
        recorder.stop();
        setError('麦克风已断开，请点击继续录音重新连接。');
      } else setError('麦克风尚未恢复，请回到此页面并检查麦克风权限。');
      return;
    }
    setError('');
    persist({ captureIntent: 'recording' });
    resumeRecording();
    protection.current.check();
  }

  function mark(type: 'important' | 'question') {
    if (data.current)
      persist({
        marks: [...data.current.marks, timedClassMark(type, clock.current.milliseconds() / 1000, uuidv7())],
      });
  }
  async function download() {
    if (!data.current) return;
    await write.current.catch(() => {});
    const d = data.current;
    let parts = await classroomCache.parts(d.id, d.ownerId).catch(() => []);
    const first = d.segments?.at(-1)?.sequence ?? 0;
    if (
      emergencyParts.current.reduce((n, b) => n + b.size, 0) >
      parts.filter((p) => p.sequence >= first).reduce((n, p) => n + p.size, 0)
    ) {
      const memory = emergencyParts.current.flatMap(recordingUploadParts);
      parts = [
        ...parts.filter((p) => p.sequence < first),
        ...memory.map((blob, i) => ({ sequence: first + i, blob })),
      ] as typeof parts;
    }
    const segments = recordingSegments(parts, d.segments ?? [{ sequence: 0, mime: d.mime }]);
    let blob: Blob, name: string;
    if (segments.length > 1) {
      const { zipSync } = await import('fflate');
      const files: Record<string, Uint8Array> = {};
      for (const [i, s] of segments.entries())
        files[`录音-${i + 1}.${s.mime.includes('mp4') ? 'm4a' : 'webm'}`] = new Uint8Array(
          await new Blob(s.parts.map((p) => p.blob)).arrayBuffer(),
        );
      blob = new Blob([new Uint8Array(zipSync(files, { level: 0 }))], { type: 'application/zip' });
      name = d.title + '.zip';
    } else {
      blob = new Blob(
        parts.map((p) => p.blob),
        { type: segments[0]?.mime ?? d.mime },
      );
      name = d.title + ((segments[0]?.mime ?? d.mime).includes('mp4') ? '.m4a' : '.webm');
    }
    const url = URL.createObjectURL(blob),
      a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function restore(value: ClassroomDraft) {
    if (data.current?.id === value.id) return;
    try {
      await write.current;
    } catch {
      setError('录音尚未完整保存，请先下载备份。');
      return;
    }
    setError('');
    setCourseId(value.courseId ?? '');
    setTitle(value.title);
    setSettings(value.settings);
    setAudioSourceLanguage(value.audioSourceLanguage ?? 'auto');
    setMaterials(
      value.materials.filter((m) => m.workspaceId === value.courseId).map((m) => m.documentVersionId),
    );
    const recovered = {
      ...value,
      stopped: true,
      interrupted: value.captureIntent === 'paused' ? false : value.interrupted || !value.stopped,
    };
    show(recovered);
    makeSync(recovered);
    clock.current.start(value.durationMs);
    clock.current.pause();
    setTime(value.durationMs);
    finishRequested.current = value.captureIntent === 'finished' || !!value.finishSubmitted;
    autoAttempted.current = false;
    setPhase(value.captureIntent === 'paused' ? 'paused' : 'stopped');
    setCloud(
      value.captureIntent === 'paused'
        ? '录音已暂停'
        : recovered.interrupted
          ? '上次录音已中断，已恢复本机内容，可继续录音或整理。'
          : '已恢复本机录音，尚未全部同步',
    );
  }

  return {
    ready,
    courses,
    courseId,
    setCourseId,
    title,
    setTitle,
    preferencesTouched,
    audioSourceLanguage,
    setAudioSourceLanguage,
    course,
    materials,
    setMaterials,
    settings,
    setSettings,
    draft,
    recoveries,
    phase,
    time,
    level,
    cloud,
    error,
    liveStatus,
    lines,
    materialController,
    localFailure,
    clock,
    data,
    persist,
    start,
    stop,
    pause,
    finish,
    download,
    restore,
    recoverLive,
    openClassroom,
    mark,
  };
}
