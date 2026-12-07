import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync,SQLInputValue} from 'node:sqlite';
import {BRAND_TAG,CATALOG_VERSION,hasChineseCatalogLabels,parseCatalog,withBrandTag,type BankLanguage,type Catalog,type CatalogFilters,type CatalogPage,type CatalogStatus} from './catalog';
import type {Locale} from '@/i18n/locale';
export const LEASE_MS=120000;
export type CatalogInput={title:string;questions:{stem:string;options:string[];chapter:string}[]};
export type CatalogJob={bankId:number;fingerprint:string;token:string;input:CatalogInput;parts:Catalog[]};

type Row={bank_id:number;fingerprint:string;version:number;status:CatalogStatus;result_json:string|null;parts_json:string;token:string|null;lease_until:number;attempts:number;next_attempt:number};
export function initCatalog(db:DatabaseSync){
 db.exec(`CREATE TABLE IF NOT EXISTS workspace_publications (workspace_id TEXT PRIMARY KEY, bank_id INTEGER NOT NULL UNIQUE, fingerprint TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS workspace_publication_deleted AFTER DELETE ON banks BEGIN DELETE FROM workspace_publications WHERE bank_id=OLD.id; END;
 CREATE TABLE IF NOT EXISTS bank_catalog (
 bank_id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, version INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', result_json TEXT, parts_json TEXT NOT NULL DEFAULT '[]',
 token TEXT, lease_until INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS bank_catalog_pending ON bank_catalog(status,next_attempt,bank_id);
 CREATE TABLE IF NOT EXISTS public_bank_languages (bank_id INTEGER PRIMARY KEY, language TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS catalog_bank_changed AFTER UPDATE OF title,visibility ON banks
 WHEN OLD.title != NEW.title OR OLD.visibility != NEW.visibility BEGIN DELETE FROM bank_catalog WHERE bank_id=NEW.id; END;
 CREATE TRIGGER IF NOT EXISTS catalog_bank_deleted AFTER DELETE ON banks BEGIN DELETE FROM bank_catalog WHERE bank_id=OLD.id; END;
 CREATE TRIGGER IF NOT EXISTS catalog_language_deleted AFTER DELETE ON banks BEGIN DELETE FROM public_bank_languages WHERE bank_id=OLD.id; END;
 CREATE TRIGGER IF NOT EXISTS catalog_foreign_language_protected BEFORE UPDATE ON bank_catalog
 WHEN OLD.status='ready' AND NEW.status!='ready' AND EXISTS(SELECT 1 FROM public_bank_languages WHERE bank_id=OLD.bank_id AND language!='zh-CN')
 BEGIN SELECT RAISE(IGNORE); END;
 CREATE TRIGGER IF NOT EXISTS catalog_question_inserted AFTER INSERT ON questions BEGIN DELETE FROM bank_catalog WHERE bank_id=NEW.bank_id; END;
 CREATE TRIGGER IF NOT EXISTS catalog_question_updated AFTER UPDATE ON questions BEGIN DELETE FROM bank_catalog WHERE bank_id IN (OLD.bank_id,NEW.bank_id); END;
 CREATE TRIGGER IF NOT EXISTS catalog_question_deleted AFTER DELETE ON questions BEGIN DELETE FROM bank_catalog WHERE bank_id=OLD.bank_id; END;
 CREATE TRIGGER IF NOT EXISTS catalog_language_question_insert AFTER INSERT ON questions BEGIN DELETE FROM public_bank_languages WHERE bank_id=NEW.bank_id; END;
 CREATE TRIGGER IF NOT EXISTS catalog_language_question_update AFTER UPDATE ON questions BEGIN DELETE FROM public_bank_languages WHERE bank_id IN (OLD.bank_id,NEW.bank_id); END;
 CREATE TRIGGER IF NOT EXISTS catalog_language_question_delete AFTER DELETE ON questions BEGIN DELETE FROM public_bank_languages WHERE bank_id=OLD.bank_id; END;`);
 // Historical catalogs predate language metadata. Only assign simplified
 // Chinese when the actual questions have strong script evidence; everything
 // else remains unknown until a source provides its language explicitly.
 const legacy=db.prepare("SELECT b.id FROM banks b LEFT JOIN public_bank_languages l ON l.bank_id=b.id WHERE b.visibility='public' AND l.bank_id IS NULL").all() as {id:number}[];
 for(const {id} of legacy)detectLegacyChinese(db,id);
}
const simplifiedMarkers=new Set([...'这为学题选项确过错问测与从进个还种对发边节习体现国开数复师难历读讲视图线结规证实组会产构应变请备写记时举术无义认详补属总处并关连识风声细盘条猫鱼几']);
function detectLegacyChinese(db:DatabaseSync,id:number){
 const rows=db.prepare('SELECT stem,options_json FROM questions WHERE bank_id=? ORDER BY sort,id LIMIT 16').all(id) as {stem:string;options_json:string}[];
 const text=rows.map(row=>`${row.stem} ${row.options_json}`).join(' ');
 if(/[\u3040-\u30ff\uac00-\ud7af]/u.test(text))return;
 const han=text.match(/\p{Script=Han}/gu)?.length??0,latin=text.match(/[A-Za-z]/g)?.length??0;
 const marks=[...text].filter(char=>simplifiedMarkers.has(char));
 if(han>=25&&han/(han+latin+1)>=0.6&&marks.length>=5&&new Set(marks).size>=3)
  db.prepare("INSERT OR IGNORE INTO public_bank_languages(bank_id,language) VALUES(?,'zh-CN')").run(id);
}
function snapshot(db:DatabaseSync,id:number):{input:CatalogInput;fingerprint:string}|undefined{
 const bank=db.prepare("SELECT title FROM banks WHERE id=? AND visibility='public'").get(id) as {title:string}|undefined;
 if(!bank)return;
 const rows=db.prepare('SELECT stem,options_json,chapter FROM questions WHERE bank_id=? ORDER BY sort,id').all(id) as {stem:string;options_json:string;chapter:string}[];
 const input={title:bank.title,questions:rows.map(r=>({stem:r.stem,options:JSON.parse(r.options_json) as string[],chapter:r.chapter}))};
 return {input,fingerprint:createHash('sha256').update(JSON.stringify(input)).digest('hex')};
}
export function syncCatalogBank(db:DatabaseSync,id:number){
 const source=snapshot(db,id);
 if(!source){db.prepare('DELETE FROM bank_catalog WHERE bank_id=?').run(id);return;}
 detectLegacyChinese(db,id);
 const existing=db.prepare("SELECT c.status,c.result_json,COALESCE(l.language,'unknown') language FROM bank_catalog c LEFT JOIN public_bank_languages l ON l.bank_id=c.bank_id WHERE c.bank_id=?").get(id) as {status:CatalogStatus;result_json:string|null;language:BankLanguage}|undefined;
 let languageRepair=false;
 if(existing?.status==='ready'&&existing.result_json&&(existing.language==='unknown'||existing.language==='zh-CN')){
  try{languageRepair=!hasChineseCatalogLabels(JSON.parse(existing.result_json));}catch{languageRepair=true;}
 }
 if(languageRepair){
  db.prepare("UPDATE bank_catalog SET fingerprint=?,version=?,status='pending',result_json=NULL,parts_json='[]',token=NULL,lease_until=0,attempts=0,next_attempt=0 WHERE bank_id=?").run(source.fingerprint,CATALOG_VERSION,id);
  return;
 }
 db.prepare(`INSERT INTO bank_catalog(bank_id,fingerprint,version) VALUES(?,?,?)
 ON CONFLICT(bank_id) DO UPDATE SET fingerprint=excluded.fingerprint,version=excluded.version,status='pending',
 result_json=NULL,parts_json='[]',token=NULL,lease_until=0,attempts=0,next_attempt=0
 WHERE bank_catalog.fingerprint!=excluded.fingerprint OR bank_catalog.version!=excluded.version`).run(id,source.fingerprint,CATALOG_VERSION);
}
export function backfillCatalog(db:DatabaseSync,afterId=0,limit=50):number {
 const rows=db.prepare("SELECT id FROM banks WHERE visibility='public' AND id>? ORDER BY id LIMIT ?").all(afterId,limit) as {id:number}[];
 for(const {id} of rows)syncCatalogBank(db,id);
 return rows.length===limit?rows[rows.length-1].id:0;
}
function transaction<T>(db:DatabaseSync,run:()=>T):T {db.exec('BEGIN IMMEDIATE');try{const result=run();db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}
export function claimCatalog(db:DatabaseSync,now=Date.now(),bankId?:number):CatalogJob|undefined{
 return transaction(db,()=>{
  db.prepare("UPDATE bank_catalog SET status='failed',token=NULL WHERE status='running' AND lease_until<=? AND attempts>=3").run(now);
  const row=db.prepare(`SELECT c.* FROM bank_catalog c JOIN banks b ON b.id=c.bank_id WHERE b.visibility='public' AND c.attempts<3
   AND ((c.status IN ('pending','paused') AND c.next_attempt<=?) OR (c.status='running' AND c.lease_until<=?))
   AND (? IS NULL OR c.bank_id=?) ORDER BY c.bank_id LIMIT 1`).get(now,now,bankId??null,bankId??null) as Row|undefined;
  if(!row)return;
  const source=snapshot(db,row.bank_id);if(!source)return;
  if(source.fingerprint!==row.fingerprint){syncCatalogBank(db,row.bank_id);return;}
  const token=randomUUID();db.prepare("UPDATE bank_catalog SET status='running',token=?,lease_until=?,attempts=attempts+1 WHERE bank_id=?").run(token,now+LEASE_MS,row.bank_id);
  return {bankId:row.bank_id,fingerprint:row.fingerprint,token,input:source.input,parts:JSON.parse(row.parts_json)};
 });
}
function owns(db:DatabaseSync,job:CatalogJob,now:number):boolean {
 const row=db.prepare("SELECT fingerprint FROM bank_catalog WHERE bank_id=? AND token=? AND status='running' AND lease_until>?").get(job.bankId,job.token,now);
 return row?.fingerprint===job.fingerprint&&snapshot(db,job.bankId)?.fingerprint===job.fingerprint;
}
export function checkpointCatalog(db:DatabaseSync,job:CatalogJob,parts:Catalog[],now=Date.now()):boolean {
 return transaction(db,()=>{if(!owns(db,job,now))return false;
 db.prepare('UPDATE bank_catalog SET parts_json=?,lease_until=?,updated_at=? WHERE bank_id=?').run(JSON.stringify(parts.map(part=>parseCatalog(part))),now+LEASE_MS,now,job.bankId);return true;});
}
export function finishCatalog(db:DatabaseSync,job:CatalogJob,result:Catalog,now=Date.now()):boolean {
 const clean=withBrandTag(parseCatalog(result));
 return transaction(db,()=>{if(!owns(db,job,now))return false;
 db.prepare("UPDATE bank_catalog SET status='ready',result_json=?,parts_json='[]',token=NULL,lease_until=0,updated_at=? WHERE bank_id=?").run(JSON.stringify(clean),now,job.bankId);return true;});
}
export function deferCatalog(db:DatabaseSync,job:CatalogJob,reason:'paused'|'failed',now=Date.now()){
 db.prepare(`UPDATE bank_catalog SET status=CASE WHEN ?='failed' AND attempts>=3 THEN 'failed' ELSE ? END,
 attempts=attempts-?,token=NULL,lease_until=0,next_attempt=?,updated_at=? WHERE bank_id=? AND token=?`).run(reason,reason==='paused'?'paused':'pending',reason==='paused'?1:0,now+(reason==='paused'?60000:30000),now,job.bankId,job.token);
}
export function catalogForBank(db:DatabaseSync,id:number):(Partial<Catalog>&{catalogStatus:CatalogStatus;contentLanguage:BankLanguage})|undefined {
 const row=db.prepare("SELECT c.*,COALESCE(l.language,'unknown') language FROM bank_catalog c JOIN banks b ON b.id=c.bank_id LEFT JOIN public_bank_languages l ON l.bank_id=b.id WHERE c.bank_id=? AND b.visibility='public'").get(id) as (Row&{language:BankLanguage})|undefined;
 if(!row)return;
 const catalog=row.status==='ready'&&row.result_json?withBrandTag(parseCatalog(JSON.parse(row.result_json),row.language)):{tags:[BRAND_TAG]};
 return {...catalog,catalogStatus:row.status,contentLanguage:row.language};
}
function positive(value:number|undefined,fallback:number,max:number){return Number.isFinite(value)&&Number.isInteger(value)&&value!>0?Math.min(value!,max):fallback;}
export function queryCatalog(db:DatabaseSync,filters:CatalogFilters={},locale?:Locale|null):CatalogPage {
 const pageSize=positive(filters.pageSize,24,60),page=positive(filters.page,1,1000000);
 const conditions=["b.visibility='public'", "b.slug != 'demo'"],args:SQLInputValue[]=[];
 // Unknown content is never guessed from a translated catalog title.
 if(locale===null)conditions.push('1=0');
 else if(locale){conditions.push('l.language=?');args.push(locale);}
 const q=filters.q?.trim().slice(0,120).toLocaleLowerCase();
 if(q&&q!==BRAND_TAG.toLocaleLowerCase()){conditions.push("(instr(lower(b.title),?)>0 OR instr(lower(COALESCE(json_extract(c.result_json,'$.displayTitle'),'')),?)>0 OR EXISTS(SELECT 1 FROM json_each(c.result_json,'$.tags') WHERE instr(lower(value),?)>0))");args.push(q,q,q);}
 for(const [field,value] of [['subjects',filters.subject],['stages',filters.stage]] as const){if(value){conditions.push(`EXISTS(SELECT 1 FROM json_each(c.result_json,'$.${field}') WHERE value=?)`);args.push(value);}}
 // A public bank is discoverable only after its user-facing name and taxonomy
 // are ready. Pending rows remain reachable through their direct bank URL, but
 // never occupy the public gallery as anonymous placeholders.
 const from=`FROM banks b JOIN bank_catalog c ON c.bank_id=b.id AND c.status='ready' LEFT JOIN public_bank_languages l ON l.bank_id=b.id WHERE ${conditions.join(' AND ')}`;
 const total=Number(db.prepare(`SELECT count(*) n ${from}`).get(...args)!.n);
 const rows=db.prepare(`SELECT b.slug,b.title,(SELECT count(*) FROM questions WHERE bank_id=b.id) question_count,c.result_json,COALESCE(l.language,'unknown') contentLanguage,
 COALESCE((SELECT status FROM bank_catalog WHERE bank_id=b.id),'pending') catalogStatus ${from} ORDER BY b.id DESC LIMIT ? OFFSET ?`).all(...args,pageSize,(page-1)*pageSize) as {slug:string;title:string;question_count:number;result_json:string|null;catalogStatus:CatalogStatus;contentLanguage:BankLanguage}[];
 return {banks:rows.map(({result_json,...row})=>({...row,...(result_json?withBrandTag(parseCatalog(JSON.parse(result_json),row.contentLanguage)): {tags:[BRAND_TAG]})})),total,page,pageSize};
}
