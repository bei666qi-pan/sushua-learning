export async function register(){
 if(process.env.NEXT_RUNTIME==='nodejs'&&process.env.NEXT_PHASE!=='phase-production-build'){
  const {startCatalogRuntime}=await import('./features/public-banks/catalog-runtime');
  startCatalogRuntime();
  const {startIndexNowRuntime}=await import('./features/discovery/indexnow-runtime');
  startIndexNowRuntime();
 }
}
