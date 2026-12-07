import pg from 'pg';
import {createClient} from 'redis';
async function health(){
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:5000});
const redis=createClient({url:process.env.REDIS_URL,socket:{connectTimeout:5000,reconnectStrategy:false}});
redis.on('error',()=>{});
try{
 await pool.query('SELECT 1');await redis.connect();if(await redis.ping()!=='PONG')throw Error('redis');process.kill(1,0);
 if(process.argv.includes('--web')){const response=await fetch('http://127.0.0.1:3000/api/health',{signal:AbortSignal.timeout(3000)});if(!response.ok||!(await response.json()).ok)throw Error('web');}
}catch{process.exitCode=1;}finally{await pool.end();if(redis.isOpen)await redis.quit();}

}
void health().catch(()=>{process.exitCode=1;});
