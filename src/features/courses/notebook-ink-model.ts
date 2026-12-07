import {getStroke} from 'perfect-freehand';
import type {Stroke} from '../annotations/model';
export const INK_HEIGHT=400;
export function inkOutline(stroke:Stroke) {
 const points=Array.from({length:stroke.points.length/2},(_,i)=>[stroke.points[i*2],stroke.points[i*2+1],stroke.pressures?.[i]??.5]);
 return getStroke(points,{size:stroke.width,thinning:stroke.tool==='highlighter'?0:.45,smoothing:.6,streamline:.5,simulatePressure:!stroke.pressures,last:true});
}
export function inkSvg(strokes:Stroke[]) {
 const paths=strokes.map(s=>`<path d="M ${inkOutline(s).map(p=>p.map(n=>Number(n.toFixed(2))).join(' ')).join(' L ')} Z" fill="${/^#[a-f0-9]{6}$/i.test(s.color)?s.color:'#315f4b'}" opacity="${s.tool==='highlighter'?.25:1}"/>`).join('');
 return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="${INK_HEIGHT}" viewBox="0 0 640 ${INK_HEIGHT}"><rect width="640" height="${INK_HEIGHT}" fill="#fffdf7"/>${paths}</svg>`;
}
