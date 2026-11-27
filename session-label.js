// User-Agent is only a descriptive hint, never an authentication factor.
export function sessionLabel(session){
 const ua=String(session.user_agent||'');
 const platform=/Android/i.test(ua)?'Android':/iPhone/i.test(ua)?'iPhone':/iPad/i.test(ua)?'iPad':/Windows/i.test(ua)?'Windows':/Macintosh|Mac OS X/i.test(ua)?'macOS':/Linux/i.test(ua)?'Linux':'';
 let browser=/Edg\//.test(ua)?'Edge':/OPR\//.test(ua)?'Opera':/Firefox\//.test(ua)?'Firefox':/Chrome\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'';
 if(session.client==='native')return ['Сад звука',platform||(/Dart/i.test(ua)?'Android / iOS':'приложение')].join(' · ');
 return [browser||'Браузер',platform].filter(Boolean).join(' · ');
}
