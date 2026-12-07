import {isLocale, type Locale} from '@/i18n/locale';

type Copy={sources:string;annotations:string;handwriting:string;understanding:string;originals:string;notes:string;visual:string;noteImage:string;page:(n:number)=>string};
const copies:Record<Locale,Copy>={
 'zh-CN':{sources:'来源',annotations:'批注',handwriting:'手写笔记',understanding:'我的理解',originals:'手写原稿见笔记下载包。',notes:'笔记',visual:'学习图解',noteImage:'笔记图片',page:n=>`第 ${n} 页`},
 'zh-Hant':{sources:'來源',annotations:'批註',handwriting:'手寫筆記',understanding:'我的理解',originals:'手寫原稿收錄於下載檔案。',notes:'筆記',visual:'學習圖解',noteImage:'筆記圖片',page:n=>`第 ${n} 頁`},
 en:{sources:'Sources',annotations:'Annotations',handwriting:'Handwritten notes',understanding:'My understanding',originals:'Handwritten originals are included in the download.',notes:'Notes',visual:'Learning visual',noteImage:'Note image',page:n=>`Page ${n}`},
 ja:{sources:'出典',annotations:'注釈',handwriting:'手書きメモ',understanding:'自分の理解',originals:'手書きの原稿はダウンロードに含まれています。',notes:'ノート',visual:'学習図解',noteImage:'ノートの画像',page:n=>`${n} ページ`},
 ko:{sources:'출처',annotations:'주석',handwriting:'손글씨 메모',understanding:'나의 이해',originals:'손글씨 원본이 다운로드에 포함되어 있습니다.',notes:'노트',visual:'학습 그림',noteImage:'노트 이미지',page:n=>`${n}페이지`},
 es:{sources:'Fuentes',annotations:'Anotaciones',handwriting:'Notas manuscritas',understanding:'Mi interpretación',originals:'Los originales manuscritos están incluidos en la descarga.',notes:'Apuntes',visual:'Ilustración de estudio',noteImage:'Imagen de los apuntes',page:n=>`Página ${n}`},
};
export function exportCopy(locale?:string):Copy{return copies[isLocale(locale)?locale:'zh-CN'];}
