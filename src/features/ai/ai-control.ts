import {ProviderCallNotSent} from './model-fallback';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';

export const AI_FEATURES = {
 'learning.visualize':'用图讲解',
 'course.notes':'课程笔记', 'course.chat':'课程答疑', 'course.audio':'课程音频文稿', 'course.tts':'课程语音合成',
 'bank.catalog':'题库分类与命名', 'library.embedding':'资料语义检索',
 'legacy.extract':'题库智能抽取', 'legacy.explain':'题目讲解',
 'question.generate':'资料出题', 'question.validate':'答案独立校验',
 'question.variant':'变式题', 'explanation.generate':'资料辅导',
 'flashcards.generate':'闪卡生成', 'teacher.chat':'老师对话', 'document.parse':'文档解析',
} as const;
export type AiFeature=keyof typeof AI_FEATURES;
export type AiControls={enabled:boolean;features:Record<AiFeature,{enabled:boolean;timeoutMs:number;maxOutputTokens:number}>};
export function defaultAiControls():AiControls {
 return {enabled:true,features:Object.fromEntries(Object.keys(AI_FEATURES).map(key=>[key,{enabled:true,timeoutMs:300000,maxOutputTokens:32768}])) as AiControls['features']};
}
function exact(value:unknown,keys:string[]):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&Object.keys(value).every(key=>keys.includes(key));}
export function parseAiControls(value:unknown):AiControls {
 const migrated=upgradeAiControls(value);
 if(!exact(migrated,['enabled','features'])||typeof migrated.enabled!=='boolean'||!exact(migrated.features,Object.keys(AI_FEATURES)))throw Error('invalid_ai_controls');
 for(const policy of Object.values(migrated.features)){
  if(!exact(policy,['enabled','timeoutMs','maxOutputTokens'])||typeof policy.enabled!=='boolean'
   ||!Number.isInteger(policy.timeoutMs)||Number(policy.timeoutMs)<1000||Number(policy.timeoutMs)>300000
   ||!Number.isInteger(policy.maxOutputTokens)||Number(policy.maxOutputTokens)<128||Number(policy.maxOutputTokens)>131072)throw Error('invalid_ai_controls');
 }
 return structuredClone(migrated) as AiControls;
}
function upgradeAiControls(value:unknown):Record<string,unknown> {
 if(!value||typeof value!=='object'||Array.isArray(value)||!('enabled' in value)||!('features' in value))return value as Record<string,unknown>;
 const source=value as Record<string,unknown>;
 if(!source.features||typeof source.features!=='object'||Array.isArray(source.features))return source;
 const features={...(source.features as Record<string,unknown>)};
 let changed=false;
 if(features['document.vision']!==undefined){
  if(features['document.parse']===undefined)features['document.parse']=features['document.vision'];
  delete features['document.vision'];
  changed=true;
 }
 for(const key of ['course.notes','course.chat','course.audio','course.tts'] as const){if(features[key]===undefined){features[key]=defaultAiControls().features[key];changed=true;}}
 for(const key of ['bank.catalog','library.embedding','learning.visualize'] as const){if(features[key]===undefined){features[key]=defaultAiControls().features[key];changed=true;}}
 return changed?{...source,features}:source;
}
export function resolveAiControl(config:AiControls,feature:AiFeature,maxOutputTokens:number,timeoutMs:number){
 const policy=config.features[feature];
 if(!config.enabled||!policy?.enabled)throw new ProviderCallNotSent('ai_disabled');
 return {maxOutputTokens:Math.min(maxOutputTokens,policy.maxOutputTokens),timeoutMs:Math.min(timeoutMs,policy.timeoutMs)};
}
/** Shared persistent DATA_DIR is required for web and worker processes. No credentials are stored here. */
export function createAiControlStore(directory=process.env.DATA_DIR??join(process.cwd(),'data')){
 const open=()=>{mkdirSync(directory,{recursive:true});const db=new DatabaseSync(join(directory,'ai-controls.db'));db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS ai_controls (id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL, config TEXT NOT NULL); CREATE TABLE IF NOT EXISTS ai_control_history(version INTEGER PRIMARY KEY,config TEXT NOT NULL,created_at TEXT NOT NULL)');return db;};
 const readDb=(db:DatabaseSync)=>{const row=db.prepare('SELECT version,config FROM ai_controls WHERE id=1').get() as {version:number;config:string}|undefined;return row?{version:row.version,config:parseAiControls(JSON.parse(row.config))}:{version:0,config:defaultAiControls()};};
 return {
  history(){const db=open();try{return (db.prepare('SELECT version,config,created_at AS createdAt FROM ai_control_history ORDER BY version DESC LIMIT 100').all() as Array<{version:number;config:string;createdAt:string}>).map(row=>({...row,config:parseAiControls(JSON.parse(row.config))}));}finally{db.close();}},
  read(){const db=open();try{return readDb(db);}finally{db.close();}},
  save(version:number,value:unknown){const config=parseAiControls(value);if(!Number.isSafeInteger(version)||version<0)throw Error('invalid_ai_version');const db=open();try{
   db.exec('BEGIN IMMEDIATE');const previous=readDb(db);if(previous.version!==version)throw Error('ai_version_conflict');if(previous.version>0)db.prepare('INSERT OR IGNORE INTO ai_control_history VALUES(?,?,?)').run(previous.version,JSON.stringify(previous.config),new Date().toISOString());
   db.prepare('INSERT INTO ai_controls(id,version,config) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,config=excluded.config').run(version+1,JSON.stringify(config));db.prepare('INSERT INTO ai_control_history VALUES(?,?,?)').run(version+1,JSON.stringify(config),new Date().toISOString());db.exec('COMMIT');return {version:version+1,config};
  }catch(error){db.exec('ROLLBACK');throw error;}finally{db.close();}},
 };
}
export function readAiControl(feature:AiFeature,maxOutputTokens:number,timeoutMs:number){return resolveAiControl(createAiControlStore().read().config,feature,maxOutputTokens,timeoutMs);}
