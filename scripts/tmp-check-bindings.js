const fs=require('fs'), path=require('path');
const roots=['miniprogram/pages','miniprogram/components'];
const errors=[];
function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name); if(e.isDirectory())walk(p); else if(p.endsWith('.wxml'))check(p);}}
function check(wxml){
  const js=wxml.replace(/\.wxml$/,'.js');
  if(!fs.existsSync(js)) return;
  const src=fs.readFileSync(js,'utf8');
  const tpl=fs.readFileSync(wxml,'utf8');
  const re=/\b(?:bind|catch|capture-bind|capture-catch)[:]?([a-zA-Z]+)\s*=\s*"([a-zA-Z0-9_]+)"/g;
  let m;
  while((m=re.exec(tpl))){
    const name=m[2];
    if(!new RegExp('\\b'+name+'\\s*\\(').test(src)) errors.push(`${wxml}: 事件 ${m[1]} -> ${name} 未在 ${path.basename(js)} 中定义`);
  }
}
roots.forEach(walk);
console.log(errors.length?errors.join('\n'):'事件绑定检查通过');
