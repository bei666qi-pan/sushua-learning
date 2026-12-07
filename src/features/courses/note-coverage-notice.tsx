
import {useUiText} from '@/i18n/text';
import React from 'react';
import {coverageNotice} from '../documents/coverage-notice';

/** Coverage describes processed pages, not recognition accuracy. */
export function NoteCoverageNotice({coverage,imageSource=false}:{coverage:unknown;imageSource?:boolean}){
 const uiText = useUiText();

 const value=coverage&&typeof coverage==='object'&&!Array.isArray(coverage)?coverage as Record<string,unknown>:{};
 const skipped=typeof value.skippedPages==='number'?value.skippedPages:0,visual=typeof value.visualReviewPages==='number'?value.visualReviewPages:0;
 const partial=skipped||visual?coverageNotice({skippedPages:skipped,visualReviewPages:visual}):'';
 const recognized=imageSource||typeof value.ocrSucceededPages==='number'&&value.ocrSucceededPages>0||Array.isArray(value.pages)&&value.pages.some(page=>page&&typeof page==='object'&&page.status==='ocr');
 if(!partial&&!recognized)return null;
 return <p className="preparation-partial-note" role="status">{partial}{partial&&recognized?' ':''}{recognized?uiText("图文识别可能有误，公式与细节请核对原资料。"):''}</p>;
}
