import type {Locale} from './locale';
const english: Record<string, string> = {
  invalid_request: 'Check your input and try again.',
  invalid_locale: 'Choose a supported language.',
  forbidden: 'You do not have access to this action.',
  not_found: 'This content is unavailable or you do not have access.',
  authentication_required: 'Sign in again to continue.',
  learner_changed: 'Your account changed. Return to the original account to sync your draft.',
  identity_changed: 'Your account changed. Reopen this page to continue.',
  version_conflict: 'This content changed elsewhere. Your draft is preserved; reload or save a copy.',
  energy_insufficient: 'Not enough energy. You can still use your existing learning content.',
  ai_consent_required: 'Review the AI notice before continuing.',
  rate_limited: 'Too many requests. Please wait and try again.',
  feedback_rate_limited: 'Too many submissions. Please try again in an hour.',
  INVALID_EMAIL_OR_PASSWORD: 'Incorrect username or password.',
  USER_ALREADY_EXISTS: 'This username is already taken.',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'This username is already taken.',
  PASSWORD_TOO_SHORT: 'Use at least 8 characters for your password.',
};
export function englishError(code: unknown, status: number) {
  if (typeof code === 'string' && english[code]) return english[code];
  if (status === 401) return 'Sign in again to continue.';
  if (status === 429) return 'Too many requests. Please wait and try again.';
  if (status === 413) return 'This file is too large. Choose a smaller file.';
  return 'Could not complete this request. Please try again.';
}

const messages: Record<Exclude<Locale, 'en' | 'zh-CN'>, Record<string,string>> = {
  'zh-Hant': {generic:'操作未完成，請重試。',signIn:'請重新登入後繼續。',rate:'請求過多，請稍後再試。',large:'檔案太大，請選擇較小的檔案。',energy:'體力不足，已有的學習內容仍可使用。',conflict:'內容已在其他地方變更。草稿已保留，請重新載入或另存。',input:'請檢查輸入後重試。'},
  ja: {generic:'処理を完了できませんでした。もう一度お試しください。',signIn:'続けるには、もう一度ログインしてください。',rate:'リクエストが多すぎます。しばらくしてからお試しください。',large:'ファイルが大きすぎます。小さいファイルを選択してください。',energy:'体力が不足しています。保存済みの学習内容は引き続き利用できます。',conflict:'内容が別の場所で変更されました。下書きは保存されています。再読み込みするか、コピーを保存してください。',input:'入力内容を確認して、もう一度お試しください。'},
  ko: {generic:'요청을 완료하지 못했습니다. 다시 시도해 주세요.',signIn:'계속하려면 다시 로그인해 주세요.',rate:'요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',large:'파일이 너무 큽니다. 더 작은 파일을 선택해 주세요.',energy:'체력이 부족합니다. 저장된 학습 콘텐츠는 계속 사용할 수 있습니다.',conflict:'다른 곳에서 내용이 변경되었습니다. 초안은 보존되었으니 새로고침하거나 복사본을 저장해 주세요.',input:'입력 내용을 확인하고 다시 시도해 주세요.'},
  es: {generic:'No se pudo completar la acción. Inténtalo de nuevo.',signIn:'Vuelve a iniciar sesión para continuar.',rate:'Demasiadas solicitudes. Espera un momento y vuelve a intentarlo.',large:'El archivo es demasiado grande. Elige uno más pequeño.',energy:'No tienes suficiente energía. Tu contenido guardado sigue disponible.',conflict:'El contenido cambió en otro lugar. Tu borrador está guardado; vuelve a cargarlo o guarda una copia.',input:'Revisa los datos e inténtalo de nuevo.'},
};
const accountMessages:Record<Exclude<Locale,'en'|'zh-CN'>,Record<string,string>>={
 'zh-Hant':{credentials:'使用者名稱或密碼錯誤。',exists:'此使用者名稱已被使用。',password:'密碼至少需要 8 個字元。',consent:'請先查看 AI 使用說明。',forbidden:'目前無權執行此操作。'},
 ja:{credentials:'ユーザー名またはパスワードが違います。',exists:'このユーザー名は既に使われています。',password:'パスワードは 8 文字以上にしてください。',consent:'続ける前に AI の利用案内を確認してください。',forbidden:'この操作を行う権限がありません。'},
 ko:{credentials:'사용자 이름 또는 비밀번호가 올바르지 않습니다.',exists:'이미 사용 중인 사용자 이름입니다.',password:'비밀번호는 8자 이상이어야 합니다.',consent:'계속하기 전에 AI 이용 안내를 확인해 주세요.',forbidden:'이 작업을 수행할 권한이 없습니다.'},
 es:{credentials:'El nombre de usuario o la contraseña son incorrectos.',exists:'Este nombre de usuario ya está en uso.',password:'La contraseña debe tener al menos 8 caracteres.',consent:'Revisa el aviso de IA antes de continuar.',forbidden:'No tienes permiso para realizar esta acción.'},
};
export function localizedError(locale: Locale, code: unknown, status: number) {
  if (locale === 'en') return englishError(code,status);
  if (locale === 'zh-CN') return '操作未完成，请重试。';
  const accountKey=code==='INVALID_EMAIL_OR_PASSWORD'?'credentials':code==='USER_ALREADY_EXISTS'||code==='USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'?'exists':code==='PASSWORD_TOO_SHORT'?'password':code==='ai_consent_required'?'consent':code==='forbidden'?'forbidden':undefined;
  if(accountKey)return accountMessages[locale][accountKey];
  const key = status===401||code==='authentication_required'?'signIn':status===429||code==='rate_limited'?'rate':status===413?'large':code==='energy_insufficient'?'energy':code==='version_conflict'||code==='learner_changed'||code==='identity_changed'?'conflict':code==='invalid_request'||code==='invalid_locale'?'input':'generic';
  return messages[locale][key];
}
export function isLocalizedError(locale:Locale,text:string){
 if(locale==='en')return Object.values(english).includes(text)||[401,413,429,0].some(status=>englishError(undefined,status)===text);
 if(locale==='zh-CN')return false;
 return Object.values(messages[locale]).includes(text)||Object.values(accountMessages[locale]).includes(text);
}
