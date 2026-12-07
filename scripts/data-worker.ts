import {loadEnvConfig} from '@next/env';
import {startDataWorker} from '../src/features/data-management/worker';
loadEnvConfig(process.cwd(),true,{info(){},error(){}});
const worker=startDataWorker();
let closing=false;
async function close(){if(closing)return;closing=true;await worker.close();process.exit(0);}
process.on('SIGINT',()=>void close());process.on('SIGTERM',()=>void close());
