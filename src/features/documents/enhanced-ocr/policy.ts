export function validOcrPolicy(value:Record<string,unknown>){
 const fields=['enabled','autoEnabled','maxDocumentPages','maxDocumentCost','maxDailyCost','minChars','lowConfidence','lowConfidenceRatio','version','pricePerPage','priceVersion'];
 if(Object.keys(value).length!==fields.length||fields.some(key=>!(key in value)))return false;
 if(typeof value.enabled!=='boolean'||typeof value.autoEnabled!=='boolean')return false;
 const between=(key:string,min:number,max:number,integer=false)=>typeof value[key]==='number'&&Number.isFinite(value[key])&&Number(value[key])>=min&&Number(value[key])<=max&&(!integer||Number.isSafeInteger(value[key]));
 return between('maxDocumentPages',1,80,true)&&between('maxDocumentCost',0,1000)&&between('maxDailyCost',0,100000)&&between('minChars',0,100,true)&&between('lowConfidence',0,1)&&between('lowConfidenceRatio',0.01,1)&&between('pricePerPage',0.000001,1000)&&between('version',0,2147483647,true)&&between('priceVersion',0,2147483647,true);
}

export function validOcrReviewOrigin(request:Request,publicUrl?:string){
 try{const origin=new URL(publicUrl??request.url).origin;return request.headers.get('origin')===origin&&!['cross-site','same-site'].includes(request.headers.get('sec-fetch-site')??'');}catch{return false;}
}
