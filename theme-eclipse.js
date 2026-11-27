// SVG masks remove only pixels of the rear symbol; no background is painted.
export function initEclipse(button,isDark) {
  if(!button)return ()=>{};
  button.innerHTML=`<svg class="theme-scene" viewBox="0 0 44 44" aria-hidden="true"><defs><mask id="theme-sun-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="44" height="44"><rect width="44" height="44" fill="white"/><circle class="sun-cutout" r="0" fill="black"/></mask><mask id="theme-moon-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="44" height="44"><rect width="44" height="44" fill="white"/><circle class="moon-cutout" r="0" fill="black"/></mask></defs><g data-symbol="sun" mask="url(#theme-sun-mask)"><g class="sun-transform"><circle cx="16" cy="16" r="6.5"/><path d="M16 3.5v3m0 19v3M3.5 16h3m19 0h3M7.16 7.16l2.12 2.12m13.44 13.44 2.12 2.12M7.16 24.84l2.12-2.12M22.72 9.28l2.12-2.12"/></g></g><g data-symbol="moon" mask="url(#theme-moon-mask)"><g class="moon-transform"><path d="M23 3.35A13 13 0 1 0 23 28.65A13 13 0 0 1 23 3.35Z"/></g></g></svg>`;
  const svg=button.querySelector('svg'),sun=svg.querySelector('[data-symbol=sun]'),moon=svg.querySelector('[data-symbol=moon]');
  let desiredDark=!!isDark(),position=desiredDark?1:0,target=position,frame=0;
  function draw(p){
    // Opposite points on a tilted ellipse, with the active symbol in front.
    const angle=Math.PI*p,c=Math.cos(angle),sn=Math.sin(angle),darkness=(1-c)/2;
    const dx=-8*c+3.5*sn,dy=-5*c-5.6*sn;
    const ss=1-.05*darkness,ms=.95+.05*darkness;
    const s={x:22+dx-16*ss,y:22+dy-16*ss,scale:ss},m={x:22-dx-16*ms,y:22-dy-16*ms,scale:ms};
    for(const [name,point,opacity]of [['sun',s,1-.28*darkness],['moon',m,.72+.28*darkness]]){
      svg.querySelector('.'+name+'-transform').setAttribute('transform',`translate(${point.x} ${point.y}) scale(${point.scale})`);
      svg.querySelector(`[data-symbol=${name}]`).setAttribute('opacity',String(opacity));
    }
    const sunFront=c>=0,front=sunFront?s:m;svg.append(sunFront?sun:moon);
    for(const name of ['sun','moon']){const circle=svg.querySelector('.'+name+'-cutout');circle.setAttribute('cx',String(front.x+16*front.scale));circle.setAttribute('cy',String(front.y+16*front.scale));circle.setAttribute('r',String((sunFront?name==='moon':name==='sun')?15.5*front.scale:0));}
  }
  draw(position);
  return ()=>{
    const nextDark=!!isDark();if(nextDark===desiredDark)return;
    desiredDark=nextDark;target+=1; // Every change advances half an orbit clockwise.
    cancelAnimationFrame(frame);const from=position,to=target,start=performance.now(),duration=650*Math.max(1,to-from);
    if(matchMedia('(prefers-reduced-motion:reduce)').matches){position=to;draw(position);return;}
    const tick=now=>{const t=Math.min(1,(now-start)/duration),ease=t*t*(3-2*t);position=from+(to-from)*ease;draw(position);if(t<1)frame=requestAnimationFrame(tick);};frame=requestAnimationFrame(tick);
  };
}

