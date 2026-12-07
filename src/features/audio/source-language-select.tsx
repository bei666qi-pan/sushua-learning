'use client';
import React from 'react';
import {useLanguage} from '@/i18n/client';
import type {Locale} from '@/i18n/locale';
import {audioSourceLanguages, type AudioSourceLanguage} from './source-language';

const copy:Record<Locale,{label:string;auto:string}>={
 'zh-CN':{label:'音频语言',auto:'自动识别'},'zh-Hant':{label:'音訊語言',auto:'自動辨識'},en:{label:'Audio language',auto:'Detect automatically'},
 ja:{label:'音声の言語',auto:'自動検出'},ko:{label:'오디오 언어',auto:'자동 감지'},es:{label:'Idioma del audio',auto:'Detectar automáticamente'},
};
const names:Record<Exclude<AudioSourceLanguage,'auto'>,string>={zh:'中文',en:'English',ja:'日本語',ko:'한국어',es:'Español'};
export function AudioSourceLanguageSelect({value,onChange,disabled=false}:{value:AudioSourceLanguage;onChange:(value:AudioSourceLanguage)=>void;disabled?:boolean}){
 const {preferences,multilingualAudioEnabled}=useLanguage(),labels=copy[preferences.uiLocale];
 if(!multilingualAudioEnabled)return null;
 return <label className="audio-language-select">{labels.label}<select disabled={disabled} value={value} onChange={event=>onChange(event.target.value as AudioSourceLanguage)}>{audioSourceLanguages.map(language=><option key={language} value={language}>{language==='auto'?labels.auto:names[language]}</option>)}</select></label>;
}
