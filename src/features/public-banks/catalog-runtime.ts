import {siteEnergyUnlimited} from '@/features/energy/server';
import {getDb} from '@/lib/db';
import {backfillCatalog} from './catalog-store';
import {processCatalogJob} from './catalog-worker';
import {catalogAvailable,catalogModel} from './catalog-model';

declare global {var __sushuaCatalogLoop:ReturnType<typeof setTimeout>|undefined;}
export function startCatalogRuntime(){
 if(globalThis.__sushuaCatalogLoop)return;
 let cursor=0;
 const tick=async()=>{
  let delay=15000;
  try{
   const db=getDb();cursor=backfillCatalog(db,cursor,25);
   // Do not consume task attempts while disabled, unconfigured or over budget.
   if(catalogAvailable(await siteEnergyUnlimited())&&await processCatalogJob(db,catalogModel))delay=1000;
  }catch(error){console.error('public_bank_catalog_tick_failed',error instanceof Error?error.message:'error');}
  finally{globalThis.__sushuaCatalogLoop=setTimeout(()=>void tick(),delay);globalThis.__sushuaCatalogLoop.unref();}
 };
 globalThis.__sushuaCatalogLoop=setTimeout(()=>void tick(),1000);globalThis.__sushuaCatalogLoop.unref();
}
