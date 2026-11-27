export function parseRoute(hash) {
  const route = hash.replace(/^#\/?/, '');
  if(/^account(?:\/(archive|settings|access))?$/.test(route))return {mode:'a',key:null,folder:null,song:null,archive:route==='account/archive',view:route.split('/')[1]||null};
  if(route==='login')return {mode:'a',key:null,folder:null,song:null,view:'login'};
  const accountSpace=route.match(/^space\/([^/]+)(?:\/song\/([^/]+))?$/);
  if(accountSpace){try{return {mode:'a',key:null,folder:decodeURIComponent(accountSpace[1]),song:accountSpace[2]?decodeURIComponent(accountSpace[2]):null};}catch{return null;}}
  const invitation=route.match(/^invite\/([A-Za-z0-9_-]{16,})$/);
  if(invitation)return {mode:'a',key:null,folder:null,song:null,view:'invite',invitationCode:invitation[1]};
  const teacherAccount=route.match(/^t\/([\w-]{8,})\/(account|accounts)$/);
  if(teacherAccount)return {mode:'t',key:teacherAccount[1],folder:null,song:null,view:teacherAccount[2]};
  const archive = route.match(/^t\/([\w-]{8,})\/archive$/);
  if (archive) return { mode: 't', key: archive[1], folder: null, song: null, archive: true };
  const space = route.match(/^s\/([\w-]{8,})\/space\/([^/]+)(?:\/song\/([^/]+))?$/);
  if (space) {
    try {
      return {mode: 's', key: space[1], folder: decodeURIComponent(space[2]),
        song: space[3] ? decodeURIComponent(space[3]) : null};
    } catch { return null; }
  }
  const match = route.match(/^([ts])\/([\w-]{8,})(?:\/s\/([^/]+))?(?:\/song\/([^/]+))?$/);
  if (!match || (match[1] === 's' && match[3])) return null;
  try {
    return {mode: match[1], key: match[2], folder: match[3] ? decodeURIComponent(match[3]) : null,
      song: match[4] ? decodeURIComponent(match[4]) : null};
  } catch { return null; }
}

export function studentPath(role, key, folder, ownId = null, alias = null) {
  if(!key||String(key).startsWith('@account:'))return folder||alias?`#/space/${encodeURIComponent(alias||folder)}`:'#/account';
  if (alias) return role === 'teacher' ? `#/t/${key}/s/${encodeURIComponent(alias)}` : `#/s/${key}/space/${encodeURIComponent(alias)}`;
  if (role === 'teacher') return `#/t/${key}/s/${encodeURIComponent(folder)}`;
  return ownId && folder && folder !== ownId ? `#/s/${key}/space/${encodeURIComponent(folder)}` : `#/s/${key}`;
}

export function songPath(role, key, folder, song, ownId = null, alias = null) {
  return `${studentPath(role, key, folder, ownId, alias)}/song/${encodeURIComponent(song)}`;
}

// Routing can only choose a space already returned by the authorized library.
export function selectStudentSpace(spaces, ownId, folder = null) {
  return spaces.find(space => space.id === (folder || ownId) || (folder && (space.alias === folder || space.aliases?.includes(folder)))) || null;
}

export function canEditSpace(role, ownId, space, ownIds = [ownId]) {
  return role === 'teacher' || (role === 'student' && ownIds.includes(space.id) && (!space.kind || space.kind === 'individual'));
}

// Successfully authorized personal identities only; group links are destinations.
export function rememberPersonalAccount(accounts, account) {
  const valid = item => item && typeof item.key === 'string' && /^[\w-]{8,}$/.test(item.key)
    && typeof item.ownId === 'string' && typeof item.name === 'string';
  const previous = Array.isArray(accounts) ? accounts.filter(valid) : [];
  return valid(account) ? [account, ...previous.filter(item => item.key !== account.key)] : previous;
}
