import {Queue,createNodeRedisClient} from 'bullmq';
import {createClient} from 'redis';
const raw=createClient({url:process.env.REDIS_URL});
const queue=new Queue(process.env.JOB_QUEUE_NAME??'sushua-document',{connection:createNodeRedisClient(raw)});
try{const mode=process.argv[2];if(mode==='pause')await queue.pause();else if(mode==='resume')await queue.resume();else if(mode!=='status')throw Error('invalid_mode');console.log(JSON.stringify({paused:await queue.isPaused(),active:await queue.getActiveCount()}));}finally{await queue.close();if(raw.isOpen)await raw.quit();}
