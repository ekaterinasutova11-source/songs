export const textPalette = [
  ['Красный','#c62828'], ['Оранжевый','#d84315'], ['Золотой','#996600'],
  ['Зелёный','#2e7d32'], ['Бирюзовый','#00796b'], ['Голубой','#0277bd'],
  ['Синий','#1565c0'], ['Индиго','#3949ab'], ['Фиолетовый','#7b1fa2'],
  ['Розовый','#ad1457'], ['Коричневый','#795548'], ['Серый','#616161'],
].map(([name,hex])=>({name,hex}));
export const markerPalette = [
  ['Жёлтый','#fff176'], ['Персиковый','#ffcc80'], ['Лимонный','#e6ee9c'],
  ['Зелёный','#a5d6a7'], ['Мятный','#80cbc4'], ['Голубой','#90caf9'],
  ['Синий','#b3c5ff'], ['Сиреневый','#ce93d8'], ['Розовый','#f8bbd0'],
  ['Коралловый','#ffab91'], ['Лаймовый','#c5e1a5'], ['Лавандовый','#d1c4e9'],
].map(([name,hex])=>({name,hex}));
const channels = color => color.startsWith('#')
  ? color.slice(1).match(/../g).map(c=>parseInt(c,16))
  : color.match(/[\d.]+/g).slice(0,3).map(Number);
const luminance = rgb => rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
  .reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
export const contrast = (a,b) => {
  const x=luminance(channels(a)), y=luminance(channels(b));
  return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
};
export function readableInk(ink, background) {
  if(contrast(ink,background)>=4.5) return ink;
  const rgb=channels(ink);
  const target=contrast('#000000',background)>contrast('#ffffff',background)?0:255;
  let low=0,high=1,result;
  for(let i=0;i<14;i++){
    const amount=(low+high)/2;
    const mixed=rgb.map(v=>Math.round(v+(target-v)*amount));
    const hex='#'+mixed.map(v=>v.toString(16).padStart(2,'0')).join('');
    if(contrast(hex,background)>=4.5){high=amount;result=hex}else low=amount;
  }
  return result || (target===0?'#000000':'#ffffff');
}
// Only paint overrides are added. Original font/style attributes remain intact
// for editorToMarkup and are never rewritten by a theme change.
export function adaptTextColors(root=document) {
  for(const swatch of root.querySelectorAll('.format-swatch[data-ink]')) {
    swatch.style.backgroundColor=readableInk(swatch.dataset.ink,getComputedStyle(document.documentElement).getPropertyValue('--surface').trim());
  }
  const elements=[...root.querySelectorAll('.lyrics-text font[color], .lyrics-text span[style], .lyrics-text mark, .lyrics-text [class^="c-"], .lyrics-edit font[color], .lyrics-edit span[style], .lyrics-edit mark')];
  for(const el of elements){el.removeAttribute('data-readable');el.style.removeProperty('--readable-ink')}
  const paints=elements.map(el=>{
    const ink=getComputedStyle(el).color;
    let parent=el,background;
    while(parent){const color=getComputedStyle(parent).backgroundColor;if(color!=='rgba(0, 0, 0, 0)'&&color!=='transparent'){background=color;break}parent=parent.parentElement}
    return {el,color:readableInk(ink,background||getComputedStyle(document.documentElement).getPropertyValue('--surface').trim())};
  });
  for(const {el,color} of paints){el.dataset.readable='';el.style.setProperty('--readable-ink',color)}
}
export function initAppearance() {
  const select=document.querySelector('.theme-choice');
  const apply=value=>{
    document.documentElement.dataset.theme=['light','dark'].includes(value)?value:'system';
    if(select)select.value=document.documentElement.dataset.theme;
    adaptTextColors();
  };
  let saved;try{saved=localStorage.getItem('songs:theme')}catch{}
  apply(saved);
  select?.addEventListener('change',()=>{apply(select.value);try{localStorage.setItem('songs:theme',select.value)}catch{}});
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>adaptTextColors());
  let timer;
  const observer=new MutationObserver(()=>{clearTimeout(timer);timer=setTimeout(()=>adaptTextColors(),30)});
  observer.observe(document.body,{childList:true,subtree:true,characterData:true});
}
