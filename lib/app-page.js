import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Assets hold no data or keys. The content hash in their URL lets browsers cache them forever.
const versioned=name=>`/assets/${name}?v=${createHash('sha1').update(readFileSync(new URL('../public/'+name,import.meta.url))).digest('hex').slice(0,10)}`;
const css=versioned('app.css'),js=versioned('app.js');

export function appPage(req){
  const {key,id,s}=req.query;
  const config=JSON.stringify({key:String(key||''),id:String(id||''),s:String(s||'')}).replaceAll('<','\\u003c');
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover,interactive-widget=resizes-content"><meta name="referrer" content="no-referrer"><title>FrodRobot</title><script>
(function(){var r=document.documentElement,t=localStorage.getItem('frod_theme')||'auto';r.dataset.theme=t==='auto'?(matchMedia('(prefers-color-scheme:light)').matches?'light':'dark'):t;r.style.setProperty('--fs',Math.max(.5,Math.min(1.5,Number(localStorage.getItem('frod_font_scale'))||1)))})()
</script><link rel="stylesheet" href="${css}"></head><body>
<div id="app"></div><script type="application/json" id="config">${config}</script><script src="${js}"></script>
</body></html>`;
}
