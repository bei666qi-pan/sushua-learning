'use client';
import {useSyncExternalStore} from 'react';

const serverTimeZone = 'Asia/Shanghai';
const subscribe = () => () => {};

/** Keep server rendering stable, then show timestamps in the device's actual time zone. */
export function useDisplayTimeZone() {
  return useSyncExternalStore(subscribe, () => Intl.DateTimeFormat().resolvedOptions().timeZone || serverTimeZone, () => serverTimeZone);
}
