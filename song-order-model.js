export function orderedSongKeys(keys,order=[]) {
  const available=new Set(keys),seen=new Set();
  return [...order,...keys].filter(key=>available.has(key)&&!seen.has(key)&&seen.add(key));
}
