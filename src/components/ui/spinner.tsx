
import {useUiText} from '@/i18n/text';
import React from 'react';
import {LoaderCircle} from 'lucide-react';
import {cn} from '@/lib/utils';

/** shadcn spinner; surrounding labels own announcements when aria-hidden. */
export function Spinner({className,...props}:React.ComponentProps<'svg'>){
 const uiText = useUiText();

 return <LoaderCircle role="status" aria-label={uiText("正在加载")} className={cn('size-4 shrink-0 animate-spin motion-reduce:animate-none',className)} {...props}/>;
}
