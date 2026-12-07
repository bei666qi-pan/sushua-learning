import {create2048,movesAvailable,type Game2048,type Tile} from './game-2048-model';
export const GAME_2048_KEY='sushua:waiting-2048:v1';
type StorageAccess=Pick<Storage,'getItem'|'setItem'>;
const integer=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
export function restore2048(raw:string|null):{game:Game2048;best:number}|null{
 try{
  if(!raw)return null;
  const saved=JSON.parse(raw),game=saved.game;
  if(saved.version!==1||!game||!Array.isArray(game.tiles)||game.tiles.length<2||game.tiles.length>16||!integer(game.score)||!integer(saved.best)||typeof game.keepPlaying!=='boolean')return null;
  const cells=new Set(),ids=new Set();const tiles:Tile[]=[];
  for(const tile of game.tiles){
   if(!tile||!integer(tile.x)||tile.x>3||!integer(tile.y)||tile.y>3||!integer(tile.id)||!integer(tile.value)||tile.value<2||tile.value>2**50||!Number.isInteger(Math.log2(tile.value)))return null;
   const cell=tile.x+tile.y*4;if(cells.has(cell)||ids.has(tile.id))return null;cells.add(cell);ids.add(tile.id);
   tiles.push({id:tile.id,x:tile.x,y:tile.y,value:tile.value,from:{x:tile.x,y:tile.y}});
  }
  const nextId=Math.max(...tiles.map(t=>t.id))+1;if(!Number.isSafeInteger(nextId))return null;
  const won=tiles.some(t=>t.value>=2048);
  return {game:{tiles,score:game.score,won,over:!movesAvailable(tiles),keepPlaying:won&&game.keepPlaying,nextId,ghosts:[]},best:Math.max(saved.best,game.score)};
 }catch{return null;}
}
export function load2048(storage:()=>StorageAccess=()=>localStorage){
 try{return {...(restore2048(storage().getItem(GAME_2048_KEY))??{game:create2048(),best:0}),available:true};}
 catch{return {game:create2048(),best:0,available:false};}
}
export function save2048(game:Game2048,best:number,storage:()=>StorageAccess=()=>localStorage){
 try{
  const target=storage(),previous=restore2048(target.getItem(GAME_2048_KEY));
  const highScore=Math.max(best,game.score,previous?.best??0);
  target.setItem(GAME_2048_KEY,JSON.stringify({version:1,best:highScore,game:{score:game.score,keepPlaying:game.keepPlaying,tiles:game.tiles.map(({id,x,y,value})=>({id,x,y,value}))}}));
  return {available:true,best:highScore};
 }catch{return {available:false,best:Math.max(best,game.score)};}
}
