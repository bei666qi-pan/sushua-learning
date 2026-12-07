"use client";
import {useUiText} from '@/i18n/text';


import React, { KeyboardEvent, useEffect, useId, useRef, useState } from "react";

export type StudySelectOption = { value: string; label: string; disabled?: boolean };

export function StudySelect({ ariaLabel, className = "", disabled = false, options, value, onChange }: {
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
  options: StudySelectOption[];
  value: string;
  onChange: (value: string) => void;
}) {
 const uiText = useUiText();

  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);

  useEffect(() => {
    function close(event: MouseEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  function move(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape") { setOpen(false); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const enabled = options.filter((option) => !option.disabled);
    const current = enabled.findIndex((option) => option.value === value);
    const next = event.key === "ArrowDown" ? (current + 1) % enabled.length : (current - 1 + enabled.length) % enabled.length;
    if (enabled.length) onChange(enabled[next].value);
  }

  return <div ref={root} className={`study-select ${className}`}>
    <button type="button" className="study-select-trigger" disabled={disabled} aria-label={ariaLabel} aria-haspopup="listbox" aria-controls={`${id}-listbox`} aria-expanded={open} onClick={() => setOpen((current) => !current)} onKeyDown={move}>
      <span>{selected?.label ?? uiText("请选择")}</span>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    {open ? <div id={`${id}-listbox`} role="listbox" aria-label={ariaLabel} className="study-select-menu">
      {options.map((option) => <button key={option.value} type="button" role="option" aria-selected={option.value === value} disabled={option.disabled} className="study-select-option" onClick={() => { onChange(option.value); setOpen(false); }}>
        <span>{option.label}</span>{option.value === value ? <span aria-hidden="true">✓</span> : null}
      </button>)}
    </div> : null}
  </div>;
}
