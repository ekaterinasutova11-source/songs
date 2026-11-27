// Small, bounded chroma/profile estimate. It is an estimate, never a substitute
// for the teacher's confirmed key. No audio or identifiers leave this process.
const MAJOR=[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
const MINOR=[6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
const NOTES=['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'];
const NAMES=['До','До♯','Ре','Ре♯','Ми','Фа','Фа♯','Соль','Соль♯','Ля','Ля♯','Си'];
function spectrum(re,im) {
  const n=re.length;
  for(let i=1,j=0;i<n;i++){let bit=n>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;if(i<j){[re[i],re[j]]=[re[j],re[i]];}}
  for(let len=2;len<=n;len<<=1){const angle=-2*Math.PI/len,wr=Math.cos(angle),wi=Math.sin(angle);for(let i=0;i<n;i+=len){let cr=1,ci=0;for(let k=0;k<len/2;k++){const a=i+k,b=a+len/2,tr=re[b]*cr-im[b]*ci,ti=re[b]*ci+im[b]*cr;re[b]=re[a]-tr;im[b]=im[a]-ti;re[a]+=tr;im[a]+=ti;const nr=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=nr;}}}
}
function correlation(chroma,profile,tonic) {
  const mean=chroma.reduce((s,v)=>s+v,0)/12,pm=profile.reduce((s,v)=>s+v,0)/12;
  let cross=0,variance=0,pvariance=0;
  for(let i=0;i<12;i++){const a=chroma[i]-mean,b=profile[(i-tonic+12)%12]-pm;cross+=a*b;variance+=a*a;pvariance+=b*b;}
  return cross/Math.sqrt(variance*pvariance||1);
}
export function keyLabel(tonic,mode) {return `${NAMES[tonic]} ${mode==='minor'?'минор':'мажор'}`;}
export async function analyzeTonality(samples,{sampleRate=11025,signal}={}) {
  if(!samples?.length||samples.length<sampleRate*2)return null;
  const n=4096,re=new Float64Array(n),im=new Float64Array(n),magnitude=new Float64Array(n/2),chroma=new Float64Array(12);
  const hop=Math.max(n,Math.ceil(samples.length/1200));let energy=0,frames=0;
  for(let offset=0;offset+n<=samples.length;offset+=hop){
    im.fill(0);for(let i=0;i<n;i++){const v=samples[offset+i];re[i]=v*(.5-.5*Math.cos(2*Math.PI*i/(n-1)));energy+=v*v;}
    spectrum(re,im);let maximum=0;
    for(let bin=1;bin<n/2;bin++){const value=Math.hypot(re[bin],im[bin]);magnitude[bin]=value;maximum=Math.max(maximum,value);}
    if(maximum>1e-5)for(let bin=Math.ceil(65*n/sampleRate);bin<Math.min(n/2-1,2200*n/sampleRate);bin++){
      const value=magnitude[bin];if(value<maximum*.08||value<=magnitude[bin-1]||value<magnitude[bin+1])continue;
      // Parabolic interpolation reduces pitch-class errors at low frequencies.
      const delta=.5*(magnitude[bin-1]-magnitude[bin+1])/(magnitude[bin-1]-2*value+magnitude[bin+1]||1);
      const frequency=(bin+Math.max(-.5,Math.min(.5,delta)))*sampleRate/n,midi=69+12*Math.log2(frequency/440),nearest=Math.round(midi);
      if(Math.abs(midi-nearest)>.4)continue;
      chroma[((nearest%12)+12)%12]+=Math.sqrt(value)/Math.pow(frequency,.2);
    }
    frames++;if(frames%32===0){signal?.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,0));}
  }
  if(!frames||energy/(frames*n)<1e-8||chroma.reduce((s,v)=>s+v,0)<1e-5)return null;
  const candidates=[];for(let tonic=0;tonic<12;tonic++)for(const [mode,profile]of[['major',MAJOR],['minor',MINOR]])candidates.push({tonic,mode,score:correlation(chroma,profile,tonic)});
  candidates.sort((a,b)=>b.score-a.score);const best=candidates[0],margin=best.score-candidates[1].score;
  const confidence=Math.round(Math.max(0,Math.min(1,margin*4))*1000)/1000;
  return {tonic:best.tonic,key:NOTES[best.tonic],mode:best.mode,label:keyLabel(best.tonic,best.mode),confidence,uncertain:margin<.12||best.score<.65};
}
