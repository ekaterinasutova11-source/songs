// Explicit user activation supports Android browsers which suppress auto-launch.
// This is a one-use, short-lived handoff protected by the app's PKCE verifier.
const handoffUrl=new URL(location.href);
const handoff=handoffUrl.searchParams.get('code');
if(handoffUrl.origin==='https://sadzvuka.ru'&&handoffUrl.pathname==='/auth/app'&&handoffUrl.searchParams.size===1&&/^[A-Za-z0-9_-]{16,512}$/.test(handoff||'')){
  const link=document.getElementById('open-app');
  link.href='intent://sadzvuka.ru/auth/app?code='+encodeURIComponent(handoff)+'#Intent;scheme=https;package=ru.sadzvuka.songs;end';
  link.hidden=false;
}
