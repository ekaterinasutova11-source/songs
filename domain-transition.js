// Move only device appearance preferences. Access keys remain in the fragment.
(() => {
  const url=new URL(location.href), domain='https://sadzvuka.ru';
  const theme=value=>['light','dark','system'].includes(value)?value:null;
  const scale=value=>/^\d{2,3}$/.test(value||'')&&Number(value)>=85&&Number(value)<=150?value:null;
  if(url.origin==='https://135.106.183.211'&&['/','/index.html','/domain-redirect.html'].includes(url.pathname)){
    const next=new URL('/'+url.search+url.hash,domain);
    try{
      const t=theme(localStorage.getItem('songs:theme')),s=scale(localStorage.getItem('songs:interface-scale'));
      if(t)next.searchParams.set('__songs_theme',t);
      if(s)next.searchParams.set('__songs_scale',s);
    }catch{}
    location.replace(next.href);return;
  }
  if(url.origin!==domain)return;
  let transferred=false;
  for(const [parameter,key,valid] of [['__songs_theme','songs:theme',theme],['__songs_scale','songs:interface-scale',scale]]){
    if(!url.searchParams.has(parameter))continue;
    const value=valid(url.searchParams.get(parameter));
    try{if(value&&localStorage.getItem(key)===null)localStorage.setItem(key,value);}catch{}
    url.searchParams.delete(parameter);transferred=true;
  }
  if(transferred)history.replaceState(null,'',url.pathname+url.search+url.hash);
})();
