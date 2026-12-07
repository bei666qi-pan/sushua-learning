import {randomUUID} from 'node:crypto';
import {getDb} from '@/lib/db';
import {createOperationalEvents,type OperationalEvent} from './events';
export function recordOperationalEvent(event:Omit<OperationalEvent,'id'|'origin'>){try{createOperationalEvents(getDb()).record({...event,id:randomUUID(),origin:'server'});}catch{console.error('operational_event_write_failed');}}
