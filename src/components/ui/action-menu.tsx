'use client';

import * as React from 'react';
import {DropdownMenu} from 'radix-ui';
import {cn} from '@/lib/utils';

/** Shared disclosure for actions; Radix owns focus, dismissal and collision handling. */
export function ActionMenu({trigger,children,align='end',onCloseAutoFocus}:{trigger:React.ReactElement;children:React.ReactNode;align?:'start'|'end';onCloseAutoFocus?:React.ComponentProps<typeof DropdownMenu.Content>['onCloseAutoFocus']}){
 return <DropdownMenu.Root><DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content className="learning-action-menu" align={align} sideOffset={6} collisionPadding={12} onCloseAutoFocus={event=>{if(document.querySelector('[role="dialog"]'))event.preventDefault();onCloseAutoFocus?.(event);}}><DropdownMenu.Group>{children}</DropdownMenu.Group></DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>;
}

export function ActionMenuItem({className,...props}:React.ComponentProps<typeof DropdownMenu.Item>){
 return <DropdownMenu.Item className={cn('learning-action-menu-item',className)} {...props}/>;
}
