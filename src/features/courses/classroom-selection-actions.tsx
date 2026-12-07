'use client';

import React, {useEffect, useRef, useState} from 'react';
import {Popover} from 'radix-ui';
import {MessageCircle} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useUiText} from '@/i18n/text';
import type {ClassroomSelection} from './classroom-selection';

export function captureClassroomSelection(root: HTMLElement, selection: Selection | null): ClassroomSelection | undefined {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  const blocks = [...root.querySelectorAll<HTMLElement>('[data-classroom-source]')]
    .filter(block => !block.closest('[hidden]') && range.intersectsNode(block));
  const first = blocks[0], last = blocks.at(-1);
  if (!first || !last || blocks.some(block => block.dataset.sourceReady === 'false' || block.dataset.classroomSource !== first.dataset.classroomSource ||
      block.dataset.sourceId !== first.dataset.sourceId)) return;
  const quote = blocks.map(block => {
    const part = range.cloneRange();
    part.selectNodeContents(block);
    if (block.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
    if (block.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
    return part.toString();
  }).join('\n').trim();
  if (!quote) return;
  const from = Number(first.dataset.sourceIndex), to = Number(last.dataset.sourceIndex);
  if(first.dataset.classroomSource==='organized')return {kind:'organized',editId:first.dataset.sourceId!,from:0,to:0,quote};
  if (first.dataset.classroomSource === 'summary') {
    return {kind: 'summary', summaryId: first.dataset.sourceId!, from, to, quote};
  }
  return {kind: 'transcript', from, to, quote};
}

export function ClassroomSelectionActions({children, disabled, onExplain, onSelectionChange}: {
  children: React.ReactNode;
  disabled?: boolean;
  onExplain: (selection: ClassroomSelection) => void;
  onSelectionChange: (selected: boolean) => void;
}) {
  const uiText = useUiText();
  const root = useRef<HTMLDivElement>(null);
  const anchor = useRef({getBoundingClientRect: () => new window.DOMRect()});
  const [selected, setSelected] = useState<ClassroomSelection>();
  useEffect(() => {
    let frame = 0;
    const read = () => {
      const selection = window.getSelection();
      const next = root.current ? captureClassroomSelection(root.current, selection) : undefined;
      if (next && selection) {
        const rect = selection.getRangeAt(0).getBoundingClientRect();
        anchor.current = {getBoundingClientRect: () => rect};
      }
      setSelected(next);
      onSelectionChange(!!next);
    };
    const change = () => {window.cancelAnimationFrame(frame); frame = window.requestAnimationFrame(read);};
    document.addEventListener('selectionchange', change);
    return () => {window.cancelAnimationFrame(frame); document.removeEventListener('selectionchange', change);};
  }, [onSelectionChange]);
  return <div ref={root} className="classroom-selectable-content">
    {children}
    <Popover.Root open={!!selected} modal={false} onOpenChange={open => {if (!open) {setSelected(undefined); onSelectionChange(false);}}}>
      <Popover.Anchor virtualRef={anchor}/>
      <Popover.Portal>
        <Popover.Content className="classroom-selection-popover" side="bottom" sideOffset={8} collisionPadding={12}
          onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
          onInteractOutside={event => {
            const target = event.target;
            if (target instanceof Element && target.closest('[data-classroom-source]') && root.current?.contains(target)) event.preventDefault();
          }}>
          <Button size="sm" variant="ghost" disabled={disabled || !!selected && selected.quote.length > 2000}
            title={selected && selected.quote.length > 2000 ? uiText('请选择 2000 字以内的内容') : undefined}
            onPointerDown={event => event.preventDefault()}
            onClick={() => {if (selected) {onExplain(selected); setSelected(undefined); onSelectionChange(false);}}}>
            <MessageCircle aria-hidden="true"/>{uiText('解释')}
          </Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </div>;
}
