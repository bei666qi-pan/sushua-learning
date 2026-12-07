import type {Locale} from '@/i18n/locale';

export const guideIds = ['classroom', 'materials', 'practice'] as const;
export type GuideId = typeof guideIds[number];
type Guide = {title: string; summary: string; steps: string[]; action: string; href: string};
export type DiscoveryCopy = {
  label: string; title: string; description: string; start: string; guidesTitle: string;
  banks: string; banksDescription: string; viewBanks: string; practice: string;
  subjects: string; stages: string; questions: string; empty: string; unavailable: string; pageUnavailable: string; previous: string; next: string;
  language: string; home: string; privacy: string; skip: string; guides: Record<GuideId, Guide>;
};

/** Public product copy: reviewed against the product handbook, never learner data. */
export const discoveryCopy: Record<Locale, DiscoveryCopy> = {
  'zh-CN': {
    label: '你的 AI 学习空间', title: 'AI 学习工具：课堂笔记、练习与复习', description: '速刷帮你记录课堂、整理学习资料，并生成笔记和练习，让学习与复习衔接起来。',
    start: '开始学习', guidesTitle: '从这里开始', banks: '公开题库', banksDescription: '找到适合自己的公开题库，直接开始练习。', viewBanks: '浏览题库', practice: '开始练习',
    subjects: '学科', stages: '适用阶段', questions: '道题', empty: '这个语言暂时没有公开题库。', unavailable: '题库简介暂不可用。', pageUnavailable: '页面不存在。', previous: '上一页', next: '下一页', language: '语言', home: '产品介绍', privacy: '隐私说明', skip: '跳到主要内容',
    guides: {
      classroom: {title: '课堂录音与笔记', summary: '记录课堂、查看实时转写，课后整理笔记并回看录音。', steps: ['开始上课并允许麦克风，实时查看课堂转写并标记重点。', '课后整理笔记，按需要回看原话、录音和自己的记录。', '从笔记中继续提问、练习和复习。'], action: '开始上课', href: '/classroom'},
      materials: {title: '整理学习资料', summary: '导入文件、照片、文字或支持的链接，生成笔记与练习。', steps: ['导入文件、照片、文字或支持的分享链接。', '选择生成练习题、总结笔记，或两者一起生成。', '在课程中阅读笔记、核对原文，并继续学习。'], action: '导入资料', href: '/upload'},
      practice: {title: '练习与复习', summary: '使用自己的资料或公开题库练习，再通过错题与闪卡复习。', steps: ['使用自己的资料生成练习，或选择公开题库直接练习。', '作答后查看讲解、核对来源，并按需要继续提问。', '通过闪卡、错题和已有复习内容巩固所学。'], action: '浏览公开题库', href: '/explore'},
    },
  },
  'zh-Hant': {
    label: '你的 AI 學習空間', title: 'AI 學習工具：課堂筆記、練習與複習', description: '速刷幫你記錄課堂、整理學習資料，並產生筆記和練習，連接學習與複習。',
    start: '開始學習', guidesTitle: '從這裡開始', banks: '公開題庫', banksDescription: '找到適合自己的公開題庫，直接開始練習。', viewBanks: '瀏覽題庫', practice: '開始練習',
    subjects: '學科', stages: '適用階段', questions: '道題', empty: '這個語言暫時沒有公開題庫。', unavailable: '題庫簡介暫時無法使用。', pageUnavailable: '找不到這個頁面。', previous: '上一頁', next: '下一頁', language: '語言', home: '產品介紹', privacy: '隱私說明', skip: '跳到主要內容',
    guides: {
      classroom: {title: '課堂錄音與筆記', summary: '記錄課堂、查看即時轉寫，課後整理筆記並回聽錄音。', steps: ['開始上課並允許麥克風，即時查看課堂轉寫並標記重點。', '課後整理筆記，按需要回看原話、錄音和自己的記錄。', '從筆記中繼續提問、練習和複習。'], action: '開始上課', href: '/classroom'},
      materials: {title: '整理學習資料', summary: '匯入檔案、照片、文字或支援的連結，產生筆記與練習。', steps: ['匯入檔案、照片、文字或支援的分享連結。', '選擇產生練習題、總結筆記，或兩者一起產生。', '在課程中閱讀筆記、核對原文，並繼續學習。'], action: '匯入資料', href: '/upload'},
      practice: {title: '練習與複習', summary: '使用自己的資料或公開題庫練習，再透過錯題與閃卡複習。', steps: ['使用自己的資料產生練習，或選擇公開題庫直接練習。', '作答後查看講解、核對來源，並按需要繼續提問。', '透過閃卡、錯題和已有複習內容鞏固所學。'], action: '瀏覽公開題庫', href: '/explore'},
    },
  },
  en: {
    label: 'Your AI learning space', title: 'AI study tools for class notes and practice', description: 'Record classes, organize learning materials, and create notes and practice questions with StudySwoop.',
    start: 'Start learning', guidesTitle: 'Explore how it works', banks: 'Public question banks', banksDescription: 'Find a public question bank and start practicing.', viewBanks: 'Explore question banks', practice: 'Start practice',
    subjects: 'Subject', stages: 'Study level', questions: 'questions', empty: 'There are no public question banks in this language yet.', unavailable: 'This question bank is unavailable.', pageUnavailable: 'This page could not be found.', previous: 'Previous', next: 'Next', language: 'Language', home: 'About', privacy: 'Privacy', skip: 'Skip to main content',
    guides: {
      classroom: {title: 'Class recordings and notes', summary: 'Record a class, follow the live transcript, and organize notes afterwards.', steps: ['Start a class, allow microphone access, follow the live transcript, and mark key points.', 'After class, organize notes and revisit the transcript, recording, and your own highlights.', 'Ask questions, practice, and review from your notes.'], action: 'Record a class', href: '/classroom'},
      materials: {title: 'Organize learning materials', summary: 'Turn files, photos, text, and supported links into notes and practice.', steps: ['Import files, photos, text, or supported sharing links.', 'Choose practice questions, summary notes, or both.', 'Read notes, check the original material, and continue learning in your course.'], action: 'Import materials', href: '/upload'},
      practice: {title: 'Practice and review', summary: 'Practice with your materials or public question banks, then review mistakes and flashcards.', steps: ['Generate practice from your materials or start with a public question bank.', 'After answering, read explanations, check sources, and ask follow-up questions.', 'Reinforce what you have learned with flashcards, mistakes, and available review material.'], action: 'Explore question banks', href: '/explore'},
    },
  },
  ja: {
    label: 'AI と学ぶスペース', title: 'AI 学習ツール：授業ノート・練習・復習', description: 'さくまなで授業を録音し、学習資料を整理して、ノートや練習問題を作成できます。',
    start: '学習を始める', guidesTitle: '使い方', banks: '公開問題集', banksDescription: '自分に合った公開問題集を見つけて、すぐに練習できます。', viewBanks: '問題集を見る', practice: '練習を始める',
    subjects: '教科', stages: '学習段階', questions: '問', empty: 'この言語の公開問題集はまだありません。', unavailable: 'この問題集は表示できません。', pageUnavailable: 'ページが見つかりません。', previous: '前へ', next: '次へ', language: '言語', home: 'サービス紹介', privacy: 'プライバシー', skip: '本文へ移動',
    guides: {
      classroom: {title: '授業の録音とノート', summary: '授業を記録し、リアルタイムの文字起こしを確認して、あとからノートを整理。', steps: ['授業を開始してマイクを許可し、文字起こしを確認して要点を記録します。', '授業後はノートを整理し、発言・録音・自分のメモを振り返れます。', 'ノートから質問、練習、復習に進めます。'], action: '授業を記録', href: '/classroom'},
      materials: {title: '学習資料の整理', summary: 'ファイル、写真、テキストや対応リンクからノートと練習問題を作成。', steps: ['ファイル、写真、テキスト、対応する共有リンクを取り込みます。', '練習問題、要約ノート、または両方を選びます。', 'コースでノートを読み、原文を確認しながら学習を続けます。'], action: '資料を取り込む', href: '/upload'},
      practice: {title: '練習と復習', summary: '自分の資料や公開問題集で練習し、間違えた問題やカードで復習。', steps: ['自分の資料から練習問題を作るか、公開問題集を選びます。', '回答後に解説と出典を確認し、必要に応じて質問できます。', 'フラッシュカードや間違えた問題などで復習できます。'], action: '公開問題集を見る', href: '/explore'},
    },
  },
  ko: {
    label: '나만의 AI 학습 공간', title: 'AI 학습 도구: 수업 노트와 연습, 복습', description: '쏙공부에서 수업을 녹음하고 자료를 정리해 노트와 연습 문제를 만들 수 있습니다.',
    start: '학습 시작', guidesTitle: '이렇게 시작하세요', banks: '공개 문제집', banksDescription: '나에게 맞는 공개 문제집을 찾아 바로 연습하세요.', viewBanks: '문제집 둘러보기', practice: '연습 시작',
    subjects: '과목', stages: '학습 단계', questions: '문항', empty: '이 언어의 공개 문제집이 아직 없습니다.', unavailable: '이 문제집을 볼 수 없습니다.', pageUnavailable: '페이지를 찾을 수 없습니다.', previous: '이전', next: '다음', language: '언어', home: '서비스 소개', privacy: '개인정보', skip: '본문으로 이동',
    guides: {
      classroom: {title: '수업 녹음과 노트', summary: '수업을 녹음하고 실시간 전사를 확인한 뒤 노트를 정리하세요.', steps: ['수업을 시작하고 마이크를 허용한 뒤 실시간 전사를 보며 핵심 내용을 표시합니다.', '수업 후 노트를 정리하고 원문, 녹음, 직접 기록한 내용을 다시 볼 수 있습니다.', '노트에서 질문하고 연습하며 복습할 수 있습니다.'], action: '수업 녹음', href: '/classroom'},
      materials: {title: '학습 자료 정리', summary: '파일, 사진, 텍스트와 지원하는 링크로 노트와 연습 문제를 만드세요.', steps: ['파일, 사진, 텍스트 또는 지원하는 공유 링크를 가져옵니다.', '연습 문제, 요약 노트 또는 둘 다 선택합니다.', '강좌에서 노트를 읽고 원문을 확인하며 학습을 이어 갑니다.'], action: '자료 가져오기', href: '/upload'},
      practice: {title: '연습과 복습', summary: '내 자료나 공개 문제집으로 연습하고 틀린 문제와 플래시카드로 복습하세요.', steps: ['내 자료로 연습 문제를 만들거나 공개 문제집으로 시작합니다.', '답을 제출한 뒤 해설과 출처를 확인하고 추가 질문을 할 수 있습니다.', '플래시카드와 틀린 문제 등으로 학습 내용을 복습합니다.'], action: '공개 문제집 보기', href: '/explore'},
    },
  },
  es: {
    label: 'Tu espacio de aprendizaje con IA', title: 'Herramientas de estudio con IA: apuntes y práctica', description: 'Graba clases, organiza materiales y crea apuntes y ejercicios con Estudio Ágil.',
    start: 'Empezar a estudiar', guidesTitle: 'Descubre cómo funciona', banks: 'Bancos de preguntas públicos', banksDescription: 'Encuentra un banco de preguntas público y empieza a practicar.', viewBanks: 'Explorar bancos de preguntas', practice: 'Empezar a practicar',
    subjects: 'Asignatura', stages: 'Nivel de estudio', questions: 'preguntas', empty: 'Todavía no hay bancos de preguntas públicos en este idioma.', unavailable: 'Este banco de preguntas no está disponible.', pageUnavailable: 'No se encontró esta página.', previous: 'Anterior', next: 'Siguiente', language: 'Idioma', home: 'Acerca del producto', privacy: 'Privacidad', skip: 'Ir al contenido principal',
    guides: {
      classroom: {title: 'Grabaciones de clase y apuntes', summary: 'Graba la clase, sigue la transcripción en directo y organiza tus apuntes después.', steps: ['Inicia una clase, permite el acceso al micrófono, consulta la transcripción y marca los puntos clave.', 'Después, organiza los apuntes y vuelve a la transcripción, la grabación y tus propias notas.', 'Haz preguntas, practica y repasa desde tus apuntes.'], action: 'Grabar una clase', href: '/classroom'},
      materials: {title: 'Organizar materiales de estudio', summary: 'Crea apuntes y ejercicios a partir de archivos, fotos, texto y enlaces compatibles.', steps: ['Importa archivos, fotos, texto o enlaces compartidos compatibles.', 'Elige preguntas de práctica, apuntes de resumen o ambos.', 'Lee los apuntes, consulta el material original y continúa en tu curso.'], action: 'Importar materiales', href: '/upload'},
      practice: {title: 'Práctica y repaso', summary: 'Practica con tus materiales o bancos públicos y repasa con errores y fichas.', steps: ['Genera ejercicios con tus materiales o comienza con un banco de preguntas público.', 'Después de responder, consulta las explicaciones y fuentes y haz más preguntas si lo necesitas.', 'Refuerza lo aprendido con fichas, errores y los contenidos de repaso disponibles.'], action: 'Explorar bancos públicos', href: '/explore'},
    },
  },
};
