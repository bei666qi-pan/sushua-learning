import {isLocale, type Locale} from './locale';

/** Display names are localized; storage, hosts and service identities keep their existing names. */
const brands: Record<Locale, {name: string; tagline: string; description: string}> = {
  'zh-CN': {name: '速刷', tagline: '学懂，再记牢。', description: '你的 AI 课程学习空间。整理资料与笔记，理解难点，练习、复习，为考试做好准备。'},
  'zh-Hant': {name: '速刷', tagline: '學懂，再記牢。', description: '你的 AI 課程學習空間。整理資料與筆記，理解難點，練習、複習，為考試做好準備。'},
  en: {name: 'StudySwoop', tagline: 'Understand. Practice. Remember.', description: 'Your AI learning space. Organize course materials, understand difficult concepts, practice and review.'},
  ja: {name: 'さくまな', tagline: '理解して、練習して、覚える。', description: 'AI と学ぶスペース。資料やノートを整理し、難しい内容を理解して、練習と復習をしましょう。'},
  ko: {name: '쏙공부', tagline: '이해하고, 연습하고, 기억하세요.', description: 'AI 학습 공간에서 자료와 노트를 정리하고 어려운 내용을 이해하며 연습하고 복습하세요.'},
  es: {name: 'Estudio Ágil', tagline: 'Comprende, practica y recuerda.', description: 'Tu espacio de aprendizaje con IA. Organiza materiales y apuntes, entiende los temas difíciles, practica y repasa.'},
};

export function brandForLocale(locale?: string) { return brands[isLocale(locale) ? locale : 'zh-CN']; }
export function brandName(locale?: string) { return brandForLocale(locale).name; }

export function localizedManifest(locale: string) {
  const brand = brandForLocale(locale);
  return {
    name: brand.name,
    short_name: brand.name,
    description: brand.description,
    lang: isLocale(locale) ? locale : 'zh-CN',
    start_url: '/',
    display: 'standalone',
    background_color: '#f7f8fa',
    theme_color: '#f7f8fa',
    icons: [
      {src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png'},
      {src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png'},
    ],
  };
}
