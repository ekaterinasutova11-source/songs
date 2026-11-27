// Signed paths are served by the same Songs backend on both owned origins.
// Keep the configured IP endpoint for old APKs and older browser tabs.
const IP_ORIGIN='https://135.106.183.211';
const OWNED_ORIGINS=new Set([IP_ORIGIN,'https://sadzvuka.ru']);
function ownedOrigin(value){
  try{const url=new URL(value);return !url.username&&!url.password&&OWNED_ORIGINS.has(url.origin)?url.origin:null;}catch{return null;}
}
export function serviceEndpoint(pageOrigin){
  return `${ownedOrigin(pageOrigin)||IP_ORIGIN}/api`;
}
export function sameOriginServiceUrl(value,pageOrigin){
  const origin=ownedOrigin(pageOrigin);
  if(!origin)return value;
  try{
    const url=new URL(value);
    if(!ownedOrigin(value)||!['/media','/rendered','/upload'].includes(url.pathname))return value;
    // URL.search preserves the signed token, percent encoding and query order.
    return origin+url.pathname+url.search+url.hash;
  }catch{return value;}
}
