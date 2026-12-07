'use client';
import React, { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { v7 as uuidv7 } from 'uuid';
import { Mic, Star, HelpCircle, Camera, MessageSquare, ArrowLeft, Paperclip, X } from 'lucide-react';
import { useUiText } from '@/i18n/text';
import { AudioSourceLanguageSelect } from '@/features/audio/source-language-select';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ClassroomStudy } from './classroom-study';
import { ClassroomRecordingPanel } from './classroom-recording-panel';
import { ClassroomMaterialPicker } from './classroom-materials';
import { useClassroomRecording } from './classroom-recording-session';
import { canContinueRecording } from './classroom-model';
import { timeLabel } from './progressive-model';
import { NoteSettingsPanel } from './note-settings-panel';
import { CourseLoading } from './common';

export function ClassroomV2() {
  const uiText = useUiText(),
    router = useRouter(),
    params = useSearchParams();
  const session = useClassroomRecording();
  const photo = useRef<HTMLInputElement>(null),
    [materialsOpen, setMaterialsOpen] = useState(false);
  const requestedId = params.get('recover'),
    requestedCourse = params.get('course');
  const open = useRef(session?.openClassroom);
  open.current = session?.openClassroom;
  useEffect(() => {
    if (session?.ready) void open.current?.(requestedId, requestedCourse);
  }, [session?.ready, requestedId, requestedCourse]);
  if (!session || (requestedId && session.draft?.id !== requestedId && !session.error))
    return <CourseLoading />;
  const {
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
    mark,
  } = session;
  const resumable = !!draft && canContinueRecording(draft);
  const recording = phase === 'recording' || phase === 'paused' || phase === 'interrupted';
  const draftCourseTitle = courses.find((c) => c.id === draft?.courseId)?.title ?? uiText('未归类课堂');
  return (
    <main className="v2-classroom classroom-recording-page">
      <header>
        <a
          href="/home"
          aria-label={uiText('返回今日学习')}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
              return;
            event.preventDefault();
            router.push('/home');
          }}
        >
          <ArrowLeft size={18} />
        </a>
      </header>
      {error && (
        <p role="alert" className="nb-error">
          {uiText.error(error)}
        </p>
      )}
      {!draft ? (
        <section className="v2-class-setup">
          <span className="v2-class-icon">
            <Mic size={30} />
          </span>
          <h1>{uiText('开始上课')}</h1>
          <div className="v2-form">
            <FieldGroup className="classroom-setup-fields">
              <Field>
                <FieldLabel htmlFor="classroom-course">
                  {uiText('课程')}
                  <span className="course-settings-optional">{uiText('选填')}</span>
                </FieldLabel>
                <Select
                  value={courseId || 'unassigned'}
                  disabled={phase === 'starting'}
                  onValueChange={(value) => {
                    setCourseId(value === 'unassigned' ? '' : value);
                    setMaterials([]);
                  }}
                >
                  <SelectTrigger id="classroom-course" aria-label={uiText('课程')}>
                    <SelectValue>
                      {courses.find((item) => item.id === courseId)?.title ?? uiText('稍后归类')}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="unassigned">{uiText('稍后归类')}</SelectItem>
                      {courses.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.title}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="classroom-title">
                  {uiText('本节名称')}
                  <span className="course-settings-optional">{uiText('选填')}</span>
                </FieldLabel>
                <Input
                  id="classroom-title"
                  aria-label={uiText('本节课名称')}
                  placeholder={uiText('留空则自动命名')}
                  value={title}
                  maxLength={100}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
            </FieldGroup>
            <details className="classroom-more">
              <summary>{uiText('更多设置')}</summary>
              <NoteSettingsPanel
                courseId={courseId}
                initial={courseId ? undefined : settings}
                onChange={(next) => {
                  preferencesTouched.current = true;
                  setSettings(next);
                }}
              />
              {course?.documents
                .filter((d) => d.mode !== 'question_bank')
                .map((d) => (
                  <label className="v2-material-choice" key={d.id}>
                    <input
                      type="checkbox"
                      checked={materials.includes(d.versionId)}
                      disabled={materials.length >= 9 && !materials.includes(d.versionId)}
                      onChange={(e) =>
                        setMaterials((old) =>
                          e.target.checked ? [...old, d.versionId] : old.filter((id) => id !== d.versionId),
                        )
                      }
                    />
                    {d.title}
                  </label>
                ))}
            </details>
            <AudioSourceLanguageSelect
              value={audioSourceLanguage}
              onChange={setAudioSourceLanguage}
              disabled={phase === 'starting'}
            />
            <Button size="lg" disabled={phase === 'starting'} onClick={() => void start()}>
              <Mic />
              {phase === 'starting' ? uiText('正在打开麦克风…') : uiText('开始录音')}
            </Button>
          </div>
          {recoveries.length > 0 && (
            <div className="classroom-recoveries">
              <h2>{uiText('本机待同步')}</h2>
              {recoveries.map((d) => (
                <Button key={d.id} variant="outline" onClick={() => void restore(d)}>
                  {d.title} · {timeLabel(d.durationMs)}
                </Button>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="v2-class-session">
          <div className="v2-class-title">
            <h1 title={draft.title}>{draft.title}</h1>
            <span title={draftCourseTitle}>{draftCourseTitle}</span>
          </div>
          <ClassroomRecordingPanel
            phase={phase}
            time={time}
            level={level}
            resumable={resumable}
            saveFailed={localFailure.current}
            notice={
              localFailure.current
                ? recording
                  ? '录音尚未完整保存，请保持页面打开，结束后下载备份。'
                  : '录音尚未完整保存，请保持页面打开并下载备份。'
                : draft.interrupted
                  ? phase === 'interrupted'
                    ? '收音暂时中断，麦克风恢复后会自动继续。'
                    : '已录内容保留在本机'
                  : cloud
            }
            onPause={() => void pause()}
            onStop={stop}
            onResume={() => void start(true)}
            onSync={() => void finish()}
            onDownload={() => void download()}
          />

          {recording && (
            <>
              <div className="classroom-live-status" role="status">
                <span>
                  {uiText(
                    phase !== 'recording'
                      ? '转写已暂停'
                      : liveStatus === 'active'
                        ? '实时转写中'
                        : liveStatus === 'starting'
                          ? '正在连接转写…'
                          : '转写待恢复',
                  )}
                </span>
                {liveStatus === 'waiting' && phase === 'recording' && (
                  <Button variant="ghost" onClick={() => void recoverLive()}>
                    {uiText('恢复转写')}
                  </Button>
                )}
              </div>
              <div className="v2-class-actions">
                <Button variant="outline" onClick={() => mark('important')}>
                  <Star />
                  {uiText('重点')}
                </Button>
                <Button variant="outline" onClick={() => mark('question')}>
                  <HelpCircle />
                  {uiText('没听懂')}
                </Button>
                <Button
                  variant="outline"
                  disabled={draft.cards.length >= 200}
                  onClick={() =>
                    persist({
                      cards: [
                        ...draft.cards,
                        {
                          id: uuidv7(),
                          kind: 'text',
                          seconds: clock.current.milliseconds() / 1000,
                          quote: '',
                          text: '',
                        },
                      ],
                    })
                  }
                >
                  <MessageSquare />
                  {uiText('随手记')}
                </Button>
                <Button
                  variant="outline"
                  disabled={materialController.count >= 9}
                  onClick={() => photo.current?.click()}
                >
                  <Camera />
                  {uiText('拍照')}
                </Button>
                <Button variant="outline" onClick={() => setMaterialsOpen(true)}>
                  <Paperclip />
                  {uiText('课件')}
                  {materialController.count ? ` · ${materialController.count}` : ''}
                </Button>
                <input
                  ref={photo}
                  hidden
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => {
                    void materialController.addFiles(Array.from(e.target.files ?? []));
                    e.target.value = '';
                  }}
                />
              </div>
            </>
          )}
          {draft.marks.length > 0 && (
            <div className="classroom-mark-list">
              {draft.marks.map((m) => (
                <span key={m.id}>
                  {m.type === 'question' ? <HelpCircle size={14} /> : <Star size={14} />}{' '}
                  {timeLabel(m.seconds * 1000)} · {m.text}
                </span>
              ))}
            </div>
          )}
          <ClassroomMaterialPicker
            open={materialsOpen}
            onOpenChange={setMaterialsOpen}
            controller={materialController}
            courseId={courseId}
            documents={course?.documents ?? []}
            disabled={!recording}
          />
          {materialController.error && (
            <p className="nb-error" role="alert">
              {materialController.error}
            </p>
          )}
          {!!materialController.rows.length && (
            <button
              type="button"
              className="classroom-material-summary"
              onClick={() => setMaterialsOpen(true)}
            >
              <Paperclip size={16} />
              <span>{materialController.rows.map((row) => row.title).join('、')}</span>
            </button>
          )}
          {Object.entries(materialController.errors).some(([, message]) => message) && (
            <p className="nb-error" role="alert">
              {uiText('有课件尚未同步，已存本机。')}
              <Button variant="ghost" onClick={() => setMaterialsOpen(true)}>
                {uiText('查看课件')}
              </Button>
            </p>
          )}
          {!!draft.cards.length && (
            <section className="classroom-personal-notes" aria-label={uiText('个人笔记')}>
              <h2>{uiText('个人笔记')}</h2>
              {draft.cards.map((card) => (
                <Field className="classroom-personal-note" key={card.id}>
                  <div className="classroom-personal-note-heading">
                    <FieldLabel htmlFor={`classroom-card-${card.id}`}>
                      {uiText('随手记 ·')}
                      {timeLabel(card.seconds * 1000)}
                    </FieldLabel>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={phase === 'syncing'}
                      aria-label={uiText('删除随手记：{v0}', { v0: String(timeLabel(card.seconds * 1000)) })}
                      onClick={() => persist({ cards: data.current!.cards.filter((c) => c.id !== card.id) })}
                    >
                      <X />
                    </Button>
                  </div>
                  <Textarea
                    id={`classroom-card-${card.id}`}
                    autoFocus={!card.text}
                    placeholder={uiText('记下自己的理解或疑问…')}
                    value={card.text}
                    disabled={phase === 'syncing'}
                    maxLength={2000}
                    onChange={(e) =>
                      persist({
                        cards: data.current!.cards.map((c) =>
                          c.id === card.id ? { ...c, text: e.target.value } : c,
                        ),
                      })
                    }
                  />
                </Field>
              ))}
            </section>
          )}
          {draft.workspaceId && (
            <ClassroomStudy
              key={`${draft.ownerId}:${draft.id}`}
              workspaceId={draft.workspaceId}
              sessionId={draft.id}
              learnerId={draft.ownerId}
              enabled
              paused={phase !== 'recording'}
              lines={lines}
            />
          )}
        </section>
      )}
    </main>
  );
}
