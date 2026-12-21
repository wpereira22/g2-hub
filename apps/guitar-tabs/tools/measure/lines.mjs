import { show, lit, cmdServer } from './measure.mjs';
import { writeFileSync } from 'node:fs'; import { PNG } from 'pngjs';
const p = await show(Array.from({length:14},(_, i)=>`|${i}`).join('\n'), 800);
// row bands
const rows=[]; for(let y=0;y<p.height;y++){let on=false;for(let x=0;x<6;x++){const i=(y*p.width+x)*4; if(p.data[i+1]>40) on=true;} rows.push(on);}
const bands=[];let s=-1;rows.forEach((on,y)=>{if(on&&s<0)s=y; if(!on&&s>=0){bands.push([s,y-1]);s=-1;}}); if(s>=0)bands.push([s,287]);
console.log(JSON.stringify(bands));
writeFileSync(process.argv[2], PNG.sync.write(p)); cmdServer.close();
