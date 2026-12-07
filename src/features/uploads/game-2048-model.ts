// Adapted from Gabriele Cirulli's 2048 (MIT). See public/vendor/2048/SOURCE.md.
export type Direction = 'up' | 'right' | 'down' | 'left';
export type Tile = {id:number;x:number;y:number;value:number;from?:{x:number;y:number};merged?:boolean};
export type Game2048 = {tiles:Tile[];score:number;won:boolean;over:boolean;keepPlaying:boolean;nextId:number;ghosts:Tile[]};
const vectors = {up:[0,-1],right:[1,0],down:[0,1],left:[-1,0]} as const;
const inside = (x:number,y:number)=>x>=0&&x<4&&y>=0&&y<4;

function addRandomTile(game:Game2048,random:()=>number){
 const empty:{x:number;y:number}[]=[];
 for(let x=0;x<4;x++)for(let y=0;y<4;y++)if(!game.tiles.some(t=>t.x===x&&t.y===y))empty.push({x,y});
 if(!empty.length)return;
 const value=random()<.9?2:4,cell=empty[Math.floor(random()*empty.length)];
 game.tiles.push({...cell,id:game.nextId++,value});
}
export function create2048(random:()=>number=Math.random):Game2048{
 const game:Game2048={tiles:[],score:0,won:false,over:false,keepPlaying:false,nextId:1,ghosts:[]};
 addRandomTile(game,random);addRandomTile(game,random);return game;
}
export function movesAvailable(tiles:Tile[]){
 return tiles.length<16||tiles.some(tile=>Object.values(vectors).some(([dx,dy])=>tiles.some(other=>other.x===tile.x+dx&&other.y===tile.y+dy&&other.value===tile.value)));
}
/** Upstream traversal order and merged-once rule; input is never mutated. */
export function move2048(current:Game2048,direction:Direction,random:()=>number=Math.random):Game2048{
 if(current.over||(current.won&&!current.keepPlaying))return current;
 const game:Game2048={...current,tiles:current.tiles.map(({id,x,y,value})=>({id,x,y,value,from:{x,y}})),ghosts:[]};
 const [dx,dy]=vectors[direction];
 const traversal=[...game.tiles].sort((a,b)=>dx?(b.x-a.x)*dx:(b.y-a.y)*dy);
 let moved=false;
 for(const tile of traversal){
  let x=tile.x,y=tile.y;
  while(inside(x+dx,y+dy)&&!game.tiles.some(t=>t.x===x+dx&&t.y===y+dy)){x+=dx;y+=dy;}
  const next=game.tiles.find(t=>t.x===x+dx&&t.y===y+dy);
  if(next&&next.value===tile.value&&!next.merged){
   const merged:Tile={id:game.nextId++,x:next.x,y:next.y,value:tile.value*2,merged:true};
   game.ghosts.push({...tile,x:next.x,y:next.y},{...next});
   game.tiles=game.tiles.filter(t=>t!==tile&&t!==next);game.tiles.push(merged);
   game.score+=merged.value;game.won=game.won||merged.value===2048;moved=true;
  }else{moved=moved||x!==tile.x||y!==tile.y;tile.x=x;tile.y=y;}
 }
 if(!moved)return current;
 addRandomTile(game,random);game.over=!movesAvailable(game.tiles);return game;
}
export function continue2048(game:Game2048):Game2048{return {...game,keepPlaying:true,ghosts:[],tiles:game.tiles.map(({id,x,y,value})=>({id,x,y,value,from:{x,y}}))};}
