import React from 'react';

/** Shared decorative study buddy; the adjacent copy communicates the state. */
export function StudyMascot({smiling=false,failed=false,mood=failed?'confused':'happy'}:{smiling?:boolean;failed?:boolean;mood?:'happy'|'waiting'|'tired'|'confused'}={}) {
  return <svg className="study-mascot" viewBox="0 0 160 144" fill="none" aria-hidden="true" focusable="false">
    <ellipse cx="80" cy="129" rx="43" ry="6" fill="var(--color-pine)" opacity=".09"/>
    <circle cx="80" cy="70" r="57" fill="var(--color-pine-soft)"/>
    <path d="m126 26 2-7 3 7 7 3-7 2-3 7-2-7-7-2Z" fill="var(--color-mark)"/>
    <circle cx="25" cy="79" r="3" fill="var(--color-mark)"/>
    <path d="M72 34c-8-13-20-11-19-4 1 6 12 8 19 4Z" fill="var(--color-pine-soft)" stroke="var(--color-pine)" strokeWidth="2.5"/>
    <path d="M73 35c0-12 8-19 13-15 5 5-3 12-13 15Z" fill="var(--color-pine)"/>
    <path d="M44 111c-13-9-13-23-9-37 5-22 20-37 44-37 29 0 44 22 46 46 2 17-5 29-17 34" fill="var(--color-card)" stroke="var(--color-pine)" strokeWidth="2.5" strokeLinejoin="round"/>
    <ellipse cx="55" cy="119" rx="12" ry="7" fill="var(--color-card)" stroke="var(--color-pine)" strokeWidth="2.5"/>
    <ellipse cx="103" cy="119" rx="12" ry="7" fill="var(--color-card)" stroke="var(--color-pine)" strokeWidth="2.5"/>
    {smiling?<g stroke="var(--color-ink)" strokeWidth="3" strokeLinecap="round"><path d="M54 72q5-7 10 0"/><path d="M89 72q5-7 10 0"/></g>:<><ellipse cx="59" cy="71" rx="3" ry="4" fill="var(--color-ink)"/><ellipse cx="94" cy="71" rx="3" ry="4" fill="var(--color-ink)"/></>}
    <ellipse cx="49" cy="80" rx="7" ry="4" fill="var(--color-bad)" opacity=".2"/>
    <ellipse cx="104" cy="80" rx="7" ry="4" fill="var(--color-bad)" opacity=".2"/>
    <path d={mood==='happy'?'M70 79q7 9 14 0':mood==='tired'?'M73 83h9':'M70 84q7-6 14 0'} stroke="var(--color-ink)" strokeWidth="2.5" strokeLinecap="round"/>
    <rect x="55" y="91" width="49" height="31" rx="7" transform="rotate(-8 55 91)" fill="var(--color-warn-soft)" stroke="var(--color-pine)" strokeWidth="2.5"/>
    {mood==='waiting'?<g stroke="var(--color-pine)" strokeWidth="2.5" strokeLinecap="round"><circle cx="79" cy="101" r="9"/><path d="M79 96v5l4 3"/></g>:mood==='tired'?<g stroke="var(--color-pine)" strokeWidth="2.5"><rect x="65" y="95" width="25" height="13" rx="3"/><path d="M93 99v5M69 99v5"/></g>:<path d={mood==='confused'?'M79 98v7m0 5v1':'m70 102 6 5 11-13'} stroke="var(--color-pine)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>}
    <path d="M39 94c-3 10 5 16 15 9M116 94c3 9-4 14-13 9" fill="var(--color-card)" stroke="var(--color-pine)" strokeWidth="2.5" strokeLinecap="round"/>
  </svg>;
}
