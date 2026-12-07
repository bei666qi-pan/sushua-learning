import {consoleRead} from '@/features/admin/console-server';
export const dynamic='force-dynamic';
export async function GET(){let enabled=false;try{if(process.env.UMAMI_URL&&process.env.UMAMI_WEBSITE_ID)enabled=(await consoleRead('settings',{days:1,page:1,state:'',type:''})).analyticsEnabled===true;}catch{}return Response.json({enabled},{headers:{'cache-control':'no-store'}});}
